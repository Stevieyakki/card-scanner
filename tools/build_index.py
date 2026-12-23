"""Builds the card fingerprint library used by the scanner's image matching.

Runs on GitHub Actions (see .github/workflows/build-index.yml). It takes every English
card listed by TCGdex and finds a picture for it from, in order:
  1. TCGdex's English image
  2. pokemontcg.io (fills most special subsets, promos, e-Card sets and kits TCGdex has no picture for)
  3. TCGdex's image of the same card in French, German, Italian, Spanish or Portuguese (same art, same id)
  4. Limitless TCG's card scans, by official set code and number (fills new promos such as MEP)
  5. TCGplayer's product pictures via TCGCSV (McDonald's sets, trainer kits, My First Battle and odd promos)
  6. the fingerprint from the previous build, so cards never drop out if a source goes offline
It makes a 64-byte fingerprint of each and writes:
  index/cards.json  - [[id, name, image url], ...] in the same order as the fingerprints
  index/hashes.bin  - 64 bytes per card
It also builds a separate Japanese library (index/ja-cards.json, index/ja-hashes.bin, rows of
[id, name, image url, set name]) from TCGdex's Japanese cards, which the app loads only when asked.
The fingerprint must match fingerprint() in core.js exactly.
"""
import io, json, math, os, re, sys, time, unicodedata
from urllib.parse import unquote
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests
from PIL import Image

TCGDEX = "https://api.tcgdex.net/v2/"
API = TCGDEX + "en"
PTCG = "https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master/"
OTHER_LANGS = ["fr", "de", "it", "es", "pt"]
LIMITLESS = "https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpci/"
TCGCSV = "https://tcgcsv.com/tcgplayer/3/"  # category 3 = Pokemon; build-time use only
TCGP_IMG = "https://tcgplayer-cdn.tcgplayer.com/product/"
# TCGdex set id -> TCGplayer group ids
TCGP_GROUPS = {
    "miscp": [2374, 1423], "dc1": [1525], "tk-dp-m": [1541], "tk-dp-l": [1541], "tk-hs-r": [1540],
    "tk-hs-g": [1540], "tk-sm-r": [2069], "2024sv": [24163], "2023sv": [23306], "2014xy": [1692],
    "2015xy": [1694], "2017sm": [2148], "2018sm": [2364], "mfb": [23330], "tk-xy-su": [1796],
    "tk-xy-p": [1796], "tk-xy-n": [1532], "tk-xy-w": [1533], "tk-xy-latio": [1536],
    "tk-xy-latia": [1536], "g1": [1728, 1729], "xya": [1938], "sv10": [24269], "xy10": [1780],
    "ex7": [1428], "mep": [24451], "svp": [22872], "sm3": [1957], "swsh6": [2807],
    "30th": [24722, 24837], "hgssp": [1453], "swshp": [2545],
}
NAME_ONLY = {"mfb"}  # TCGplayer lists no card numbers for these
# TCGdex set id -> pokemontcg.io set id, where the names don't match
SET_MANUAL = {"svp": "svp", "30th-c": "me55c", "30th": "me55", "exu": "ex10"}
FW, FH = 256, 352
TRAY = (30, 30, 30)  # cards are photographed on a dark tray, so fill transparent corners with dark grey
OUT = sys.argv[1] if len(sys.argv) > 1 else "index"

DCT = np.array([[math.cos(math.pi * (2 * x + 1) * u / 64) for x in range(32)] for u in range(8)])


def block_means(gray, x0, y0, bw, bh):
    region = gray[y0:y0 + 32 * bh, x0:x0 + 32 * bw]
    return region.reshape(32, bh, 32, bw).mean(axis=(1, 3))


def phash(m):
    d = (DCT @ m @ DCT.T).flatten()  # 8x8 lowest frequencies
    med = np.median(d[1:])
    bits = d > med
    out = bytearray(8)
    for i in range(64):
        if bits[i]:
            out[i >> 3] |= 1 << (7 - (i & 7))
    return bytes(out)


