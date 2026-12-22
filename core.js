// Pure logic (no DOM, no network) so it can be tested on its own.
// Works in the browser (window.Core) and in Node (module.exports).
(function (root) {
  'use strict';

  // ---------- card number parsing ----------
  // Handles "136/189", "004/102", "198/165", "TG05/TG30", "GG01/GG70", "SWSH050", "SVP 085", "SM60".
  function parseNumber(raw) {
    if (!raw) return null;
    let t = String(raw).toUpperCase()
      .replace(/[|\\]/g, '/')        // common OCR confusions for the slash
      .replace(/\s*\/\s*/g, '/');
    // letters that OCR mistakes for digits inside numeric groups
    const fixDigits = s => s.replace(/O/g, '0').replace(/[IL]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2');
    let m = t.match(/\b([A-Z]{0,3})\s?([0-9OILSBZ]{1,3})\/([A-Z]{0,3})([0-9OILSBZ]{2,3})\b/);
    if (m) {
      let pre = m[1], num = fixDigits(m[2]), dpre = m[3], den = fixDigits(m[4]);
      // "L98/165" is really "198/165" and "O25/O78" is "025/078": digit-like prefixes are digits
      const dl = x => /^[OILSBZ]+$/.test(x);
      if (pre && dl(pre) && (!dpre || dl(dpre)) && pre.length + num.length <= 3) { num = fixDigits(pre) + num; pre = ''; }
      if (dpre && dl(dpre) && !pre && dpre.length + den.length <= 3) { den = fixDigits(dpre) + den; dpre = ''; }
      if (/^\d+$/.test(num) && /^\d+$/.test(den)) {
        return { kind: 'set', prefix: pre, number: num, denPrefix: dpre, total: parseInt(den, 10), text: `${pre}${num}/${dpre}${den}` };
      }
    }
    m = t.match(/\b(SWSH|SVP|SV|SM|XY|BW|HGSS|DP)\s?([0-9OILSBZ]{2,3})\b/);
    if (m) {
      const num = fixDigits(m[2]);
      if (/^\d+$/.test(num)) return { kind: 'promo', prefix: m[1], number: num, total: null, text: m[1] + num };
    }
    return null;
  }

  // localId variants to try: "004" -> ["004","4"], "TG05" -> ["TG05"]
  function localIdVariants(p) {
    const base = (p.prefix || '') + p.number;
    const out = [base];
    if (!p.prefix) { const s = String(parseInt(p.number, 10)); if (s !== base) out.push(s); }
    else { const s = p.prefix + String(parseInt(p.number, 10)); if (s !== base) out.push(s); }
    return out;
  }

  // ---------- names ----------
  function cleanName(raw) {
    if (!raw) return '';
    // keep the longest run of letters (names like "Charizard ex", "Mr. Mime", "Farfetch'd")
    const lines = String(raw).split(/\n/).map(l => l.replace(/[^A-Za-zÀ-ÿ' .\-]/g, ' ').replace(/\s+/g, ' ').trim());
    lines.sort((a, b) => b.replace(/[^A-Za-z]/g, '').length - a.replace(/[^A-Za-z]/g, '').length);
    let n = lines[0] || '';
    n = n.replace(/^(BASIC|STAGE ?[12]|STAGE|VSTAR|VMAX|BASIC POKEMON|TRAINER|ITEM|SUPPORTER)\s+/i, '');
    n = n.replace(/\s*\bHP\b.*$/i, '').replace(/[\s.\-']+$/, '');
    return n.trim();
  }

  function similarity(a, b) {
    a = (a || '').toLowerCase().replace(/[^a-z]/g, ''); b = (b || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!a || !b) return 0;
    if (a === b) return 1;
    // Dice coefficient on bigrams
    const bg = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const A = bg(a), B = bg(b); let inter = 0, na = 0, nb = 0;
    A.forEach(v => na += v); B.forEach(v => nb += v);
    A.forEach((v, k) => { if (B.has(k)) inter += Math.min(v, B.get(k)); });
    let d = (na + nb) ? 2 * inter / (na + nb) : 0;
    if (a.includes(b) || b.includes(a)) d = Math.max(d, 0.8);
    return d;
  }

  // Choose candidates: cards = [{id, localId, name, image}], sets = Map(setId -> {official,total,name})
  function rankCandidates(cards, sets, parsed, ocrName) {
    const setIdOf = c => c.id.slice(0, c.id.length - c.localId.length - 1);
    let list = cards.map(c => {
      const sid = setIdOf(c), s = sets && sets.get(sid);
      let score = 0;
      if (parsed && parsed.total && s) {
        if (s.official === parsed.total) score += 3;
        else if (s.total === parsed.total) score += 2;
        else score -= 2;
      }
      const sim = similarity(ocrName, c.name);
      score += sim * 3;
      return { ...c, setId: sid, setName: s ? s.name : sid, score, sim };
    });
    list.sort((a, b) => b.score - a.score);
    const best = list[0];
    const confident = !!best && (list.length === 1 && best.score >= 0 ||
      (best.score >= 3 && (!list[1] || best.score - list[1].score >= 1.5)));
    return { list, confident };
  }

  // ---------- motion / presence detection ----------
  // grey arrays of equal length (small, e.g. 64x48)
  function meanAbsDiff(a, b) {
    let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  }

  // Difference between two frames after lining them up: tries small shifts (up to 1 pixel each way
  // at this tiny size) and keeps the best, so a phone wobbling on its stand still counts as still.
  // Overall brightness changes between the two frames are ignored as well.
  function shiftDiff(a, b, w) {
    if (!w || a.length % w) return meanAbsDiff(a, b);
    const h = a.length / w; let best = 1e9, ma = 0, mb = 0;
    for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
    const d = (ma - mb) / a.length;                  // ignore light flicker / exposure steps too
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      let s = 0, n = 0;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { s += Math.abs(a[y * w + x] - b[(y + dy) * w + x + dx] - d); n++; }
      if (s / n < best) best = s / n;
    }
    return best;
  }

  // Like meanAbsDiff, but ignores an overall brightness change (the camera adjusting its exposure),
  // so the empty tray still looks empty after the light shifts.
  function normDiff(a, b) {
    let ma = 0, mb = 0; for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
    const d = (ma - mb) / a.length; let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i] - d);
    return s / a.length;
  }

  // Average edge strength of a frame; used to turn a difference into roughly "how many pixels it moved".
  function edgeLevel(a, w) {
    if (!w || a.length % w) return 0;
    const h = a.length / w; let s = 0, n = 0;
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) { s += Math.abs(a[y * w + x + 1] - a[y * w + x]) + Math.abs(a[(y + 1) * w + x] - a[y * w + x]); n++; }
    return s / n;
  }

  // State machine. feed(frame, now, width) -> 'capture' when a card has been placed and held still.
  // Steady mode: frames are aligned before comparing, the "still" level adapts to how grainy the
  // camera is, one-off blips don't restart the wait, and the empty tray is re-learned after every card.
  function makeDetector(opt = {}) {
    const PRESENT = opt.present ?? 14;   // mean diff vs empty tray meaning "something is there"
    const STILL = opt.still ?? 2.2;      // lowest "not moving" level; raised automatically for grainy cameras
    const HOLD = opt.hold ?? 700;        // ms still before capture
    const SHIFT = opt.shift ?? 0.5;      // estimated movement (pixels at this tiny size) still counted as a wobble
    const REBASE = opt.rebase ?? 600;    // ms of still, empty tray before it is re-learned
    let base = null, prev = null, stillSince = 0, armed = true, state = 'empty';
    let noise = 1, smooth = 0, smoothShift = 0, bumps = 2, emptySince = 0, rebases = 0;
    const thr = () => Math.min(6, Math.max(STILL, noise * 3));
    return {
      setBase(f) { base = f.slice(); prev = f.slice(); armed = true; state = 'empty'; stillSince = 0; emptySince = 0; },
      get hasBase() { return !!base; },
      get state() { return state; },
      get info() { return { noise: +noise.toFixed(2), still: +thr().toFixed(2), shift: +smoothShift.toFixed(2), rebases }; },
      rearm() { armed = true; },
      feed(f, now, w) {
        if (!base) { this.setBase(f); return null; }
        const vsBase = normDiff(f, base);
        const vsPrev = prev ? shiftDiff(f, prev, w) : 99;
        const moved = prev && w ? meanAbsDiff(f, prev) / Math.max(4, edgeLevel(prev, w)) : 99;
        prev = f.slice();
        smooth = vsPrev; smoothShift = Math.min(moved, 20);
        const stillNow = vsPrev <= thr() || moved <= SHIFT;
        bumps = stillNow ? 0 : bumps + 1;
        const isStill = bumps < 2;                     // a single bump pauses the wait instead of restarting it
        if (vsBase < PRESENT) {
          // empty tray: learn how grainy the camera is, follow lighting, and re-learn it fully once settled
          armed = true; stillSince = 0; state = 'empty';
          if (vsBase >= PRESENT * 0.6) { emptySince = 0; return null; } // maybe a card edge: don't learn it
          if (vsPrev < 8) noise = noise * 0.9 + vsPrev * 0.1;
          for (let i = 0; i < base.length; i++) base[i] = base[i] * 0.9 + f[i] * 0.1;
          if (isStill) { if (!emptySince) emptySince = now; else if (now - emptySince >= REBASE) { base = f.slice(); emptySince = now + 1e9; rebases++; } }
          else emptySince = 0;
          return null;
        }
        emptySince = 0;
        if (!isStill) { stillSince = 0; state = armed ? 'moving' : 'done'; return null; }
        if (bumps) { if (stillSince) stillSince += 200; state = armed ? 'settling' : 'done'; return null; }
        if (!stillSince) stillSince = now;
        state = armed ? 'settling' : 'done';
        if (armed && now - stillSince >= HOLD) { armed = false; state = 'done'; stillSince = 0; return 'capture'; }
        return null;
      },
      _dbg: () => ({ base, prev, noise, smooth })
    };
  }

  // ---------- locating the card in a frame ----------
  // grey: Uint8 array w*h of current frame, base: same size of empty tray. Returns bbox in these coords.
  function findCardBox(grey, base, w, h, thr = 28) {
    const colHits = new Uint32Array(w), rowHits = new Uint32Array(h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (Math.abs(grey[i] - base[i]) > thr) { colHits[x]++; rowHits[y]++; }
    }
    const span = (arr, len, other) => {
      const need = other * 0.25; let a = -1, b = -1;
      for (let i = 0; i < len; i++) if (arr[i] >= need) { if (a < 0) a = i; b = i; }
      return [a, b];
    };
    const [x0, x1] = span(colHits, w, h), [y0, y1] = span(rowHits, h, w);
    if (x0 < 0 || y0 < 0 || x1 - x0 < w * 0.1 || y1 - y0 < h * 0.1) return null;
    return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  // ---------- centering ----------
  // rgba: Uint8ClampedArray of a crop that contains the whole card plus a dark margin around it.
  // Returns {lr:[l,r], tb:[t,b]} as percentages, or null if borders can't be measured (e.g. full art).
  function measureCentering(rgba, w, h) {
    const px = (x, y) => { const i = (y * w + x) * 4; return [rgba[i], rgba[i + 1], rgba[i + 2]]; };
    const lum = c => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // tray brightness from the four corners of the crop
    const tray = [px(2, 2), px(w - 3, 2), px(2, h - 3), px(w - 3, h - 3)].map(lum).sort((a, b) => a - b)[1];

    // walk from outside in along a line; returns [outerEdge, innerEdge] distances or null
    function walk(get, len) {
      let outer = -1;
      for (let i = 0; i < len * 0.4; i++) { if (lum(get(i)) > tray + 35) { outer = i; break; } }
      if (outer < 0) return null;
      const s = Math.max(1, Math.round(len * 0.004));
      const ref = get(outer + 2 * s), ref2 = get(outer + 3 * s);
      const col = [(ref[0] + ref2[0]) / 2, (ref[1] + ref2[1]) / 2, (ref[2] + ref2[2]) / 2];
      let run = 0;
      for (let i = outer + 3 * s; i < outer + len * 0.15; i++) {
        if (dist(get(i), col) > 45) { if (++run >= 3) return [outer, i - 2 - outer]; } else run = 0;
      }
      return null;
    }
    const median = a => { if (a.length < 5) return null; a.sort((x, y) => x - y); return a[a.length >> 1]; };
    const side = (fn, len, n0, n1) => {
      const out = [];
      for (let k = 0; k < 15; k++) { const t = Math.round(n0 + (n1 - n0) * (0.3 + 0.4 * k / 14)); const r = fn(t, len); if (r) out.push(r[1]); }
      return median(out);
    };
    const L = side((y, len) => walk(i => px(i, y), len), w, 0, h);
    const R = side((y, len) => walk(i => px(w - 1 - i, y), len), w, 0, h);
    const T = side((x, len) => walk(i => px(x, i), len), h, 0, w);
    const B = side((x, len) => walk(i => px(x, h - 1 - i), len), h, 0, w);
    const pct = (a, b) => (a && b) ? [Math.round(100 * a / (a + b)), Math.round(100 * b / (a + b))] : null;
    const lr = pct(L, R), tb = pct(T, B);
    if (!lr && !tb) return null;
    return { lr, tb, px: { L, R, T, B } };
  }

  // PSA-style guidance for front centering (worst axis)
  function centeringGrade(c) {
    if (!c) return null;
    const worst = Math.max(...[c.lr, c.tb].filter(Boolean).map(p => Math.max(p[0], p[1])));
    if (worst <= 55) return { worst, label: 'Excellent (meets PSA 10 limit of 55/45)' };
    if (worst <= 60) return { worst, label: 'Good (PSA 9 range, up to 60/40)' };
    if (worst <= 65) return { worst, label: 'Fair (PSA 8 range, up to 65/35)' };
    if (worst <= 70) return { worst, label: 'Off-centre (PSA 7 range, up to 70/30)' };
    return { worst, label: 'Well off-centre (worse than 70/30)' };
  }

  // ---------- prices ----------
  function summarisePrices(pricing, rates) {
    if (!pricing) return null;
    const cm = pricing.cardmarket, tp = pricing.tcgplayer;
    const eur = v => (typeof v === 'number' && rates?.EUR) ? v * rates.EUR : null;
    const usd = v => (typeof v === 'number' && rates?.USD) ? v * rates.USD : null;
    const rows = [];
    if (cm) {
      rows.push({ src: 'Cardmarket', variant: 'Normal', trend: cm.trend, avg30: cm.avg30, low: cm.low, cur: 'EUR', gbp: eur(cm.trend ?? cm.avg) });
      if (cm['trend-holo'] != null || cm['avg-holo'] != null)
        rows.push({ src: 'Cardmarket', variant: 'Holo / reverse', trend: cm['trend-holo'], avg30: cm['avg30-holo'], low: cm['low-holo'], cur: 'EUR', gbp: eur(cm['trend-holo'] ?? cm['avg-holo']) });
    }
    if (tp) for (const [k, v] of Object.entries(tp)) {
      if (!v || typeof v !== 'object') continue;
      const name = k.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).replace('Holofoil', 'Holo');
      rows.push({ src: 'TCGplayer', variant: name, trend: v.marketPrice, avg30: v.midPrice, low: v.lowPrice, cur: 'USD', gbp: usd(v.marketPrice ?? v.midPrice) });
    }
    return rows.filter(r => r.trend != null || r.low != null);
  }

  const api = { normDiff, shiftDiff, edgeLevel, parseNumber, localIdVariants, cleanName, similarity, rankCandidates, meanAbsDiff, makeDetector, findCardBox, measureCentering, centeringGrade, summarisePrices };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
