"""Builds the card fingerprint library used by the scanner's image matching.

Runs on GitHub Actions (see .github/workflows/build-index.yml). It downloads every
English card image from TCGdex, makes a 64-byte fingerprint of each, and writes:
  index/cards.json  - [[id, name, image url], ...] in the same order as the fingerprints
  index/hashes.bin  - 64 bytes per card
The fingerprint must match fingerprint() in core.js exactly.
"""
import io, json, math, os, sys, time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests
from PIL import Image

API = "https://api.tcgdex.net/v2/en"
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


def work(card):
    r = get(card["image"] + "/low.webp")
    if r is None:
        return None
    try:
        return fingerprint(prepare(Image.open(io.BytesIO(r.content))))
    except Exception:
        return None


def main():
    cards = [c for c in get(API + "/cards").json() if c.get("image")]
    print(f"{len(cards)} cards with images", flush=True)
    with ThreadPoolExecutor(24) as ex:
        results = list(ex.map(work, cards, chunksize=16))
    ids, blob = [], bytearray()
    for c, fp in zip(cards, results):
        if fp:
            ids.append([c["id"], c["name"], c["image"]])
            blob += fp
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "cards.json"), "w", encoding="utf-8") as f:
        json.dump(ids, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT, "hashes.bin"), "wb") as f:
        f.write(blob)
    print(f"fingerprinted {len(ids)} of {len(cards)} cards", flush=True)


if __name__ == "__main__":
    main()