def fingerprint(rgb):
    """rgb: uint8 array (FH, FW, 3)."""
    rgb = rgb.astype(np.float64)
    gray = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    whole = phash(block_means(gray, 0, 0, 8, 11))
    art = phash(block_means(gray, 32, 48, 6, 4))
    mean = max(1.0, gray.mean())
    col = bytearray(48)
    for gy in range(4):
        for gx in range(4):
            cell = rgb[gy * 88:(gy + 1) * 88, gx * 64:(gx + 1) * 64]
            for ch in range(3):
                v = cell[:, :, ch].mean() / mean * 128
                col[(gy * 4 + gx) * 3 + ch] = max(0, min(255, int(math.floor(v + 0.5))))
    return whole + art + bytes(col)


def prepare(img):
    img = img.convert("RGBA")
    bg = Image.new("RGBA", img.size, TRAY + (255,))
    bg.alpha_composite(img)
    return np.asarray(bg.convert("RGB").resize((FW, FH), Image.BILINEAR), dtype=np.uint8)


session = requests.Session()


def get(url, tries=4):
    for t in range(tries):
        try:
            r = session.get(url, timeout=30)
            if r.status_code == 200:
                return r
            if r.status_code == 404:
                return None
        except requests.RequestException:
            pass
        time.sleep(1.5 * (t + 1))
    return None


def low_url(image):
    if "pokemontcg.io" in image:
        return image + ".png"
    if "tcgplayer-cdn" in image:
        return image + "_in_1000x1000.jpg"
    if "limitlesstcg" in image:
        return image + "_LG.png"
    return image + "/low.webp"


def work(card):
    r = get(low_url(card["image"]))
    if r is None:
        return None
    try:
        return fingerprint(prepare(Image.open(io.BytesIO(r.content))))
    except Exception:
        return None


def norm(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def num_key(v):
    return re.sub(r"^([a-z]*)0+(\d)", r"\1\2", unquote(str(v)).lower())


def set_of(card_id):
    return card_id[:card_id.rindex("-")]


def ptcg_images(tsets):
    """TCGdex card id -> pokemontcg.io image base (no extension), for matching cards."""
    r = get(PTCG + "sets/en.json")
    if r is None:
        print("pokemontcg.io data not reachable, skipping", flush=True)
        return {}
    psets = r.json()
    by_id = {p["id"]: p for p in psets}
    by_name = {norm(p["name"]): p for p in psets}
    out = {}
    for t in tsets:
        sid = t["id"]
        alt = re.sub(r"^(sv|me)0(\d)", r"\1\2", sid.replace(".", "pt"))
        p = by_id.get(SET_MANUAL.get(sid, "")) or by_name.get(norm(t["name"])) or by_id.get(sid) or by_id.get(alt)
        if p:
            out[sid] = p["id"]
    return out


def ptcg_match(missing, tsets, every):
    set_map = ptcg_images(tsets)
    name_count = {}
    for x in every:
        k = (set_of(x["id"]), norm(x["name"]))
        name_count[k] = name_count.get(k, 0) + 1
    cache, found = {}, {}
    for c in missing:
        ps = set_map.get(set_of(c["id"]))
        if not ps:
            continue
        if ps not in cache:
            r = get(PTCG + f"cards/en/{ps}.json")
            cache[ps] = r.json() if r is not None else []
        plist = cache[ps]
        hit = [p for p in plist if num_key(p["number"]) == num_key(c["localId"])]
        if len(hit) != 1:  # classic collections reuse the original numbers, so fall back to a unique name
            hit = [p for p in plist if norm(p["name"]) == norm(c["name"])]
            if name_count.get((set_of(c["id"]), norm(c["name"]))) != 1:
                hit = []
        if len(hit) == 1:
            small = hit[0].get("images", {}).get("small", "")
            if small.endswith(".png") and "pokemontcg.io" in small:
                found[c["id"]] = small[:-4]
    return found


def other_language_images(ids):
    found = {}
    for lang in OTHER_LANGS:
        r = get(TCGDEX + lang + "/cards")
        if r is None:
            continue
        for c in r.json():
            if c["id"] in ids and c.get("image") and c["id"] not in found:
                found[c["id"]] = c["image"]
    return found


def plain_name(s):
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch)).lower()
    return re.sub(r"[^a-z0-9]", "", re.sub(r"\(.*?\)|\[.*?\]| - .*$", "", s))


def card_number(v):
    return re.sub(r"^([A-Z]*)0+(?=\d)", r"\1", unquote(str(v or "")).split("/")[0].strip().upper())


def tcgplayer_images(missing):
    """Card id -> TCGplayer picture base (no suffix). The set, name and number must all agree."""
    cache, found = {}, {}
    for c in missing:
        sid = set_of(c["id"])
        for gid in TCGP_GROUPS.get(sid, []):
            if gid not in cache:
                try:
                    r = session.get(f"{TCGCSV}{gid}/products", timeout=30, headers={"User-Agent": "card-scanner/1.0"})
                    cache[gid] = r.json()["results"] if r.status_code == 200 else []
                except (requests.RequestException, ValueError, KeyError):
                    cache[gid] = []
                if not cache[gid]:
                    print(f"TCGCSV group {gid} not available", flush=True)
                time.sleep(0.2)
        hits = []
        for gid in TCGP_GROUPS.get(sid, []):
            for p in cache[gid]:
                if not p.get("imageCount") or plain_name(p.get("name")) != plain_name(c["name"]):
                    continue
                num = next((e.get("value") for e in p.get("extendedData", []) if e.get("name") == "Number"), "")
                if sid in NAME_ONLY or card_number(num) == card_number(c["localId"]):
                    hits.append(p)
        if hits:  # the shortest title is the plain printing, not a stamped or patterned variant
            best = min(hits, key=lambda p: (len(p["name"]), p["productId"]))
            found[c["id"]] = f"{TCGP_IMG}{best['productId']}"
    return found


def limitless_images(missing):
    """Card id -> Limitless scan base (no suffix), checked to exist. Uses each set's official code."""
    codes, found = {}, {}
    for sid in sorted({set_of(c["id"]) for c in missing}):
        r = get(API + "/sets/" + sid)
        code = ((r.json().get("abbreviation") or {}).get("official") or "") if r is not None else ""
        if re.fullmatch(r"[A-Z0-9]{2,5}", code.upper()):
            codes[sid] = code.upper()

    def check(c):
        code = codes.get(set_of(c["id"]))
        if not code:
            return None
        lid = unquote(str(c["localId"])).upper()
        num = lid.zfill(3) if lid.isdigit() else lid
        base = f"{LIMITLESS}{code}/{code}_{num}_R_EN"
        for t in range(3):
            try:
                h = session.head(base + "_LG.png", timeout=20)
                if h.status_code == 200:
                    return c["id"], base
                if h.status_code in (403, 404):
                    return None
            except requests.RequestException:
                time.sleep(1 + t)
        return None

    with ThreadPoolExecutor(16) as ex:
        for hit in ex.map(check, missing):
            if hit:
                found[hit[0]] = hit[1]
    return found


def previous_build(folder, prefix=""):
    try:
        with open(os.path.join(folder, prefix + "cards.json"), encoding="utf-8") as f:
            rows = json.load(f)
        with open(os.path.join(folder, prefix + "hashes.bin"), "rb") as f:
            blob = f.read()
        return {row[0]: (row, blob[i * 64:(i + 1) * 64]) for i, row in enumerate(rows)}
    except (OSError, ValueError):
        return {}


def build_japanese():
    old = previous_build(OUT, "ja-")
    r1, r2 = get(TCGDEX + "ja/cards"), get(TCGDEX + "ja/sets")
    if r1 is None:
        print("Japanese cards not reachable, keeping the last Japanese library", flush=True)
        return
    set_names = {s["id"]: s.get("name", "") for s in (r2.json() if r2 is not None else [])}
    cards = [{"id": c["id"], "name": c["name"], "image": c["image"]} for c in r1.json() if c.get("image")]
    with ThreadPoolExecutor(24) as ex:
        results = list(ex.map(work, cards, chunksize=16))
    rows, blob = [], bytearray()
    for c, fp in zip(cards, results):
        if not fp and c["id"] in old and old[c["id"]][0][2] == c["image"]:
            fp = old[c["id"]][1]
        if fp:
            rows.append([c["id"], c["name"], c["image"], set_names.get(set_of(c["id"]), "")])
            blob += fp
    with open(os.path.join(OUT, "ja-cards.json"), "w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT, "ja-hashes.bin"), "wb") as f:
        f.write(blob)
    print(f"Japanese library has {len(rows)} cards (was {len(old)})", flush=True)


def main():
    old = previous_build(OUT)
    every = get(API + "/cards").json()
    missing = [c for c in every if not c.get("image")]
    print(f"{len(every)} cards, {len(missing)} without an English picture", flush=True)
    tsets = get(API + "/sets").json()
    extra = ptcg_match(missing, tsets, every)
    print(f"pokemontcg.io pictures for {len(extra)}", flush=True)
    rest = {c["id"] for c in missing if c["id"] not in extra}
    foreign = other_language_images(rest)
    print(f"other-language pictures for {len(foreign)}", flush=True)
    still = [c for c in missing if c["id"] in rest and c["id"] not in foreign]
    lim = limitless_images(still)
    print(f"Limitless pictures for {len(lim)} of {len(still)}", flush=True)
    cards = []
    for c in every:
        img = c.get("image") or extra.get(c["id"]) or foreign.get(c["id"]) or lim.get(c["id"])
        if img:
            cards.append({"id": c["id"], "name": c["name"], "image": img})
        elif c["id"] in old:
            cards.append({"id": c["id"], "name": c["name"], "image": old[c["id"]][0][2]})
    with ThreadPoolExecutor(24) as ex:
        results = list(ex.map(work, cards, chunksize=16))
    ids, blob, reused = [], bytearray(), 0
    for c, fp in zip(cards, results):
        if not fp and c["id"] in old and old[c["id"]][0][2] == c["image"]:
            fp = old[c["id"]][1]
            reused += 1
        if fp:
            ids.append([c["id"], c["name"], c["image"]])
            blob += fp
    print(f"reused {reused} fingerprints from the last build", flush=True)
    # TCGplayer last, for every card still without a fingerprint (including ones whose link above was dead)
    done = {row[0] for row in ids}
    last = [c for c in missing if c["id"] not in done]
    tcgp = tcgplayer_images(last)
    more = [{"id": c["id"], "name": c["name"], "image": tcgp[c["id"]]} for c in last if c["id"] in tcgp]
    added = 0
    with ThreadPoolExecutor(12) as ex:
        for c, fp in zip(more, ex.map(work, more)):
            if fp:
                ids.append([c["id"], c["name"], c["image"]])
                blob += fp
                done.add(c["id"])
                added += 1
    for c in last:  # keep what the last build had if TCGCSV was unreachable
        if c["id"] not in done and c["id"] in old:
            ids.append(old[c["id"]][0][:3])
            blob += old[c["id"]][1]
    print(f"TCGplayer pictures for {added} of {len(last)}", flush=True)
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "cards.json"), "w", encoding="utf-8") as f:
        json.dump(ids, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT, "hashes.bin"), "wb") as f:
        f.write(blob)
    print(f"library now has {len(ids)} cards (was {len(old)})", flush=True)
    build_japanese()


if __name__ == "__main__":
    main()
