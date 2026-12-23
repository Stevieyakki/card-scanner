// Picture-matching helpers, added to Core (must match tools/build_index.py exactly).
(function (root) {
  'use strict';
  // ---------- image fingerprints (must match tools/build_index.py exactly) ----------
  // rgb: Uint8 array (R,G,B per pixel, no alpha) of the card resized to 256 x 352.
  const FW = 256, FH = 352;
  const DCT = (() => { const c = new Float64Array(8 * 32); for (let u = 0; u < 8; u++) for (let x = 0; x < 32; x++) c[u * 32 + x] = Math.cos(Math.PI * (2 * x + 1) * u / 64); return c; })();
  function blockMeans(gray, x0, y0, bw, bh) {
    const m = new Float64Array(32 * 32);
    for (let by = 0; by < 32; by++) for (let bx = 0; bx < 32; bx++) {
      let s = 0;
      for (let y = y0 + by * bh; y < y0 + (by + 1) * bh; y++) for (let x = x0 + bx * bw; x < x0 + (bx + 1) * bw; x++) s += gray[y * FW + x];
      m[by * 32 + bx] = s / (bw * bh);
    }
    return m;
  }
  function phash(m) {
    // 2-D DCT-II, keep the lowest 8x8 frequencies
    const tmp = new Float64Array(8 * 32), d = new Float64Array(64);
    for (let u = 0; u < 8; u++) for (let x = 0; x < 32; x++) { let s = 0; for (let y = 0; y < 32; y++) s += DCT[u * 32 + y] * m[y * 32 + x]; tmp[u * 32 + x] = s; }
    for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) { let s = 0; for (let x = 0; x < 32; x++) s += tmp[u * 32 + x] * DCT[v * 32 + x]; d[u * 8 + v] = s; }
    const rest = Array.from(d.slice(1)).sort((a, b) => a - b), med = (rest[31] + rest[32]) / 2;
    const out = new Uint8Array(8);
    for (let i = 0; i < 64; i++) if (d[i] > med) out[i >> 3] |= 1 << (7 - (i & 7));
    return out;
  }
  function fingerprint(rgb) {
    const gray = new Float64Array(FW * FH);
    for (let i = 0; i < FW * FH; i++) gray[i] = 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2];
    const whole = phash(blockMeans(gray, 0, 0, 8, 11));
    const art = phash(blockMeans(gray, 32, 48, 6, 4));
    // 4x4 grid of average colour, divided by the card's overall brightness so lighting matters less
    let tot = 0; for (let i = 0; i < FW * FH; i++) tot += gray[i];
    const mean = Math.max(1, tot / (FW * FH)), col = new Uint8Array(48);
    for (let gy = 0; gy < 4; gy++) for (let gx = 0; gx < 4; gx++) for (let ch = 0; ch < 3; ch++) {
      let s = 0;
      for (let y = gy * 88; y < (gy + 1) * 88; y++) for (let x = gx * 64; x < (gx + 1) * 64; x++) s += rgb[(y * FW + x) * 3 + ch];
      col[(gy * 4 + gx) * 3 + ch] = Math.max(0, Math.min(255, Math.round(s / (64 * 88) / mean * 128)));
    }
    const rec = new Uint8Array(64); rec.set(whole, 0); rec.set(art, 8); rec.set(col, 16);
    return rec;
  }
  const POP = (() => { const t = new Uint8Array(256); for (let i = 0; i < 256; i++) t[i] = (i & 1) + t[i >> 1]; return t; })();
  // score: lower is more alike. a, b: 64-byte records (b may be a view into the big index)
  function fpScore(a, b, bo = 0) {
    let hw = 0, ha = 0, c = 0;
    for (let i = 0; i < 8; i++) hw += POP[a[i] ^ b[bo + i]];
    for (let i = 8; i < 16; i++) ha += POP[a[i] ^ b[bo + i]];
    for (let i = 16; i < 64; i++) c += Math.abs(a[i] - b[bo + i]);
    return { score: hw + ha + c / 48 / 4, hw, ha, col: c / 48 };
  }
  // best matches for one or more query records (e.g. upright and upside down). index: Uint8Array of n*64.
  function bestMatches(queries, index, n, k = 12) {
    const best = [];
    for (let j = 0; j < n; j++) {
      let top = null;
      for (const q of queries) { const r = fpScore(q, index, j * 64); if (!top || r.score < top.score) top = r; }
      if (best.length < k || top.score < best[best.length - 1].score) {
        best.push({ i: j, ...top }); best.sort((a, b) => a.score - b.score); if (best.length > k) best.pop();
      }
    }
    return best;
  }

  // outer edges of a card lying on a darker tray, in a crop that has tray all round. Returns {x0,y0,x1,y1} or null.
  function findOuterEdges(rgba, w, h) {
    const lum = (x, y) => { const i = (y * w + x) * 4; return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]; };
    const tray = [lum(2, 2), lum(w - 3, 2), lum(2, h - 3), lum(w - 3, h - 3)].sort((a, b) => a - b)[1];
    const thr = tray + 35;
    const med = a => { if (a.length < 5) return null; a.sort((p, q) => p - q); return a[a.length >> 1]; };
    const scan = (n, len, get) => { const out = []; for (let k = 0; k < 15; k++) { const t = Math.round(n * (0.3 + 0.4 * k / 14)); for (let i = 0; i < len * 0.45; i++) if (get(t, i) > thr) { out.push(i); break; } } return med(out); };
    const L = scan(h, w, (y, i) => lum(i, y)), R = scan(h, w, (y, i) => lum(w - 1 - i, y));
    const T = scan(w, h, (x, i) => lum(x, i)), B = scan(w, h, (x, i) => lum(x, h - 1 - i));
    if (L == null || R == null || T == null || B == null) return null;
    const x0 = L, x1 = w - 1 - R, y0 = T, y1 = h - 1 - B;
    if (x1 - x0 < w * 0.4 || y1 - y0 < h * 0.4) return null;
    return { x0, y0, x1, y1 };
  }
  Object.assign(root.Core, { fingerprint, fpScore, bestMatches, findOuterEdges, FW, FH });
})(self);

// Hands-free Pokémon card scanner: camera + motion trigger + picture matching against a card library,
// with optional AI backup for cards the picture match isn't sure about. Prices from TCGdex.
(() => {
'use strict';
const C = window.Core;
const $ = id => document.getElementById(id);
const API = 'https://api.tcgdex.net/v2/en';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (v, cur) => (typeof v === 'number' && isFinite(v)) ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: cur }).format(v) : '—';
const gbp = v => money(v, 'GBP');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- small storage helpers ----------
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
};

// ---------- reference data ----------
let sets = new Map(), setsReady = null;
async function loadSets() {
  const cached = ls.get('tcgdex-sets', null);
  if (cached && Date.now() - cached.at < 3 * 864e5) { sets = new Map(cached.list.map(s => [s.id, s])); return; }
  try {
    const r = await fetch(API + '/sets'); const j = await r.json();
    const list = j.map(s => ({ id: s.id, name: s.name, official: s.cardCount?.official, total: s.cardCount?.total }));
    sets = new Map(list.map(s => [s.id, s])); ls.set('tcgdex-sets', { at: Date.now(), list });
  } catch (e) { if (cached) sets = new Map(cached.list.map(s => [s.id, s])); }
}

// GBP per 1 EUR / 1 USD
let rates = { EUR: 0.85, USD: 0.76, approx: true };
async function loadRates() {
  const cached = ls.get('fx', null);
  if (cached && Date.now() - cached.at < 864e5) { rates = cached.rates; showRates(); return; }
  try {
    const r = await fetch('https://api.frankfurter.dev/v1/latest?base=GBP&symbols=EUR,USD'); const j = await r.json();
    rates = { EUR: 1 / j.rates.EUR, USD: 1 / j.rates.USD, date: j.date };
    ls.set('fx', { at: Date.now(), rates });
  } catch (e) { }
  showRates();
}
function showRates() { $('ratesNote').textContent = `€1 = ${gbp(rates.EUR)}${rates.approx ? ' (approx.)' : ''}`; }

// ---------- camera ----------
const video = $('video');
let stream = null, track = null, torchOn = false, wakeLock = null;
const det = C.makeDetector();
const tiny = document.createElement('canvas'), tctx = tiny.getContext('2d', { willReadFrequently: true });
const med = document.createElement('canvas'), mctx = med.getContext('2d', { willReadFrequently: true });
let medBase = null, busy = false, loopTimer = null;
let lastBig = null, pending = null; // pending: a scan waiting for the person to pick a card

async function startCamera() {
  hideErr();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
  } catch (e) {
    showErr('Could not open the camera. Check the page is opened over https and camera permission is allowed for this site in Chrome.');
    return;
  }
  video.srcObject = stream; await video.play();
  track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  try { if (caps.focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (e) { } try { if (caps.exposureMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ exposureMode: 'continuous' }] }); } catch (e) { }
  $('torchBtn').disabled = !caps.torch;
  $('start').style.display = 'none';
  ['scanBtn', 'calBtn'].forEach(i => $(i).disabled = false);
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) { }
  setStatus('busy', 'Learning the empty tray…');
  await sleep(1200);
  calibrate();
  loopTimer = setInterval(tick, 200);
}
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && stream) { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) { } }
});

function sizes() {
  const vw = video.videoWidth, vh = video.videoHeight;
  const tw = vw >= vh ? 64 : 48, th = vw >= vh ? 48 : 64;
  const k = 320 / Math.max(vw, vh);
  return { vw, vh, tw, th, mw: Math.round(vw * k), mh: Math.round(vh * k) };
}
function greyOf(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return g;
}
function grab() {
  const s = sizes();
  if (!s.vw) return null;
  tiny.width = s.tw; tiny.height = s.th; tctx.drawImage(video, 0, 0, s.tw, s.th);
  med.width = s.mw; med.height = s.mh; mctx.drawImage(video, 0, 0, s.mw, s.mh);
  return { s, tg: greyOf(tctx, s.tw, s.th), mg: greyOf(mctx, s.mw, s.mh) };
}
function calibrate() {
  const f = grab(); if (!f) return;
  det.setBase(f.tg); medBase = f.mg;
  setStatus('empty', 'Ready: slide a card in');
}

function tick() {
  if (busy) return;
  const f = grab(); if (!f) return;
  const now = performance.now();
  const ev = det.feed(f.tg, now, f.s.tw);
  if (det.state === 'empty') { medBase = f.mg; setStatus('empty', 'Ready: slide a card in'); if (pending) parkPending(); if (awaitType) pickType(awaitType.opts[0], true); }
  else if (det.state === 'moving') setStatus('moving', 'Card moving…');
  else if (det.state === 'settling') setStatus('settling', 'Hold still…');
  else if (det.state === 'done' && !ev) setStatus('empty', 'Done: take the card out for the next one');
  if (ev === 'capture') capture2(f);
}

// ---------- capture & image processing ----------
function setStatus(cls, text) { $('led').className = cls; $('statusText').textContent = text; $('stage').dataset.state = cls; }

function rotate(canvas, deg) {
  const c = document.createElement('canvas');
  const swap = deg % 180 !== 0;
  c.width = swap ? canvas.height : canvas.width; c.height = swap ? canvas.width : canvas.height;
  const x = c.getContext('2d'); x.translate(c.width / 2, c.height / 2); x.rotate(deg * Math.PI / 180);
  x.drawImage(canvas, -canvas.width / 2, -canvas.height / 2); return c;
}
function crop(canvas, x, y, w, h, scale = 1, prep = false) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, x, y, w, h, 0, 0, c.width, c.height);
  if (prep) { // greyscale + contrast stretch for OCR
    const im = ctx.getImageData(0, 0, c.width, c.height), d = im.data; let lo = 255, hi = 0;
    for (let i = 0; i < d.length; i += 4) { const g = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; d[i] = g; if (g < lo) lo = g; if (g > hi) hi = g; }
    const k = 255 / Math.max(1, hi - lo);
    for (let i = 0; i < d.length; i += 4) { const g = (d[i] - lo) * k; d[i] = d[i + 1] = d[i + 2] = g; }
    ctx.putImageData(im, 0, 0);
  }
  return c;
}

// ---------- card library (image fingerprints) ----------
let lib = null, libCards = null, libIdx = null; function imgUrl(image, size) { if (!image) return ''; if (image.includes('tcgplayer-cdn')) return image + (size === 'high' ? '_in_1000x1000.jpg' : '_200w.jpg'); if (image.includes('limitlesstcg')) return image + (size === 'high' ? '.png' : '_LG.png'); return image.includes('pokemontcg.io') ? image + (size === 'high' ? '_hires.png' : '.png') : image + '/' + size + '.webp'; } function libImage(id) { if (!libCards) return null; if (!libIdx) libIdx = new Map(libCards.map(r => [r[0], r[2]])); return libIdx.get(id) || null; }
async function loadLibrary() {
  try {
    const [c, h] = await Promise.all([fetch('index/cards.json'), fetch('index/hashes.bin')]);
    if (!c.ok || !h.ok) throw new Error('missing');
    libCards = await c.json(); lib = new Uint8Array(await h.arrayBuffer());
    if (lib.length !== libCards.length * 64) throw new Error('mismatch');
    await addJapanese(); addLearned(); $('libNote').textContent = `Card library: ${libCards.length.toLocaleString('en-GB')} cards${prefs.ja ? ' (with Japanese)' : ''}`;
  } catch (e) { lib = null; $('libNote').textContent = 'Card library not built yet'; }
}

// ---------- AI backup (Anthropic API, key kept on this phone only) ----------
const AI_MODEL = 'claude-haiku-5-5', PRICE_IN = 0.10 / 1e6, PRICE_OUT = 0.50 / 1e6; // US$ per token
let ai = ls.get('ai', { on: false, always: false, scans: 0, usd: 0 });
let aiKey = ls.get('ai-key', '');
function showAi() {
  $('aiOn').checked = !!ai.on; $('aiAlways').checked = !!ai.always;
  $('aiKey').value = aiKey ? '••••••••' + aiKey.slice(-4) : '';
  $('aiStats').textContent = ai.scans ? `${ai.scans} AI look-up${ai.scans > 1 ? 's' : ''} so far, about ${(ai.usd * rates.USD * 100).toFixed(1)}p in total.` : 'No AI look-ups yet.';
}
if (aiKey && !ai.auto2) { ai.on = true; ai.auto2 = true; ls.set('ai', ai); } const aiReady = () => !!(aiKey && ai.on);

async function askAI(jpegB64, cands) {
  const list = cands.map((c, n) => `${n + 1}. id=${c.id} | ${c.name} | ${c.setName || ''}`).join('\n');
  const prompt = `This photo shows one Pokémon trading card, lying flat. Identify it exactly.
${cands.length ? `A picture match suggests these possible cards (best first):\n${list}\nIf one of them is clearly this exact card (same artwork, same set), give its id.` : ''}
Read the card's name and the collector number printed at the bottom (like 4/102, 198/165, TG05/TG30 or SWSH050).
Reply with ONLY a JSON object: {"pick": "<id from the list or null>", "name": "<card name>", "number": "<collector number or null>", "set": "<set name if you know it, else null>", "language": "<language printed on the card>"}`;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': aiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: AI_MODEL, max_tokens: 1024, system: 'You identify Pokémon trading cards from photos. Reply with only a JSON object, no other text.', messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpegB64 } },
      { type: 'text', text: prompt }] }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = j?.error?.message || ('error ' + r.status);
    throw new Error(r.status === 401 ? 'The AI key was not accepted. Check it in AI backup below.' : r.status === 429 || r.status === 529 ? 'The AI is busy right now. Try again in a moment.' : 'AI look-up failed: ' + msg);
  }
  const u = j.usage || {};
  ai.scans++; ai.usd += (u.input_tokens || 0) * PRICE_IN + (u.output_tokens || 0) * PRICE_OUT; ls.set('ai', ai); showAi();
  const text = (j.content || []).filter(b => b.type === 'text').map(b => b.text || '').join('');
  aiLast = text + (j.stop_reason ? `\n[stop: ${j.stop_reason}]` : '');
  const got = parseAiJson(text);
  if (!got) throw new Error(`The AI reply could not be read (${j.stop_reason || 'no reason given'}). It said: ${text.slice(0, 140) || '(nothing)'}`);
  return got;
}
let aiLast = '';
// the reply should be JSON, but cope with code fences, extra words or a cut-off ending
function parseAiJson(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { } }
  const field = k => { const m = t.match(new RegExp('"' + k + '"\\s*:\\s*(null|"([^"]*)")')); return m ? (m[2] ?? null) : undefined; };
  const name = field('name'), number = field('number'), pick = field('pick');
  if (name === undefined && number === undefined && pick === undefined) return null;
  return { pick: pick || null, name: name || '', number: number || null, set: field('set') || null };
}

function toFingerprint(canvas) {
  const c = document.createElement('canvas'); c.width = C.FW; c.height = C.FH;
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high';
  x.drawImage(canvas, 0, 0, C.FW, C.FH);
  const d = x.getImageData(0, 0, C.FW, C.FH).data, rgb = new Uint8Array(C.FW * C.FH * 3);
  for (let i = 0, j = 0; i < d.length; i += 4, j += 3) { rgb[j] = d[i]; rgb[j + 1] = d[i + 1]; rgb[j + 2] = d[i + 2]; }
  return C.fingerprint(rgb);
}

async function capture(f) {
  if (busy) return; busy = true; finderUnsure = null;
  try {
    setStatus('busy', 'Reading card…');
    const s = f ? f.s : sizes();
    const full = document.createElement('canvas'); full.width = s.vw; full.height = s.vh;
    full.getContext('2d').drawImage(video, 0, 0);
    const mg = f ? f.mg : grab().mg;
    let box = medBase ? C.findCardBox(mg, medBase, s.mw, s.mh) : null;
    const k = s.vw / s.mw;
    if (!box) box = { x: s.mw * 0.1, y: s.mh * 0.1, w: s.mw * 0.8, h: s.mh * 0.8 }; // fall back to centre
    const bx = box.x * k, by = box.y * k, bw = box.w * k, bh = box.h * k;
    const m = Math.round(Math.max(bw, bh) * 0.05);
    const x0 = Math.max(0, bx - m), y0 = Math.max(0, by - m), x1 = Math.min(s.vw, bx + bw + m), y1 = Math.min(s.vh, by + bh + m);
    let withMargin = crop(full, x0, y0, x1 - x0, y1 - y0);
    if (withMargin.width > withMargin.height) withMargin = rotate(withMargin, 90);

    // tighten to the card's own edges, then measure centering
    const wm = withMargin.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, withMargin.width, withMargin.height);
    const e = C.findOuterEdges(wm.data, withMargin.width, withMargin.height);
    const card = e ? crop(withMargin, e.x0, e.y0, e.x1 - e.x0 + 1, e.y1 - e.y0 + 1) : crop(full, bx, by, bw, bh);
    const cent = C.measureCentering(wm.data, withMargin.width, withMargin.height);
    const upside = rotate(card, 180);
    dbg(card);

    // picture match against the library (upright and upside down)
    let cands = [], confident = false, matched = null;
    if (lib) {
      const best = C.bestMatches([toFingerprint(card), toFingerprint(upside)], lib, libCards.length, 12);
      await setsReady;
      cands = best.map(b => { const [id, name, image] = libCards[b.i]; const sid = id.slice(0, id.lastIndexOf('-')); return { id, name, image, score: b.score, setName: sets.get(sid)?.name || libCards[b.i][3] || sid }; });
      const b0 = cands[0], other = cands.find(c => c.name !== b0.name), twin = cands.find(c => c !== b0 && c.name === b0.name && c.score - b0.score < 3);
      confident = b0.score <= 28 && (!other || other.score - b0.score >= 8) && !twin;
      matched = b0;
      $('dbgText').textContent = `best: ${cands.slice(0, 5).map(c => `${c.id} ${c.name} ${c.score.toFixed(1)}`).join('\n')}\nconfident: ${confident}\ncentering: ${JSON.stringify(cent)}`;
    }
    const photo = crop(card, 0, 0, card.width, card.height, 240 / card.width).toDataURL('image/jpeg', 0.7);
    lastBig = crop(card, 0, 0, card.width, card.height, Math.min(1, 900 / card.height)).toDataURL('image/jpeg', 0.85).split(',')[1];
    if (pending) parkPending();
    if (awaitType) pickType(awaitType.opts[0], true);

    if (confident && !ai.always) { setStatus('busy', 'Looking up prices…'); return await showCard(matched.id, photo, cent, 'picture match'); }

    if (aiReady()) {
      setStatus('busy', 'Asking the AI…');
      let r;
      try { r = await askAI(lastBig, cands.slice(0, 8)); }
      catch (err) { showErr(err.message); $('dbgText').textContent += `\nAI raw: ${aiLast}`; if (cands.length) renderChoices(cands.slice(0, 9), photo, cent, null, '', true); return; }
      $('dbgText').textContent += `\nAI: ${JSON.stringify(r)}`;
      if (r.pick && cands.some(c => c.id === r.pick)) return await showCard(r.pick, photo, cent, 'AI');
      setStatus('busy', 'Looking up prices…');
      return await lookup({ parsed: r.number ? C.parseNumber(String(r.number)) : null, name: C.cleanName(r.name || ''), photo, cent, via: 'AI' });
    }
    if (cands.length) { renderChoices(cands.slice(0, 9), photo, cent, null, '', true); return; }
    renderFail(photo, null, '', cent);
  } catch (e) {
    console.error(e); showErr('Something went wrong reading that card. Try again, or type the name below.');
  } finally {
    busy = false; if (det.state === 'empty') setStatus('empty', 'Ready: slide a card in');
  }
}

const FRAMES = 5, NL = String.fromCharCode(10); function findCorners(canvas) { const W = 200, H = Math.round(canvas.height * W / canvas.width); const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(canvas, 0, 0, W, H); const d = x.getImageData(0, 0, W, H).data, N = W * H, lum = new Float32Array(N); for (let i = 0; i < N; i++) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; const rim = []; for (let i = 0; i < W; i++) rim.push(lum[i], lum[(H - 1) * W + i]); for (let j = 0; j < H; j++) rim.push(lum[j * W], lum[j * W + W - 1]); rim.sort((a, b) => a - b); const thr = rim[rim.length >> 1] + 35; const lab = new Int32Array(N); let best = 0, bestN = 0, cur = 0; const st = []; for (let i = 0; i < N; i++) { if (lum[i] <= thr || lab[i]) continue; cur++; let n = 0; st.push(i); lab[i] = cur; while (st.length) { const p = st.pop(); n++; const px = p % W, py = (p - px) / W; const nb = [px > 0 ? p - 1 : -1, px < W - 1 ? p + 1 : -1, py > 0 ? p - W : -1, py < H - 1 ? p + W : -1]; for (const q of nb) if (q >= 0 && !lab[q] && lum[q] > thr) { lab[q] = cur; st.push(q); } } if (n > bestN) { bestN = n; best = cur; } } if (bestN < N * 0.2) return null; const P = [null, null, null, null], v = [Infinity, -Infinity, -Infinity, Infinity]; for (let i = 0; i < N; i++) { if (lab[i] !== best) continue; const px = i % W, py = (i - px) / W, s = px + py, df = px - py; if (s < v[0]) { v[0] = s; P[0] = [px, py]; } if (df > v[1]) { v[1] = df; P[1] = [px, py]; } if (s > v[2]) { v[2] = s; P[2] = [px, py]; } if (df < v[3]) { v[3] = df; P[3] = [px, py]; } } const fit = pts => { const n = pts.length; if (n < 8) return null; let sa = 0, sb = 0, saa = 0, sab = 0; for (const [a, b] of pts) { sa += a; sb += b; saa += a * a; sab += a * b; } const den = n * saa - sa * sa; if (!den) return null; const m = (n * sab - sa * sb) / den; return [m, (sb - m * sa) / n]; }; const L = [], R = [], T = [], B = []; const yA = Math.min(P[0][1], P[1][1]), yB = Math.max(P[2][1], P[3][1]), xA = Math.min(P[0][0], P[3][0]), xB = Math.max(P[1][0], P[2][0]); const ty = (yB - yA) * 0.18, tx = (xB - xA) * 0.18; for (let y = Math.ceil(yA + ty); y <= yB - ty; y++) { let l = -1, r = -1; for (let x = 0; x < W; x++) if (lab[y * W + x] === best) { if (l < 0) l = x; r = x; } if (l >= 0) { L.push([y + 0.5, l]); R.push([y + 0.5, r + 1]); } } for (let x = Math.ceil(xA + tx); x <= xB - tx; x++) { let t = -1, b = -1; for (let y = 0; y < H; y++) if (lab[y * W + x] === best) { if (t < 0) t = y; b = y; } if (t >= 0) { T.push([x + 0.5, t]); B.push([x + 0.5, b + 1]); } } const fl = fit(L), fr = fit(R), ft = fit(T), fb = fit(B); let Q; const k = canvas.width / W; if (fl && fr && ft && fb) { const meet = (v, hz) => { const y = (hz[0] * v[1] + hz[1]) / (1 - hz[0] * v[0]); return [v[0] * y + v[1], y]; }; Q = [meet(fl, ft), meet(fr, ft), meet(fr, fb), meet(fl, fb)].map(p => [p[0] * k, p[1] * k]); } else { Q = P.map(p => [(p[0] + 0.5) * k, (p[1] + 0.5) * k]); const cx0 = (Q[0][0] + Q[1][0] + Q[2][0] + Q[3][0]) / 4, cy0 = (Q[0][1] + Q[1][1] + Q[2][1] + Q[3][1]) / 4; Q = Q.map(p => [cx0 + (p[0] - cx0) * 1.015, cy0 + (p[1] - cy0) * 1.015]); } const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]); const w = (dist(Q[0], Q[1]) + dist(Q[3], Q[2])) / 2, h = (dist(Q[0], Q[3]) + dist(Q[1], Q[2])) / 2; if (!(w / h >= 0.62 && w / h <= 0.82) || w < canvas.width * 0.45) return null; return Q; } function homography(src, dst) { const A = [], b = []; for (let i = 0; i < 4; i++) { const [x, y] = dst[i], [u, v] = src[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v); } for (let i = 0; i < 8; i++) { let m = i; for (let j = i + 1; j < 8; j++) if (Math.abs(A[j][i]) > Math.abs(A[m][i])) m = j; [A[i], A[m]] = [A[m], A[i]]; [b[i], b[m]] = [b[m], b[i]]; for (let j = i + 1; j < 8; j++) { const f = A[j][i] / A[i][i]; for (let q = i; q < 8; q++) A[j][q] -= f * A[i][q]; b[j] -= f * b[i]; } } const h = new Array(8); for (let i = 7; i >= 0; i--) { let s = b[i]; for (let q = i + 1; q < 8; q++) s -= A[i][q] * h[q]; h[i] = s / A[i][i]; } return h; } function warpCard(canvas, quad, W, H) { const h = homography(quad, [[0, 0], [W, 0], [W, H], [0, H]]); const sw = canvas.width, sh = canvas.height, src = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data; const out = document.createElement('canvas'); out.width = W; out.height = H; const ox = out.getContext('2d'), im = ox.createImageData(W, H), o = im.data; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const X = x + 0.5, Y = y + 0.5, z = h[6] * X + h[7] * Y + 1, u = (h[0] * X + h[1] * Y + h[2]) / z - 0.5, v = (h[3] * X + h[4] * Y + h[5]) / z - 0.5; const x0 = Math.max(0, Math.min(sw - 2, Math.floor(u))), y0 = Math.max(0, Math.min(sh - 2, Math.floor(v))), fx = Math.min(1, Math.max(0, u - x0)), fy = Math.min(1, Math.max(0, v - y0)); const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, j = (y * W + x) * 4; for (let c = 0; c < 3; c++) o[j + c] = (src[i00 + c] * (1 - fx) + src[i10 + c] * fx) * (1 - fy) + (src[i01 + c] * (1 - fx) + src[i11 + c] * fx) * fy; o[j + 3] = 255; } ox.putImageData(im, 0, 0); return out; } function cardFromFrame(full, x0, y0, w, h) { let wmc = crop(full, x0, y0, w, h); if (wmc.width > wmc.height) wmc = rotate(wmc, 90); const q = findCorners(wmc); if (q) return { card: warpCard(wmc, q, 500, 698), wm: wmc, straightened: true }; const d = wmc.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, wmc.width, wmc.height); const e = C.findOuterEdges(d.data, wmc.width, wmc.height); return { card: e ? crop(wmc, e.x0, e.y0, e.x1 - e.x0 + 1, e.y1 - e.y0 + 1) : wmc, wm: wmc, straightened: false }; } function sharpness(canvas) { const c = document.createElement('canvas'); c.width = 160; c.height = 224; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(canvas, 0, 0, 160, 224); const d = x.getImageData(0, 0, 160, 224).data, g = q => d[q] + d[q + 1] + d[q + 2]; let s = 0; for (let y = 1; y < 223; y++) for (let i = 1; i < 159; i++) { const p = (y * 160 + i) * 4, l = 4 * g(p) - g(p - 4) - g(p + 4) - g(p - 640) - g(p + 640); s += l * l; } return s; } function voteMatches(fps) { const per = fps.map(q => C.bestMatches(q, lib, libCards.length, 16)); const byId = new Map(); per.forEach((best, f) => { const seen = new Set(); best.forEach(b => { const id = libCards[b.i][0]; if (seen.has(id)) return; seen.add(id); let e = byId.get(id); if (!e) { e = { i: b.i, s: new Array(per.length).fill(null), wins: 0 }; byId.set(id, e); } e.s[f] = b.score; }); byId.get(libCards[best[0].i][0]).wins++; }); per.forEach((best, f) => { const worst = best[best.length - 1].score + 5; for (const e of byId.values()) if (e.s[f] == null) e.s[f] = worst; }); return [...byId.values()].map(e => ({ i: e.i, wins: e.wins, score: e.s.reduce((a, b) => a + b, 0) / e.s.length })).sort((a, b) => a.score - b.score); } let learned = ls.get('learned-v1', []); const photoFp = new Map(ls.get('photo-fp-v1', [])); function phKey(photo) { let h = 5381; for (let i = 0; i < photo.length; i += 7) h = (h * 33 + photo.charCodeAt(i)) | 0; return h + ':' + photo.length; } function toB64(u) { let s = ''; for (const ch of u) s += String.fromCharCode(ch); return btoa(s); } function fromB64(s) { return Uint8Array.from(atob(s), ch => ch.charCodeAt(0)); } function rememberFp(photo, fp) { if (!photo || !fp) return; photoFp.set(phKey(photo), toB64(fp)); while (photoFp.size > 300) photoFp.delete(photoFp.keys().next().value); ls.set('photo-fp-v1', [...photoFp]); } function addLearnedRows(list) { if (!lib || !list.length) return; const all = new Uint8Array(lib.length + list.length * 64); all.set(lib); list.forEach((x, k) => all.set(fromB64(x.fp), lib.length + k * 64)); lib = all; libCards = libCards.concat(list.map(x => [x.id, x.name, x.image, x.set, 'learned'])); libIdx = null; } function addLearned() { addLearnedRows(learned); renderLearned(); } function learn(c, photo) { const f = photo && photoFp.get(phKey(photo)); if (!f || !lib || learned.some(x => x.fp === f)) return; const x = { id: c.id, name: c.name, image: libImage(c.id) || c.image || '', set: c.set?.name || '', fp: f, at: Date.now() }; learned.push(x); const mine = learned.filter(y => y.id === c.id); if (mine.length > 5) learned.splice(learned.indexOf(mine[0]), 1); if (learned.length > 3000) learned.shift(); ls.set('learned-v1', learned); addLearnedRows([x]); renderLearned(); } function renderLearned() { if ($('learnNote')) $('learnNote').textContent = learned.length ? 'Learned from your corrections: ' + learned.length + ' card picture' + (learned.length > 1 ? 's' : '') + '. Cards you correct are recognised straight away next time.' : 'When you pick or type in the right card after a scan, the scanner remembers it for next time.'; } $('setFlash').closest('.box').insertAdjacentHTML('beforeend', '<p class="small" id="learnNote" style="margin:10px 0 0"></p><div class="ctrls" style="margin-bottom:0"><button id="forgetLearn">Forget learned cards</button></div>'); renderLearned(); $('forgetLearn').onclick = () => { if (!learned.length) return; if (!$('forgetLearn').dataset.sure) { $('forgetLearn').dataset.sure = 1; $('forgetLearn').textContent = 'Tap again to forget ' + learned.length; return; } learned = []; ls.set('learned-v1', learned); delete $('forgetLearn').dataset.sure; $('forgetLearn').textContent = 'Forget learned cards'; renderLearned(); $('libNote').textContent = 'Loading card library…'; loadLibrary(); }; async function capture2(f) { if (busy) return; busy = true; finderUnsure = null; try { setStatus('busy', 'Reading card…'); const s = f ? f.s : sizes(); const grabFull = () => { const c = document.createElement('canvas'); c.width = s.vw; c.height = s.vh; c.getContext('2d').drawImage(video, 0, 0); return c; }; const fulls = [grabFull()]; const mg = f ? f.mg : grab().mg; let box = medBase ? C.findCardBox(mg, medBase, s.mw, s.mh) : null; const k = s.vw / s.mw; if (!box) box = { x: s.mw * 0.1, y: s.mh * 0.1, w: s.mw * 0.8, h: s.mh * 0.8 }; const bx = box.x * k, by = box.y * k, bw = box.w * k, bh = box.h * k, m = Math.round(Math.max(bw, bh) * 0.05); const x0 = Math.max(0, bx - m), y0 = Math.max(0, by - m), x1 = Math.min(s.vw, bx + bw + m), y1 = Math.min(s.vh, by + bh + m); for (let n = 1; n < FRAMES; n++) { await sleep(90); fulls.push(grabFull()); } if (prefs.buzz) navigator.vibrate?.(60); const views = fulls.map(full => cardFromFrame(full, x0, y0, x1 - x0, y1 - y0)); let bi = 0, bs = -1; views.forEach((v, i) => { v.sharp = sharpness(v.card); if (v.sharp > bs) { bs = v.sharp; bi = i; } }); views.sort((a, b) => b.sharp - a.sharp); views.length = Math.min(views.length, 3); bi = 0; const card = views[bi].card, wmc = views[bi].wm; const wm = wmc.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, wmc.width, wmc.height); const cent = C.measureCentering(wm.data, wmc.width, wmc.height); dbg(card); let cands = [], confident = false, matched = null, fp = null; if (lib) { const fps = views.map(v => [toFingerprint(v.card), toFingerprint(rotate(v.card, 180))]); fp = fps[bi][0]; const best = voteMatches(fps).slice(0, 12); await setsReady; cands = best.map(b => { const [id, name, image] = libCards[b.i]; const sid = id.slice(0, id.lastIndexOf('-')); return { id, name, image, score: b.score, wins: b.wins, setName: sets.get(sid)?.name || libCards[b.i][3] || sid }; }); const b0 = cands[0], other = cands.find(c => c.name !== b0.name), twin = cands.find(c => c !== b0 && c.name === b0.name && c.score - b0.score < 3); confident = b0.score <= 28 && (!other || other.score - b0.score >= 8) && !twin && b0.wins * 2 > views.length; matched = b0; $('dbgText').textContent = 'steady: ' + JSON.stringify(det.info) + NL + 'frames: ' + views.length + ', straightened: ' + views.filter(v => v.straightened).length + ', sharpest: ' + (bi + 1) + NL + 'best: ' + cands.slice(0, 5).map(c => c.id + ' ' + c.name + ' ' + c.score.toFixed(1) + ' (' + c.wins + ' wins)').join(NL) + NL + 'confident: ' + confident + NL + 'centering: ' + JSON.stringify(cent); } const photo = crop(card, 0, 0, card.width, card.height, 240 / card.width).toDataURL('image/jpeg', 0.7); lastBig = crop(card, 0, 0, card.width, card.height, Math.min(1, 900 / card.height)).toDataURL('image/jpeg', 0.85).split(',')[1]; rememberFp(photo, fp); if (pending) parkPending(); if (awaitType) pickType(awaitType.opts[0], true); if (confident && !ai.always) { setStatus('busy', 'Looking up prices…'); return await showCard(matched.id, photo, cent, 'picture match'); } if (aiReady()) { setStatus('busy', 'Asking the AI…'); let r; try { r = await askAI(lastBig, cands.slice(0, 8)); } catch (err) { showErr(err.message); $('dbgText').textContent += NL + 'AI raw: ' + aiLast; if (cands.length) renderChoices(cands.slice(0, 9), photo, cent, null, '', true); return; } $('dbgText').textContent += NL + 'AI: ' + JSON.stringify(r); if (r.pick && cands.some(c => c.id === r.pick)) return await showCard(r.pick, photo, cent, 'AI'); if (!r.name && !r.number) { setStatus('busy', 'Asking the AI again…'); const r2 = await askAI(lastBig, []).catch(() => null); if (r2) r = r2; $('dbgText').textContent += NL + 'AI (no list): ' + JSON.stringify(r2); } setStatus('busy', 'Looking up prices…'); return await lookup({ parsed: r.number ? C.parseNumber(String(r.number)) : null, name: C.cleanName(r.name || ''), photo, cent, via: 'AI' }); } if (cands.length) { renderChoices(cands.slice(0, 9), photo, cent, null, '', true); return; } renderFail(photo, null, '', cent); } catch (e) { console.error(e); showErr('Something went wrong reading that card. Try again, or type the name below.'); } finally { busy = false; if (det.state === 'empty') setStatus('empty', 'Ready: slide a card in'); } } function dbg(c) { const d = $('dbg'); d.width = c.width; d.height = c.height; d.getContext('2d').drawImage(c, 0, 0); }

// ---------- lookup ----------
async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); }

async function lookup({ parsed, name, photo, cent, via, setOnly }) {
  hideErr();
  let cards = [];
  try {
    if (parsed) {
      await setsReady;
      const vars = C.localIdVariants(parsed);
      // sets whose printed total matches, e.g. the 102 in 4/102; then fetch that exact card from each
      const cand = parsed.total ? [...sets.values()].filter(s => s.official === parsed.total || s.total === parsed.total) : [];
      if (cand.length && cand.length <= 30) {
        const got = await Promise.all(cand.flatMap(s => vars.map(v =>
          fetch(`${API}/cards/${encodeURIComponent(s.id + '-' + v)}`).then(r => r.ok ? r.json() : null).catch(() => null))));
        const seen = new Set();
        for (const c of got) if (c && c.id && !seen.has(c.id)) { seen.add(c.id); cards.push({ id: c.id, localId: c.localId, name: c.name, image: c.image || libImage(c.id) }); }
      }
      if (!cards.length) { // no set total to go on: every card with this number, exact matches only
        const n = String(parseInt(parsed.number, 10));
        const j = await getJSON(`${API}/cards?localId=${encodeURIComponent(vars[vars.length - 1])}`);
        cards = j.filter(c => c && c.localId && (vars.includes(c.localId) || (!parsed.prefix && String(parseInt(c.localId, 10)) === n && /^\d+$/.test(c.localId))));
      }
    }
    if (!cards.length && name && name.length >= 3) {
      cards = await getJSON(`${API}/cards?name=${encodeURIComponent(name)}`);
    }
  } catch (e) { showErr('Could not reach the card database. Check your internet connection.'); return; }
  cards = cards.filter(c => c && c.id && c.localId); if (setOnly) { const f = cards.filter(c => c.id.startsWith(setOnly.id + '-')); if (f.length) cards = f; }
  if (!cards.length) { renderFail(photo, parsed, name, cent); return; }
  const { list, confident } = C.rankCandidates(cards, sets, parsed, name); const order = [...sets.keys()]; list.sort((a, b) => (b.score - a.score) || (order.indexOf(b.setId) - order.indexOf(a.setId)));
  if (confident) return showCard(list[0].id, photo, cent, via);
  renderChoices(list, photo, cent, parsed, name, !!via);
}

// The versions a card comes in, each with its price in pounds. TCGdex's variant flags are incomplete,
// so a TCGplayer price for a version also counts as proof that it exists.
function variantOptions(c) {
  const v = c.variants || {}, cm = c.pricing?.cardmarket || {}, tp = c.pricing?.tcgplayer || {};
  const eur = x => (typeof x === 'number' && x > 0) ? x * rates.EUR : null;
  const usd = o => (o && typeof o.marketPrice === 'number') ? o.marketPrice * rates.USD : (o && typeof o.midPrice === 'number') ? o.midPrice * rates.USD : null;
  const hasNormal = v.normal || tp.normal, hasHolo = v.holo || tp.holofoil || tp['unlimited-holofoil'];
  const opts = [];
  if (hasNormal) opts.push({ key: 'normal', label: 'Normal', gbp: eur(cm.trend) ?? usd(tp.normal) });
  if (hasHolo) opts.push({ key: 'holo', label: 'Holo (shiny picture)', gbp: (!hasNormal ? eur(cm.trend) : null) ?? usd(tp.holofoil || tp['unlimited-holofoil']) });
  if (v.reverse || tp['reverse-holofoil']) opts.push({ key: 'reverse', label: 'Reverse holo (shiny border)', gbp: eur(cm['trend-holo']) ?? usd(tp['reverse-holofoil']) });
  const fe = tp['1st-edition-holofoil'] || tp['1st-edition-normal'] || tp['1st-edition'];
  if (v.firstEdition || fe) opts.push({ key: 'first', label: '1st Edition (stamp left of picture)', gbp: usd(fe) });
  if (!opts.length) opts.push({ key: 'normal', label: 'Normal', gbp: eur(cm.trend ?? cm.avg) ?? usd(Object.values(tp).find(o => o && typeof o === 'object')) });
  return opts;
}
let awaitType = null; // a shown card whose version hasn't been picked yet

async function showCard(id, photo, cent, via, picked) { if (finderUnsure) { dropUnsure(finderUnsure); finderUnsure = null; }
  let c;
  try { c = await getJSON(cardUrl(id)); }
  catch (e) { showErr('Could not load that card. Try again.'); return; }
  if (id.startsWith('ja:')) { c.id = id; if (c.set) c.set = { ...c.set, id: 'ja:' + c.set.id }; } if (!c.image) c.image = libImage(c.id); if ((picked || via === 'search') && photo) learn(c, photo);
  const rows = C.summarisePrices(c.pricing, rates) || [];
  const main = rows.find(r => r.src === 'Cardmarket' && r.gbp != null) || rows.find(r => r.gbp != null);
  const cg = C.centeringGrade(cent);
  const opts = variantOptions(c);
  current = { id: c.id, name: c.name, set: c.set?.name || '', number: `${c.localId}/${c.set?.cardCount?.official ?? '?'}`, value: opts[0].gbp ?? main?.gbp ?? null, variant: opts[0].label.replace(/ \(.*/, ''), img: c.image ? imgUrl(c.image, 'low') : photo, centering: cg?.worst ?? null,
    types: c.types || [], rarity: c.rarity || '', setId: c.set?.id, localId: c.localId, setTotal: c.set?.cardCount?.official };
  current.opts = opts.map(o => ({ label: o.label.replace(/ \(.*/, ''), gbp: o.gbp }));
  const ask = opts.length > 1;
  const img = c.image ? imgUrl(c.image, 'high') : photo;
  const have = scans.filter(s => s.id === c.id).length;
  const col = typeCol(c.types);
  const tr = trendOf(c.pricing?.cardmarket);
  const bar = (label, p) => p ? `<div class="bar"><span>${label}</span><div class="track"><i style="left:calc(${p[0]}% - 2px)"></i></div><b>${p[0]}/${p[1]}</b></div>` : `<div class="bar"><span>${label}</span><span class="small">not measured</span><span></span></div>`;
  $('result').innerHTML = `<div class="res" style="background:radial-gradient(ellipse at 50% 0%, ${col}40 0%, var(--card2) 62%)">
    <div class="hero">
      <div class="cardpic${foilLook(current) ? ' foil' : ''}"><img src="${esc(img)}" alt="${esc(c.name)}"></div>
      <h2>${esc(c.name)}</h2>
      <div class="meta">${esc(c.set?.name || '')} · ${esc(c.localId)}/${esc(c.set?.cardCount?.official ?? '?')}${c.rarity ? ' · ' + esc(c.rarity) : ''}</div>
      <div class="pills">${typePills(c.types)}${jpPill(c.id)}${have ? `<span class="chip" style="background:rgba(79,195,247,.16);color:#8FD8FA">You already have ${have}</span>` : ''}<span id="gradePill">${ask ? '' : gradePill(current)}</span></div>
      ${via ? `<div class="small">Found by ${esc(via)}${photo ? ' · <a href="#" id="notIt">not this card?</a>' : ''}</div>` : ''}
    </div>
    <div class="price"><div><span class="small">Market value</span><div class="big" id="bigPrice">${ask ? '?' : gbp(current.value)}</div><div class="small" id="priceNote">${ask ? 'Pick the version below' : esc(current.variant)}</div></div>
      ${tr ? `<div style="text-align:right">${tr.svg}<div class="small ${tr.pct >= 0 ? 'up' : 'down'}">${tr.pct >= 0 ? '▲' : '▼'} ${Math.abs(tr.pct).toFixed(0)}% vs 30-day average</div></div>` : ''}</div>
    ${ask ? `<div class="sec" id="typeBox"><h3>Which version is it?</h3><div class="types">${opts.map((o, i) => `<button data-i="${i}">${esc(o.label.replace(/ \(.*/, ''))}<span class="small">${gbp(o.gbp)}</span></button>`).join('')}</div><p class="small" style="margin:8px 0 0">${esc(opts.map(o => o.label).filter(l => /\(/.test(l)).join(' · '))}</p></div>` : ''}
    <div class="sec"><h3>Centering (front)</h3>${cent ? bar('Left/right', cent.lr) + bar('Top/bottom', cent.tb) + `<p class="small"><b>${esc(cg.label)}</b>. Corners, edges and surface need checking by eye.</p>` : '<p class="small">Borders couldn\'t be measured (full-art cards have none). Check centering by eye.</p>'}</div>
    <details class="sec"><summary class="small">All prices</summary>${rows.length ? `<div class="tw"><table><tr><th>Source</th><th>Variant</th><th class="n">Market</th><th class="n">Low</th><th class="n">≈ £</th></tr>${rows.map(r => `<tr><td>${esc(r.src)}</td><td>${esc(r.variant)}</td><td class="n">${money(r.trend, r.cur)}</td><td class="n">${money(r.low, r.cur)}</td><td class="n"><b>${gbp(r.gbp)}</b></td></tr>`).join('')}</table></div>
      <p class="small">${c.pricing?.cardmarket?.updated ? 'Cardmarket updated ' + esc(new Date(c.pricing.cardmarket.updated).toLocaleDateString('en-GB')) + '.' : ''}</p>` : '<p class="small">No marketplace prices for this card.</p>'}</details>
    <div class="row"><button class="red" id="saveBtn">Add to binder</button><button id="wrongBtn">Wrong card?</button>${photo && aiKey && lastBig ? '<button id="fakeBtn">Fake check</button>' : ''}<button id="shareBtn">Share</button></div>
    <div id="fakeOut"></div>
  </div>`;
  $('saveBtn').onclick = () => current ? save() : undoSave();
  awaitType = ask ? { opts, entry: current } : null;
  if (ask) $('typeBox').querySelectorAll('button').forEach(b => b.onclick = () => pickType(opts[+b.dataset.i], false));
  if ($('fakeBtn')) { const big = lastBig, off = c.image ? imgUrl(c.image, 'high') : null, nm = c.name; $('fakeBtn').onclick = () => fakeCheck(big, off, nm); }
  const shown = current; $('shareBtn').onclick = () => shareCard({ ...shown, hi: img });
  $('wrongBtn').onclick = () => { $('q').focus(); $('q').value = c.name; };
  if ($('notIt')) $('notIt').onclick = ev => { ev.preventDefault(); if (lastChoices) renderChoices(...lastChoices); else { $('q').focus(); $('q').value = c.name; } };
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (pending && pending.photo === photo) { resolvePending(); }
  if (autoAdd && (via || picked) && photo && !ask) save();
  if (ask) { autoAddAfterType = !!(autoAdd && (via || picked) && photo); }
}
// Cardmarket's 30-day, 7-day and 1-day averages and today's trend, as a small line
function trendOf(cm) {
  if (!cm) return null;
  const pts = [cm.avg30, cm.avg7, cm.avg1, cm.trend].filter(v => typeof v === 'number' && v > 0);
  if (pts.length < 3 || !cm.avg30) return null;
  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1;
  const xy = pts.map((v, i) => `${(i / (pts.length - 1) * 110 + 5).toFixed(1)},${(34 - (v - lo) / span * 28).toFixed(1)}`).join(' ');
  const pct = (pts[pts.length - 1] - cm.avg30) / cm.avg30 * 100;
  return { pct, svg: `<svg width="120" height="40" viewBox="0 0 120 40" role="img" aria-label="Price over the last 30 days"><polyline points="${xy}" fill="none" stroke="${pct >= 0 ? '#4CC26B' : '#FF8A8A'}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>` };
}
let autoAddAfterType = false, savedFrom = null;

// set the version (and its price); saves it if auto-add is on, or updates it if it's already in the list
function pickType(o, guessed) {
  if (!awaitType) return;
  const e = awaitType.entry; awaitType = null;
  e.variant = o.label.replace(/ \(.*/, '') + (guessed ? ' (guessed)' : ''); e.value = o.gbp;
  if ($('bigPrice')) { $('bigPrice').textContent = gbp(o.gbp); $('priceNote').textContent = e.variant; }
  if ($('typeBox')) $('typeBox').querySelectorAll('button').forEach(b => { b.disabled = true; b.classList.toggle('on', b.textContent.startsWith(o.label)); });
  if ($('gradePill')) $('gradePill').innerHTML = gradePill(e);
  if (lastSaved && savedFrom === e) { Object.assign(lastSaved, { variant: e.variant, value: e.value, v0: e.value, opts: e.opts }); ls.set('scans-v1', scans); renderList(); }
  else if (current === e && autoAddAfterType) save();
}

let lastChoices = null;
function renderChoices(list, photo, cent, parsed, name, fromScan, unsureAt) {
  lastChoices = [list, photo, cent, parsed, name, fromScan, unsureAt]; const sidOf = c => c.setId || c.id.slice(0, c.id.lastIndexOf('-')); const setsIn = [...new Map(list.map(c => [sidOf(c), c.setName || sidOf(c)])).entries()]; const filt = list.length > 12 && setsIn.length > 1 ? `<select id="choiceSet" aria-label="Filter by set" style="width:100%;margin:0 0 10px"><option value="">All sets (${list.length} cards)</option>${setsIn.map(([id, n]) => `<option value="${esc(id)}">${esc(n)} (${list.filter(c => sidOf(c) === id).length})</option>`).join('')}</select>` : '';
  if (fromScan && photo && !unsureAt) pending = { photo, cent, big: lastBig, cands: list.slice(0, 9).map(c => ({ id: c.id, name: c.name, image: c.image, setName: c.setName })) };
  $('result').innerHTML = `<div class="res"><div class="sec" style="border:0"><h3>Which card is it? ${parsed ? 'Number ' + esc(parsed.text) : ''} ${name ? '· “' + esc(name) + '”' : ''}</h3>
    ${filt}<div class="choices" id="choiceGrid"></div><div id="choiceMore"></div>
    ${photo ? `<div class="row" style="border:0;padding:12px 0 0">${aiKey && (pending?.big || unsureAt) ? '<button id="noneAi">None of these: ask the AI</button>' : ''}<button id="noneSearch">None of these: type it in</button></div><div id="finderSlot"></div>
    <p class="small">${unsureAt ? 'Saved from an earlier scan.' : 'Take the card out to save it to Needs checking and carry on.'}</p>` : ''}</div></div>`;
  let shown = 12, view = list; const draw = () => { $('choiceGrid').innerHTML = view.slice(0, shown).map(c => `<button data-id="${esc(c.id)}"><img src="${esc(imgUrl(c.image || libImage(c.id), 'low'))}" alt="" loading="lazy">${esc(c.name)}<span class="small">${esc(c.setName)}</span></button>`).join(''); $('choiceMore').innerHTML = view.length > shown ? `<div class="ctrls"><button id="moreChoices">Show more (${view.length - shown} left)</button></div>` : ''; if ($('moreChoices')) $('moreChoices').onclick = () => { shown += 12; draw(); }; }; draw(); if ($('choiceSet')) $('choiceSet').onchange = e => { view = e.target.value ? list.filter(c => sidOf(c) === e.target.value) : list; shown = 12; draw(); }; $('choiceGrid').onclick = e => { const b = e.target.closest('button[data-id]'); if (!b) return; if (unsureAt) dropUnsure(unsureAt); showCard(b.dataset.id, photo, cent, null, true); };
  if ($('noneSearch')) $('noneSearch').onclick = () => { $('finderSlot').innerHTML = finderHtml(); wireFinder(photo, cent, unsureAt); $('fName').focus(); $('finder').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
  if ($('noneAi')) $('noneAi').onclick = async () => {
    const big = unsureAt ? (unsure.find(u => u.at === unsureAt) || {}).big : pending?.big;
    if (!big) { showErr('The photo for this card is no longer available. Slide it in again.'); return; }
    $('noneAi').disabled = true; $('noneAi').textContent = 'Asking the AI…';
    try {
      const r = await askAI(big, []);
      if (unsureAt) dropUnsure(unsureAt);
      await lookup({ parsed: r.number ? C.parseNumber(String(r.number)) : null, name: C.cleanName(r.name || ''), photo, cent, via: 'AI' });
    } catch (err) { showErr(err.message); $('noneAi').disabled = false; $('noneAi').textContent = 'None of these: ask the AI'; }
  };
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderFailOld(photo, parsed, name) {
  $('result').innerHTML = `<div class="res"><div class="top"><img class="card" src="${esc(photo)}" alt="Photo"><div><h2>Couldn't read this card</h2><p class="small">${parsed || name ? 'No match for ' + esc((parsed?.text || '') + ' ' + (name || '')) + '.' : 'The number at the bottom wasn\'t readable.'} Check the card is flat and lit without glare, or type the name and number above.</p></div></div></div>`;
}

function renderFail(photo, parsed, name, cent) { $('result').innerHTML = `<div class="res" style="padding:14px"><div style="display:flex;gap:12px;align-items:center">${photo ? `<img src="${esc(photo)}" alt="Photo" style="width:84px;border-radius:8px;flex:none">` : ''}<div><h2 style="font-size:20px">Couldn't match this card</h2><p class="small" style="margin:4px 0 0">${parsed || name ? 'Nothing found for ' + esc((parsed?.text || '') + ' ' + (name || '')) + '.' : 'The picture match was not sure.'} Type what's printed on it below.</p></div></div>${finderHtml()}</div>`; wireFinder(photo, cent || null, null); } let codes = null, finderUnsure = null, finderLast = { n: '', num: '', set: '' }; async function loadCodes() { if (codes) return codes; const c = ls.get('set-codes2', null); if (c && Date.now() - c.at < 30 * 864e5) return (codes = c.map); const map = {}; try { await setsReady; const j = await getJSON('https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master/sets/en.json'); const norm = t => (t || '').toLowerCase().replace(/[^a-z0-9]/g, ''); const byName = new Map([...sets.values()].map(s => [norm(s.name), s.id])); for (const p of j) { if (!p.ptcgoCode) continue; const alt = p.id.replace(/pt/g, '.').replace(/^(sv|me)([0-9])(?![0-9])/, '$10$2'); const id = byName.get(norm(p.name)) || (sets.has(p.id) ? p.id : sets.has(alt) ? alt : null); if (!id) continue; const k = p.ptcgoCode.toUpperCase(); if (!map[k]) map[k] = id; const m = k.match(/^PR-([A-Z]+)$/); if (m && !map[m[1] + 'P']) map[m[1] + 'P'] = id; } if (!map.MEP && sets.has('mep')) map.MEP = 'mep'; if (Object.keys(map).length) ls.set('set-codes2', { at: Date.now(), map }); } catch (e) { if (c) return (codes = c.map); } return (codes = map); } function setFromText(t) { const norm = x => (x || '').toLowerCase().replace(/[^a-z0-9]/g, ''); const n = norm(t); if (!n) return null; let best = null; for (const st of sets.values()) { const sn = norm(st.name); if (sn === n) return st; if (n.length >= 3 && (sn.includes(n) || n.includes(sn)) && (!best || sn.length > norm(best.name).length)) best = st; } return best; } function finderHtml() { const v = finderLast; return `<div class="box" id="finder"><h3>Find it by hand</h3><p class="small" style="margin:0 0 8px">Copy what's printed on the card. Leave a box empty if it isn't on the card.</p><label class="small" for="fName">Name at the top</label><input id="fName" type="search" value="${esc(v.n)}" placeholder="e.g. Charizard ex" style="width:100%;margin:4px 0 10px"><label class="small" for="fNum">Number at the bottom</label><input id="fNum" type="search" value="${esc(v.num)}" placeholder="e.g. 199/165 or SWSH260" style="width:100%;margin:4px 0 10px"><label class="small" for="fSet">Set code or set name</label><input id="fSet" type="search" value="${esc(v.set)}" placeholder="e.g. SVI, PAL, MEW or Jungle" style="width:100%;margin:4px 0 10px"><button class="primary" id="fGo" style="width:100%">Find this card</button><p class="small" id="fNote" style="margin:8px 0 0">Very old cards have no number or code: type the name and the set name, then pick it by its picture.</p></div>`; } function wireFinder(photo, cent, unsureAt) { if (!$('fGo')) return; $('fGo').onclick = async () => { finderLast = { n: $('fName').value.trim(), num: $('fNum').value.trim(), set: $('fSet').value.trim() }; const nm = C.cleanName(finderLast.n), numT = finderLast.num, setT = finderLast.set; if (!nm && !numT) { $('fNote').textContent = 'Type at least the name or the number.'; return; } $('fGo').disabled = true; $('fGo').textContent = 'Searching…'; await setsReady; let st = null; if (setT) { const cm = await loadCodes(); const id = cm[setT.toUpperCase().replace(/[^A-Z0-9-]/g, '')]; st = id ? sets.get(id) : setFromText(setT); } const pm = numT.match(/^([A-Za-z]{0,5})[ -]?([0-9]{1,3})$/); const parsed = numT ? (C.parseNumber(numT) || (pm ? { number: pm[2], prefix: pm[1].toUpperCase(), total: null, text: numT } : null)) : null; finderUnsure = unsureAt || null; if (st && parsed) { for (const v of C.localIdVariants(parsed)) { try { const c = await getJSON(`${API}/cards/${encodeURIComponent(st.id + '-' + v)}`); if (c && c.id) return showCard(c.id, photo, cent, 'search', true); } catch (e) { } } } await lookup({ parsed, name: nm, setOnly: st, photo, cent, via: 'search' }); }; } function splitSet(q) { const norm = t => ' ' + t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' '; const nq = norm(q); let best = null; for (const st of sets.values()) { const n = norm(st.name || ''); if (n.trim().length >= 3 && nq.includes(n) && (!best || n.length > best.n.length)) best = { st, n }; } if (!best) return { rest: q, set: null }; const rest = nq.replace(best.n, ' ').trim(); return rest.length >= 3 ? { rest, set: best.st } : { rest: q, set: null }; } // ---------- manual search ----------
$('searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  const parsed = C.parseNumber(q) || (/^\d{1,3}$/.test(q) ? { number: q, prefix: '', total: null, text: q } : null);
  const name = C.cleanName(q.replace(/[A-Z]{0,4}\d+\s*\/\s*[A-Z]{0,4}\d+/i, '').replace(/^\d+$/, ''));
  $('q').blur(); await setsReady; const sp = parsed ? { rest: q, set: null } : splitSet(q);
  await lookup({ parsed, name: sp.set ? C.cleanName(sp.rest) : name, setOnly: sp.set, photo: pending ? pending.photo : '', cent: pending ? pending.cent : null, via: pending ? 'search' : undefined });
});

// ---------- collection ----------
let current = null, autoAdd = ls.get('autoAdd2', true), lastSaved = null;
// label, styles and Needs checking section are added here so the page itself needs no change
$('unsureSlot').insertAdjacentHTML('beforeend', '<div id="unsureBox" style="display:none"><div class="chd"><h2>Needs checking</h2><span class="small" id="unsureCount"></span></div><p class="small">Cards the scanner wasn\'t sure about. Tap one to pick the right card.</p><div id="unsureList"></div></div>');
let unsure = ls.get('unsure-v1', []);
function saveUnsure() { ls.set('unsure-v1', unsure.map(u => ({ ...u, big: undefined }))); }
function renderUnsure() {
  $('unsureBox').style.display = unsure.length ? 'block' : 'none';
  $('unsureCount').textContent = unsure.length + ' card' + (unsure.length === 1 ? '' : 's');
  $('unsureList').innerHTML = unsure.map(u => `<div class="item" data-at="${u.at}"><img src="${esc(u.photo)}" alt=""><div><b>Not sure yet</b><span class="small">Best guess: ${esc(u.cands[0]?.name || '?')}</span></div><span></span><button class="del" data-at="${u.at}" aria-label="Remove">×</button></div>`).join('');
}
$('unsureList').addEventListener('click', e => {
  const d = e.target.closest('.del'); if (d) { dropUnsure(+d.dataset.at); return; }
  const it = e.target.closest('.item'); if (!it) return;
  const u = unsure.find(x => x.at === +it.dataset.at); if (!u) return;
  renderChoices(u.cands, u.photo, u.cent, null, '', true, u.at);
});
function parkPending() {
  const p = pending; pending = null;
  unsure.unshift({ at: Date.now(), photo: p.photo, cent: p.cent, cands: p.cands, big: p.big }); saveUnsure(); renderUnsure();
  session.streak = 0; renderSession();
  $('result').innerHTML = '<p class="small">That card went to Needs checking, below.</p>';
}
function resolvePending() { pending = null; }
function dropUnsure(at) { unsure = unsure.filter(u => u.at !== at); saveUnsure(); renderUnsure(); }
function undoSave() {
  if (!lastSaved) return;
  const i = scans.indexOf(lastSaved); if (i >= 0) { scans.splice(i, 1); ls.set('scans-v1', scans); session.count--; session.value -= lastSaved.value || 0; session.streak = Math.max(0, session.streak - 1); renderSession(); renderList(); }
  current = lastSaved; lastSaved = null;
  const b = $('saveBtn'); if (b) { b.textContent = 'Add to binder'; }
}

async function fakeCheck(big, officialUrl, name) {
  const out = $('fakeOut'), btn = $('fakeBtn');
  if (!big || !officialUrl) { out.innerHTML = '<p class="small sec">No official picture to compare with.</p>'; return; }
  btn.disabled = true; btn.textContent = 'Checking…';
  const prompt = `The first image is a photo of a Pokémon card someone owns. The second is the official image of ${name}. Compare them for signs that the photographed card is counterfeit: colours or saturation that are off, wrong or blurry fonts, spelling mistakes, wrong energy symbols or set symbol, wrong border widths, missing or wrong holo pattern, fuzzy or pixelated printing, wrong card layout. Allow for photo lighting, glare and slight blur, and for genuine reprints or reverse holo versions. Reply with ONLY a JSON object: {"verdict": "no obvious signs" | "some concerns" | "likely fake" | "can't tell", "reasons": ["short reason", ...]}`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': aiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: AI_MODEL, max_tokens: 1024, system: 'You check trading cards for signs of counterfeiting. Reply with only a JSON object, no other text.', messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: big } },
        { type: 'image', source: { type: 'url', url: officialUrl } },
        { type: 'text', text: prompt }] }] })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message || ('error ' + r.status));
    const u = j.usage || {}; ai.scans++; ai.usd += (u.input_tokens || 0) * PRICE_IN + (u.output_tokens || 0) * PRICE_OUT; ls.set('ai', ai); showAi();
    const text = (j.content || []).filter(b => b.type === 'text').map(b => b.text || '').join('');
    const t = text.replace(/```(?:json)?/gi, ''), a1 = t.indexOf('{'), b1 = t.lastIndexOf('}');
    const v = JSON.parse(t.slice(a1, b1 + 1));
    out.innerHTML = `<div class="sec"><h3>Fake check</h3><p><b>${esc(v.verdict || "can't tell")}</b></p>${(v.reasons || []).length ? `<ul class="small">${v.reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<p class="small">This only compares the photo with the official image, so it can miss good fakes and can be fooled by glare. For a card worth real money, also check the back's blue against a card you know is real, shine a phone torch through it (real cards have a dark core layer), and feel the finish, or get it graded.</p></div>`;
  } catch (err) { out.innerHTML = `<p class="small sec">Fake check failed: ${esc(err.message)}</p>`; }
  btn.disabled = false; btn.textContent = 'Check for signs of a fake';
}
$('autoAdd').checked = autoAdd;
$('autoAdd').onchange = e => { autoAdd = e.target.checked; ls.set('autoAdd2', autoAdd); };
let scans = ls.get('scans-v1', []);

// ---------- look shared by every screen ----------
const TYPE_COL = { Fire: '#F2643A', Water: '#3A9BF2', Grass: '#4CC26B', Lightning: '#FFD23F', Psychic: '#B76CF2', Fighting: '#D9894A', Darkness: '#7C8096', Metal: '#A9B3C6', Dragon: '#C9A23A', Fairy: '#F28CC8', Colorless: '#C9CCD6' };
const typeCol = t => TYPE_COL[(t || [])[0]] || '#8A8FA8';
const typePills = t => (t || []).map(x => `<span class="chip" style="background:${TYPE_COL[x] || '#8A8FA8'}2E;color:${TYPE_COL[x] || '#C9CCD6'}">${esc(x)}</span>`).join('');
const isHolo = s => /holo|1st/i.test(s.variant || '') || /holo|illustration|secret|ultra|shiny|rainbow|hyper|gold|vmax|vstar/i.test(s.rarity || '');
const foilLook = s => /holo|1st/i.test(s.variant || '') || /holo|illustration|secret|ultra|shiny|rainbow|hyper|gold/i.test(s.rarity || '');
const setIdOf = s => s.setId || s.id.slice(0, s.id.lastIndexOf('-'));
const localOf = s => s.localId || s.id.slice(s.id.lastIndexOf('-') + 1);
const worthGrading = s => (s.value || 0) >= 20 && s.centering != null && s.centering <= 60;
const gradePill = s => worthGrading(s) ? '<span class="chip" style="background:rgba(255,210,63,.16);color:var(--yel)">★ Worth grading?</span>' : '';
const chg = s => (s.value != null && s.v0 != null) ? s.value - s.v0 : 0;
const short = v => (typeof v === 'number' && v >= 100) ? '£' + Math.round(v).toLocaleString('en-GB') : gbp(v);
const hiOf = s => s.hi || String(s.img || '').replace(/\/low\.webp$/, '/high.webp').replace(/(pokemontcg\.io\/.+)\.png$/, '$1_hires.png');

// ---------- feedback when a card is added ----------
let prefs = Object.assign({ sound: true, buzz: true, flash: 10 }, ls.get('prefs', {}));
const session = { count: 0, value: 0, streak: 0 };
let actx = null;
function renderSession() {
  $('sessCount').textContent = session.count + (session.count === 1 ? ' card' : ' cards');
  $('sessValue').textContent = gbp(Math.max(0, session.value));
  $('sessStreak').textContent = session.streak;
}
function chime(big) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const t = actx.currentTime, notes = big ? [[784, 0], [988, .08], [1319, .16], [1568, .26]] : [[880, 0], [1320, .09]];
    notes.forEach(([f, d]) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.22, t + d + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.28);
      o.connect(g).connect(actx.destination); o.start(t + d); o.stop(t + d + 0.32);
    });
  } catch (e) { }
}
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.remove('on'), 2800); }
function flash(s) {
  const f = $('flash'); $('flashName').textContent = s.name; $('flashValue').textContent = gbp(s.value);
  f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
  clearTimeout(flash.h); flash.h = setTimeout(() => f.classList.remove('on'), 1900);
}
function onAdded(s, dupBefore) {
  session.count++; session.value += s.value || 0; session.streak++; renderSession();
  const big = prefs.flash > 0 && (s.value || 0) >= prefs.flash;
  if (prefs.sound) chime(big);
  if (prefs.buzz) navigator.vibrate?.(big ? [80, 60, 80, 60, 160] : [40, 40, 80]);
  if (big) flash(s);
  if (dupBefore) toast(`Duplicate: you now have ${dupBefore + 1} of ${s.name}`);
}

function save() {
  if (!current) return;
  const dupBefore = scans.filter(s => s.id === current.id).length;
  lastSaved = { ...current, v0: current.value, at: Date.now() }; savedFrom = current;
  scans.unshift(lastSaved); ls.set('scans-v1', scans);
  onAdded(lastSaved, dupBefore);
  renderList();
  const b = $('saveBtn'); if (b) { b.textContent = 'Added ✓ (tap to undo)'; }
  current = null;
}

// ---------- tabs ----------
let tab = 'scan';
function showTab(t) {
  tab = t;
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('on', s.id === 'tab-' + t));
  document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  window.scrollTo(0, 0);
  if (t === 'binder') renderBinder();
  if (t === 'stats') renderStats();
  if (t !== 'scan') fillDetails();
}
document.querySelectorAll('nav.tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));

// called whenever the cards change
function renderList() { renderRecent(); if (tab === 'binder') renderBinder(); if (tab === 'stats') renderStats(); }

function renderRecent() {
  const r = scans.slice(0, 8);
  $('recentBox').style.display = r.length ? '' : 'none';
  $('recent').innerHTML = r.map((s, i) => `<button class="mini" data-i="${i}"><img src="${esc(s.img)}" alt=""><span><b>${esc(s.name)}</b><span class="small" style="color:var(--yel)">${gbp(s.value)}</span></span></button>`).join('');
  $('recentNote').textContent = `${scans.length.toLocaleString('en-GB')} in the binder`;
}
$('recent').onclick = e => { const b = e.target.closest('.mini'); if (b) openSheet(+b.dataset.i); };

// ---------- binder ----------
const B = { filter: 'all', sort: 'new', view: 'pockets', page: 0, listMax: 150 };
function filtered() {
  const counts = new Map(); scans.forEach(s => counts.set(s.id, (counts.get(s.id) || 0) + 1));
  let L = scans.map((s, i) => ({ s, i, n: counts.get(s.id) }));
  const f = B.filter;
  if (f === 'holo') L = L.filter(x => isHolo(x.s));
  else if (f === 'dups') L = L.filter(x => x.n > 1);
  else if (f === 'grade') L = L.filter(x => worthGrading(x.s));
  else if (f.startsWith('type:')) L = L.filter(x => (x.s.types || []).includes(f.slice(5)));
  const num = s => parseInt(String(localOf(s)).replace(/\D/g, ''), 10) || 0;
  const by = {
    new: (a, b) => (b.s.at || 0) - (a.s.at || 0),
    value: (a, b) => (b.s.value || 0) - (a.s.value || 0),
    name: (a, b) => a.s.name.localeCompare(b.s.name),
    set: (a, b) => (a.s.set || '').localeCompare(b.s.set || '') || num(a.s) - num(b.s),
    change: (a, b) => chg(b.s) - chg(a.s)
  }[B.sort];
  return L.sort(by);
}
function renderBinder() {
  const tot = scans.reduce((a, s) => a + (s.value || 0), 0), base = scans.reduce((a, s) => a + (s.v0 ?? s.value ?? 0), 0), d = tot - base;
  $('bValue').textContent = gbp(tot);
  $('bChange').innerHTML = Math.abs(d) >= 0.01 ? `<span class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${gbp(Math.abs(d))} since scanned</span>` : '';
  $('bCounts').textContent = `${scans.length.toLocaleString('en-GB')} cards · ${scans.filter(isHolo).length.toLocaleString('en-GB')} holos · ${(k => k + (k === 1 ? ' set' : ' sets'))(new Set(scans.map(setIdOf)).size)}`;
  const typesPresent = [...new Set(scans.flatMap(s => s.types || []))].sort();
  const chips = [['all', 'All'], ['holo', 'Holo'], ['dups', 'Duplicates'], ['grade', 'Worth grading']].concat(typesPresent.map(t => ['type:' + t, t]));
  if (!chips.some(c => c[0] === B.filter)) B.filter = 'all';
  $('bChips').innerHTML = chips.map(([k, l]) => `<button data-f="${esc(k)}" class="${B.filter === k ? 'on' : ''}">${esc(l)}</button>`).join('');
  $('bSort').value = B.sort;
  $('bView').textContent = B.view === 'pockets' ? 'List view' : 'Binder view';
  const L = filtered();
  $('bPocketsBox').style.display = B.view === 'pockets' ? '' : 'none';
  $('coll').style.display = B.view === 'list' ? '' : 'none';
  if (B.view === 'pockets') {
    const pages = Math.max(1, Math.ceil(L.length / 9)); B.page = Math.min(Math.max(0, B.page), pages - 1);
    const pg = L.slice(B.page * 9, B.page * 9 + 9);
    $('bPockets').innerHTML = pg.map(({ s, i, n }) => `<button class="pocket${foilLook(s) ? ' foil' : ''}" data-i="${i}" style="border:2px solid ${typeCol(s.types)}" aria-label="${esc(s.name)}, ${esc(gbp(s.value))}"><img src="${esc(s.img)}" alt="" loading="lazy">${n > 1 ? `<span class="dup">×${n}</span>` : ''}${worthGrading(s) ? '<span class="gr">★</span>' : ''}${s.id.startsWith('ja:') ? '<span class="dup" style="top:auto;bottom:4px;background:#F28CC8">JP</span>' : ''}<span class="tag">${esc(short(s.value))}</span></button>`).join('')
      + '<div class="pocket empty"></div>'.repeat(9 - pg.length);
    $('bPage').textContent = L.length ? `Page ${B.page + 1} of ${pages}` : (scans.length ? 'No cards match' : 'Scan some cards to fill the binder');
    $('bPrev').disabled = B.page === 0; $('bNext').disabled = B.page >= pages - 1;
  } else {
    const show = L.slice(0, B.listMax);
    $('list').innerHTML = show.length ? show.map(({ s, i }) => `<div class="item"><img src="${esc(s.img)}" alt="" data-open="${i}"><div><b>${esc(s.name)}</b><span class="small">${esc(s.set)} · ${esc(s.number)}</span>${typePicker(s, i)}</div><b>${gbp(s.value)}</b><button class="del" data-i="${i}" aria-label="Remove">×</button></div>`).join('')
      + (L.length > show.length ? `<div class="ctrls"><button id="moreBtn">Show more (${L.length - show.length} left)</button></div>` : '')
      : '<p class="small">Cards you add appear here with a running total.</p>';
    const t = L.reduce((a, x) => a + (x.s.value || 0), 0);
    $('total').innerHTML = L.length ? `<b style="display:block;font:800 22px Rubik,sans-serif;color:var(--yel);text-align:right">${gbp(t)}</b><span class="small">${L.length} card${L.length > 1 ? 's' : ''}</span>` : '';
    if ($('moreBtn')) $('moreBtn').onclick = () => { B.listMax += 300; renderBinder(); };
  }
  renderSets(); renderTraded();
}
$('bChips').onclick = e => { const b = e.target.closest('button'); if (!b) return; B.filter = b.dataset.f; B.page = 0; renderBinder(); };
$('bSort').onchange = e => { B.sort = e.target.value; B.page = 0; renderBinder(); };
$('bView').onclick = () => { B.view = B.view === 'pockets' ? 'list' : 'pockets'; renderBinder(); };
$('bPrev').onclick = () => { B.page--; renderBinder(); };
$('bNext').onclick = () => { B.page++; renderBinder(); };
$('bPockets').onclick = e => { const b = e.target.closest('.pocket[data-i]'); if (b) openSheet(+b.dataset.i); };
$('list').addEventListener('click', e => {
  const o = e.target.closest('[data-open]'); if (o) { openSheet(+o.dataset.open); return; }
  const b = e.target.closest('.del'); if (!b) return; moveOut(scans[+b.dataset.i], 'removed');
});

// type dropdown: changing it updates the card's value and the total
function typePicker(s, i) {
  if (!s.opts) return `<select class="tsel" data-i="${i}" data-load="1" aria-label="Version"><option>${esc(s.variant || 'Type')}</option><option value="load">Change type…</option></select>`;
  const cur = /\(guessed\)/.test(s.variant || '') ? null : s.variant;
  const opts = s.opts.map((o, k) => `<option value="${k}"${o.label === cur ? ' selected' : ''}>${esc(o.label)}${o.gbp != null ? ' · ' + esc(gbp(o.gbp)) : ''}</option>`).join('');
  return `<select class="tsel" data-i="${i}" aria-label="Version">${/\(guessed\)/.test(s.variant || '') ? `<option value="" selected>${esc(s.variant)}</option>` : ''}${opts}</select>`;
}
async function typeChange(e) {
  const sel = e.target.closest('.tsel'); if (!sel) return;
  const i = +sel.dataset.i, s = scans[i]; if (!s) return;
  if (sel.dataset.load) { // older entries: fetch the card's versions once
    sel.disabled = true;
    try { const c = await getJSON(cardUrl(s.id)); s.opts = variantOptions(c).map(o => ({ label: o.label.replace(/ \(.*/, ''), gbp: o.gbp })); ls.set('scans-v1', scans); }
    catch (err) { toast('Could not load the types for that card. Check your internet connection.'); }
  } else if (sel.value !== '') {
    const o = s.opts[+sel.value]; s.variant = o.label; s.value = o.gbp; s.v0 = o.gbp;
    ls.set('scans-v1', scans);
  }
  renderList();
  if ($('sheet').classList.contains('on') && sheetIdx === i) openSheet(i);
}
$('list').addEventListener('change', typeChange);
$('sheetBody').addEventListener('change', typeChange);

// ---------- card sheet ----------
let traded = ls.get('traded-v1', []); function saveTraded() { ls.set('traded-v1', traded); } function undoToast(text, fn, ms) { const el = $('toast'); el.innerHTML = esc(text) + ' <button id="toastUndo" style="min-height:36px;margin-left:10px;padding:4px 14px">Undo</button>'; el.classList.add('on'); $('toastUndo').onclick = () => { el.classList.remove('on'); fn(); }; clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.remove('on'), ms || 7000); } function moveOut(s, kind) { const k = scans.indexOf(s); if (k < 0) return; scans.splice(k, 1); ls.set('scans-v1', scans); if (kind === 'traded') { s.tradedAt = Date.now(); traded.unshift(s); saveTraded(); } closeSheet(); renderList(); undoToast(kind === 'traded' ? s.name + ' marked as traded' : s.name + ' removed', () => { if (kind === 'traded') { traded = traded.filter(t => t !== s); delete s.tradedAt; saveTraded(); } scans.splice(Math.min(k, scans.length), 0, s); ls.set('scans-v1', scans); renderList(); }); } function backIn(i) { const s = traded[i]; if (!s) return; traded.splice(i, 1); delete s.tradedAt; saveTraded(); scans.unshift(s); ls.set('scans-v1', scans); renderList(); toast(s.name + ' is back in the collection'); } function openClear() { if (!scans.length) return; const tot = scans.reduce((a, x) => a + (x.value || 0), 0); showSheet(`<h2 style="font-size:22px">Delete every card?</h2><p style="margin:8px 0">This removes all <b>${scans.length.toLocaleString('en-GB')} cards</b> (${esc(gbp(tot))}) from the binder on this phone.</p><p class="small">To sell or swap a single card, open it and tap Traded instead. Save a backup first if you might want them later.</p><div class="ctrls"><button id="clrBackup">Save backup first</button></div><label class="small" for="clrType">Type DELETE to confirm</label><input id="clrType" type="search" autocomplete="off" style="width:100%;margin:6px 0 12px"><div class="row" style="padding:0"><button data-close="1">Keep my cards</button><button id="clrGo" disabled style="background:#7a1f2b;border-color:#7a1f2b;color:#fff">Delete all cards</button></div>`); $('clrBackup').onclick = () => $('backupBtn').click(); $('clrType').oninput = e => { $('clrGo').disabled = e.target.value.trim().toUpperCase() !== 'DELETE'; }; $('clrGo').onclick = () => { if ($('clrGo').disabled) return; ls.set('cleared-v1', { at: Date.now(), scans }); const n = scans.length; scans = []; ls.set('scans-v1', scans); closeSheet(); renderList(); undoToast('Deleted ' + n.toLocaleString('en-GB') + ' cards', undoClear, 15000); }; } function undoClear() { const c = ls.get('cleared-v1', null); if (!c || !Array.isArray(c.scans)) return; const have = new Set(scans.map(x => x.at + '|' + x.id)); scans = scans.concat(c.scans.filter(x => !have.has(x.at + '|' + x.id))).sort((a, b) => (b.at || 0) - (a.at || 0)); ls.set('scans-v1', scans); try { localStorage.removeItem('cleared-v1'); } catch (e) { } renderList(); toast('Your cards are back'); } function renderTraded() { if (!$('tradedBox')) { $('setList').insertAdjacentHTML('afterend', '<div id="tradedBox"></div>'); $('tab-binder').querySelector('.bhead').insertAdjacentHTML('beforebegin', '<div id="clearedBox"></div>'); $('tradedBox').onclick = e => { const b = e.target.closest('[data-back]'); if (b) backIn(+b.dataset.back); }; $('clearedBox').onclick = e => { if (e.target.closest('#undoClearBtn')) undoClear(); if (e.target.closest('#forgetClearBtn')) { try { localStorage.removeItem('cleared-v1'); } catch (x) { } renderTraded(); } }; } const c = ls.get('cleared-v1', null); $('clearedBox').innerHTML = c && c.scans?.length && Date.now() - c.at < 7 * 864e5 ? `<div class="box" style="border-color:#7a1f2b"><b>${c.scans.length.toLocaleString('en-GB')} cards were deleted on ${new Date(c.at).toLocaleDateString('en-GB')}.</b><p class="small" style="margin:4px 0 0">You can bring them back for 7 days.</p><div class="ctrls" style="margin-bottom:0"><button id="undoClearBtn" class="primary">Bring them back</button><button id="forgetClearBtn">Forget them</button></div></div>` : ''; const tv = traded.reduce((a, x) => a + (x.value || 0), 0); $('tradedBox').innerHTML = traded.length ? `<div class="chd"><h2>Traded</h2><span class="small">${traded.length} card${traded.length > 1 ? 's' : ''} · ${esc(gbp(tv))}</span></div><p class="small">Cards no longer in the collection. They don't count towards the value.</p>${traded.slice(0, 100).map((x, i) => `<div class="item" style="grid-template-columns:44px minmax(0,1fr) auto"><img src="${esc(x.img)}" alt=""><div><b>${esc(x.name)}</b><span class="small">${esc(x.set)} · traded ${new Date(x.tradedAt || Date.now()).toLocaleDateString('en-GB')}</span></div><button data-back="${i}" style="min-height:40px;padding:6px 10px;font-size:13px">Back in</button></div>`).join('')}` : ''; } let sheetIdx = -1;
function showSheet(html) { $('sheetBody').innerHTML = html; $('sheet').classList.add('on'); }
function closeSheet() { $('sheet').classList.remove('on'); sheetIdx = -1; }
$('sheet').addEventListener('click', e => { if (e.target.id === 'sheet' || e.target.closest('[data-close]')) closeSheet(); });
function openSheet(i) {
  const s = scans[i]; if (!s) return; sheetIdx = i;
  const n = scans.filter(x => x.id === s.id).length, d = chg(s);
  showSheet(`<div class="hero" style="padding-top:4px"><div class="cardpic${foilLook(s) ? ' foil' : ''}" style="width:min(50vw,200px)"><img src="${esc(hiOf(s))}" alt="${esc(s.name)}"></div>
    <h2>${esc(s.name)}</h2><div class="meta">${esc(s.set)} · ${esc(s.number)}${s.rarity ? ' · ' + esc(s.rarity) : ''}</div>
    <div class="pills">${typePills(s.types)}${jpPill(s.id)}${n > 1 ? `<span class="chip" style="background:rgba(79,195,247,.16);color:#8FD8FA">You have ${n}</span>` : ''}${gradePill(s)}</div></div>
    <div class="price" style="margin:0"><div><span class="small">Value</span><div class="big">${gbp(s.value)}</div><div class="small">${esc(s.variant || '')}${s.centering != null ? ' · centering ' + s.centering + '/' + (100 - s.centering) : ''}</div></div>
      <div class="small ${d > 0 ? 'up' : d < 0 ? 'down' : ''}" style="text-align:right">${Math.abs(d) >= 0.01 ? (d > 0 ? '▲ ' : '▼ ') + gbp(Math.abs(d)) + '<br>since scanned' : 'Scanned<br>' + (s.at ? new Date(s.at).toLocaleDateString('en-GB') : '')}</div></div>
    <div class="sec" style="border:0;padding:12px 0 0;margin:0"><h3>Version</h3>${typePicker(s, i)}</div>
    <div class="row" style="padding:12px 0 0"><button id="shShare">Share picture</button><button id="shTrade">Traded</button><button id="shDel">Remove</button><button class="primary" data-close="1">Close</button></div>`);
  $('shShare').onclick = () => shareCard(s);
  $('shTrade').onclick = () => moveOut(s, 'traded'); $('shDel').onclick = () => { if ($('shDel').dataset.sure) moveOut(s, 'removed'); else { $('shDel').dataset.sure = 1; $('shDel').textContent = 'Tap again to remove'; } };
}

// ---------- card details for older entries (type, rarity, set) ----------
let filling = false;
async function fillDetails() {
  if (filling) return;
  const need = [...new Set(scans.filter(s => !s.types).map(s => s.id))]; if (!need.length) return;
  filling = true; let done = 0; const all = need.length;
  const apply = (id, c) => scans.forEach(s => { if (s.id !== id) return; s.types = c ? (c.types || []) : []; s.rarity = s.rarity || c?.rarity || ''; s.setId = s.setId || c?.set?.id; s.localId = s.localId || c?.localId; s.setTotal = s.setTotal || c?.set?.cardCount?.official; });
  const worker = async () => {
    while (need.length) {
      const id = need.shift(); let c = null;
      try { c = await getJSON(cardUrl(id)); }
      catch (e) { if (!navigator.onLine) { need.length = 0; break; } }
      apply(id, c); done++;
      if (done % 25 === 0) { ls.set('scans-v1', scans); $('detailNote').textContent = `Getting card details… ${done} of ${all}`; }
    }
  };
  $('detailNote').textContent = `Getting card details… 0 of ${all}`;
  await Promise.all([0, 1, 2, 3].map(worker));
  ls.set('scans-v1', scans); $('detailNote').textContent = ''; filling = false; renderList();
}

// ---------- prices ----------
async function updatePrices() {
  const btn = $('priceBtn'); if (btn.disabled || !scans.length) return; btn.disabled = true;
  const ids = [...new Set(scans.map(s => s.id))], all = ids.length; let done = 0, changed = 0;
  const work = async () => {
    while (ids.length) {
      const id = ids.shift();
      try {
        const c = await getJSON(cardUrl(id));
        const opts = variantOptions(c).map(o => ({ label: o.label.replace(/ \(.*/, ''), gbp: o.gbp }));
        scans.forEach(s => {
          if (s.id !== id) return;
          if (s.v0 == null) s.v0 = s.value;
          s.opts = opts;
          const o = opts.find(o => o.label === (s.variant || '').replace(/ \(guessed\)/, '')) || opts[0];
          if (o && o.gbp != null) { if (Math.abs((s.value || 0) - o.gbp) >= 0.01) changed++; s.value = o.gbp; }
          if (!s.types) { s.types = c.types || []; s.rarity = c.rarity || ''; s.setId = c.set?.id; s.localId = c.localId; s.setTotal = c.set?.cardCount?.official; }
        });
      } catch (e) { }
      done++; btn.textContent = `Updating… ${done} of ${all}`;
    }
  };
  await Promise.all([0, 1, 2, 3].map(work));
  ls.set('scans-v1', scans); btn.disabled = false; btn.textContent = 'Update prices';
  toast(changed ? `Prices updated: ${changed} card${changed > 1 ? 's' : ''} changed` : 'Prices checked: no changes');
  renderList();
}
$('priceBtn').onclick = updatePrices;

// ---------- sets, missing cards and wishlist ----------
const setCache = new Map(), wishPrice = new Map();
function renderSets() {
  const by = new Map();
  scans.forEach(s => {
    const id = setIdOf(s);
    if (!by.has(id)) by.set(id, { id, name: s.set || sets.get(id)?.name || id, own: new Set(), total: s.setTotal || sets.get(id)?.official || 0 });
    by.get(id).own.add(String(localOf(s)));
  });
  const L = [...by.values()].sort((a, b) => (b.own.size / (b.total || 999)) - (a.own.size / (a.total || 999)));
  $('setList').innerHTML = L.map(x => {
    const p = x.total ? Math.min(100, Math.round(x.own.size / x.total * 100)) : 0;
    return `<button class="setrow" data-set="${esc(x.id)}"><div class="top"><b>${esc(x.name)}</b><span class="small">${x.own.size}${x.total ? ' / ' + x.total : ''}</span></div><div class="prog"><i style="width:${p}%"></i></div></button>`;
  }).join('') || '<p class="small">Sets appear here as you scan.</p>';
}
$('setList').onclick = e => { const b = e.target.closest('.setrow'); if (b) openSet(b.dataset.set); };
async function openSet(id) {
  showSheet('<p class="small">Loading the set…</p>');
  let st = setCache.get(id);
  if (!st) {
    try { st = await getJSON(setUrl(id)); if (id.startsWith('ja:')) st = { ...st, cards: (st.cards || []).map(c => ({ ...c, id: 'ja:' + c.id })) }; setCache.set(id, st); }
    catch (e) { showSheet('<p>Could not load that set. Check your internet connection.</p><div class="row" style="padding:0"><button class="primary" data-close="1">Close</button></div>'); return; }
  }
  renderSetSheet(id, st);
}
function renderSetSheet(id, st) {
  const own = new Map(); scans.forEach((s, i) => { if (setIdOf(s) === id) { const k = String(localOf(s)); if (!own.has(k)) own.set(k, i); } });
  const cards = st.cards || [], official = st.cardCount?.official || cards.length;
  const missing = cards.filter(c => !own.has(String(c.localId)));
  const ownCount = cards.length - missing.length, p = Math.min(100, Math.round(ownCount / Math.max(1, official) * 100));
  const priced = missing.filter(c => wishPrice.has(c.id)), wishTotal = priced.reduce((a, c) => a + (wishPrice.get(c.id) || 0), 0);
  const wish = priced.slice().sort((a, b) => (wishPrice.get(b.id) || 0) - (wishPrice.get(a.id) || 0));
  showSheet(`<h2 style="font-size:22px">${esc(st.name)}</h2><p class="small" style="margin:4px 0 10px">You have ${ownCount} of ${cards.length} cards${cards.length !== official ? ` (${official} in the main set, plus secret rares)` : ''}. Dashed pockets are missing.</p>
    <div class="prog" style="margin-bottom:12px"><i style="width:${p}%"></i></div>
    ${missing.length ? `<div class="ctrls" style="margin-top:0"><button id="wishBtn">${priced.length ? `Missing cards cost about ${gbp(wishTotal)}` : `Price the ${missing.length} missing cards`}</button></div>` : '<p><b>Set complete!</b></p>'}
    ${wish.length ? `<div class="box" style="margin-top:0"><h3>Wishlist, priciest first</h3>${wish.slice(0, 30).map(c => `<div class="toprow"><span style="flex:1">${esc(c.name)} <span class="small">${esc(c.localId)}</span></span><b style="color:var(--yel)">${gbp(wishPrice.get(c.id))}</b></div>`).join('')}${wish.length > 30 ? `<p class="small">…and ${wish.length - 30} more.</p>` : ''}</div>` : ''}
    <div class="pockets">${cards.map(c => {
      const k = String(c.localId);
      if (own.has(k)) { const s = scans[own.get(k)]; return `<button class="pocket${foilLook(s) ? ' foil' : ''}" data-i="${own.get(k)}" style="border:2px solid ${typeCol(s.types)}" aria-label="${esc(c.name)}"><img src="${esc(s.img)}" alt="" loading="lazy"><span class="tag">${esc(k)}</span></button>`; }
      return `<div class="pocket miss"><b>${esc(c.name)}</b><span>${esc(k)}</span>${wishPrice.has(c.id) ? `<span class="tag">${esc(short(wishPrice.get(c.id)))}</span>` : ''}</div>`;
    }).join('')}</div>
    <div class="row" style="padding:12px 0 0"><button class="primary" data-close="1">Close</button></div>`);
  $('sheetBody').querySelectorAll('.pocket[data-i]').forEach(b => b.onclick = () => openSheet(+b.dataset.i));
  if ($('wishBtn') && !priced.length) $('wishBtn').onclick = () => priceMissing(id, st, missing);
}
async function priceMissing(id, st, missing) {
  const btn = $('wishBtn'); btn.disabled = true;
  const todo = missing.filter(c => !wishPrice.has(c.id)); let done = 0;
  const work = async () => {
    while (todo.length) {
      const m = todo.shift();
      try { const c = await getJSON(cardUrl(m.id)); const ps = variantOptions(c).map(o => o.gbp).filter(v => typeof v === 'number'); wishPrice.set(m.id, ps.length ? Math.min(...ps) : null); }
      catch (e) { }
      done++; if ($('wishBtn')) $('wishBtn').textContent = `Pricing… ${done} of ${missing.length}`;
    }
  };
  await Promise.all([0, 1, 2, 3].map(work));
  if ($('sheet').classList.contains('on')) renderSetSheet(id, st);
}

// ---------- stats ----------
function renderStats() {
  const tot = scans.reduce((a, s) => a + (s.value || 0), 0), holos = scans.filter(isHolo).length;
  const first = scans.reduce((m, s) => Math.min(m, s.at || Infinity), Infinity);
  $('sSince').textContent = scans.length ? `Collecting since ${new Date(first).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })} · ${scans.length.toLocaleString('en-GB')} cards · ${gbp(tot)}` : 'Scan some cards to earn badges';
  const bySet = new Map(); scans.forEach(s => { const id = setIdOf(s); if (!bySet.has(id)) bySet.set(id, { own: new Set(), total: s.setTotal || sets.get(id)?.official || 0 }); bySet.get(id).own.add(String(localOf(s))); });
  const fullSet = [...bySet.values()].some(x => x.total && x.own.size >= x.total);
  const dups = scans.length - new Set(scans.map(s => s.id)).size;
  const badges = [
    ['100', 'First 100 cards', '#4FC3F7', scans.length >= 100], ['1K', '1,000 cards', '#FFD23F', scans.length >= 1000],
    ['2K', '2,000 cards', '#F2643A', scans.length >= 2000], ['50', '50 holos', 'linear-gradient(135deg,#8FD8FA,#E6C2FF,#FFD23F)', holos >= 50],
    ['SET', 'Complete a set', '#4CC26B', fullSet], ['£100', '£100 binder', '#B76CF2', tot >= 100],
    ['£1K', '£1,000 binder', '#F28CC8', tot >= 1000], ['×50', '50 doubles to swap', '#D9894A', dups >= 50]
  ];
  $('sBadges').innerHTML = badges.map(([m, l, bg, got]) => `<div class="badge${got ? '' : ' no'}"><i style="background:${bg}">${esc(m)}</i>${esc(l)}</div>`).join('');
  const best = new Map(); scans.forEach((s, i) => { const b = best.get(s.id); if (!b || (s.value || 0) > (scans[b].value || 0)) best.set(s.id, i); });
  const top = [...best.values()].sort((a, b) => (scans[b].value || 0) - (scans[a].value || 0)).slice(0, 5);
  $('sTop').innerHTML = top.length ? top.map((i, n) => { const s = scans[i]; return `<button class="toprow" data-i="${i}" style="width:100%;background:none;border:0;padding:6px 0;min-height:48px;text-align:left"><span style="width:18px;color:var(--soft);font:700 14px Rubik,sans-serif">${n + 1}</span><img src="${esc(s.img)}" alt=""><span style="flex:1;min-width:0"><b style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(s.name)}</b><span class="small">${esc(s.set)}</span></span><b style="color:var(--yel);font-family:Rubik,sans-serif">${gbp(s.value)}</b></button>`; }).join('') : '<p class="small">Nothing yet.</p>';
  const byType = new Map(); let unknown = 0;
  scans.forEach(s => { if (!s.types) { unknown += s.value || 0; return; } const t = s.types[0] || 'Trainer & energy'; byType.set(t, (byType.get(t) || 0) + (s.value || 0)); });
  const rows = [...byType.entries()].sort((a, b) => b[1] - a[1]); const max = Math.max(1, ...rows.map(r => r[1]));
  $('sTypes').innerHTML = rows.length ? rows.map(([t, v]) => `<div class="typebar"><span>${esc(t)}</span><div class="t"><i style="width:${(v / max * 100).toFixed(1)}%;background:${TYPE_COL[t] || '#8A8FA8'}"></i></div><span class="small" style="text-align:right">${esc(short(v))}</span></div>`).join('') + (unknown ? `<p class="small">${gbp(unknown)} not sorted yet: card details are still loading.</p>` : '') : '<p class="small">Nothing yet.</p>';
}
$('sTop').onclick = e => { const b = e.target.closest('[data-i]'); if (b) openSheet(+b.dataset.i); };

// ---------- share pictures ----------
function loadImg(src) { return new Promise(res => { if (!src) return res(null); const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.onerror = () => res(null); im.src = src; }); }
function canvasBlob(c) { return new Promise(res => { try { c.toBlob(b => res(b), 'image/png'); } catch (e) { res(null); } }); }
async function sharePicture(draw, name) {
  try { await document.fonts?.load('800 64px Rubik'); } catch (e) { }
  let c = await draw(true), blob = await canvasBlob(c);
  if (!blob) { c = await draw(false); blob = await canvasBlob(c); } // the picture's site doesn't allow it in a drawing
  if (!blob) { toast("Couldn't make the picture"); return; }
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
}
function canvasBase(col) {
  const c = document.createElement('canvas'); c.width = 1080; c.height = 1350; const x = c.getContext('2d');
  x.fillStyle = '#12131C'; x.fillRect(0, 0, 1080, 1350);
  const g = x.createRadialGradient(540, 380, 40, 540, 380, 820); g.addColorStop(0, col + '88'); g.addColorStop(1, 'rgba(18,19,28,0)');
  x.fillStyle = g; x.fillRect(0, 0, 1080, 1350);
  return [c, x];
}
function fitText(x, t, max, size, weight) { let s = size; do { x.font = `${weight} ${s}px Rubik, Inter, sans-serif`; s -= 4; } while (x.measureText(t).width > max && s > 20); return t; }
function shareCard(s) {
  return sharePicture(async withImg => {
    const [c, x] = canvasBase(typeCol(s.types));
    const im = withImg ? await loadImg(hiOf(s)) : null;
    const w = 560, h = w * 88 / 63, cx = 540 - w / 2, cy = 110;
    x.save(); x.shadowColor = 'rgba(0,0,0,.5)'; x.shadowBlur = 50; x.shadowOffsetY = 20;
    x.beginPath(); x.roundRect ? x.roundRect(cx, cy, w, h, 26) : x.rect(cx, cy, w, h); x.fillStyle = '#2C2F42'; x.fill(); x.restore();
    if (im) { x.save(); x.beginPath(); x.roundRect ? x.roundRect(cx, cy, w, h, 26) : x.rect(cx, cy, w, h); x.clip(); x.drawImage(im, cx, cy, w, h); x.restore(); }
    else { x.fillStyle = '#A3A7BD'; x.font = '600 34px Inter, sans-serif'; x.textAlign = 'center'; x.fillText(s.name, 540, cy + h / 2); }
    x.textAlign = 'center'; x.fillStyle = '#F2F3F8'; fitText(x, s.name, 960, 72, 800); x.fillText(s.name, 540, 1010);
    x.fillStyle = '#A3A7BD'; x.font = '500 34px Inter, sans-serif'; x.fillText(`${s.set || ''} · ${s.number || ''}${s.variant ? ' · ' + s.variant.replace(/ \(guessed\)/, '') : ''}`, 540, 1062);
    x.fillStyle = '#FFD23F'; x.font = '800 96px Rubik, sans-serif'; x.fillText(gbp(s.value), 540, 1185);
    x.fillStyle = '#A3A7BD'; x.font = '500 28px Inter, sans-serif'; x.fillText('From my collection · Card Scanner', 540, 1290);
    return c;
  }, (s.name || 'card').replace(/[^\w]+/g, '-') + '.png');
}
$('shareColl').onclick = () => sharePicture(async withImg => {
  const [c, x] = canvasBase('#FFD23F');
  const tot = scans.reduce((a, s) => a + (s.value || 0), 0);
  const best = new Map(); scans.forEach(s => { const b = best.get(s.id); if (!b || (s.value || 0) > (b.value || 0)) best.set(s.id, s); });
  const top = [...best.values()].sort((a, b) => (b.value || 0) - (a.value || 0)).slice(0, 3);
  x.textAlign = 'center'; x.fillStyle = '#A3A7BD'; x.font = '600 38px Inter, sans-serif'; x.fillText('My card collection', 540, 120);
  x.fillStyle = '#FFD23F'; x.font = '800 120px Rubik, sans-serif'; x.fillText(gbp(tot), 540, 250);
  x.fillStyle = '#F2F3F8'; x.font = '600 36px Inter, sans-serif'; x.fillText(`${scans.length.toLocaleString('en-GB')} cards · ${scans.filter(isHolo).length.toLocaleString('en-GB')} holos · ${(k => k + (k === 1 ? ' set' : ' sets'))(new Set(scans.map(setIdOf)).size)}`, 540, 315);
  const w = 300, h = w * 88 / 63;
  for (let k = 0; k < top.length; k++) {
    const s = top[k], cx = 540 - (top.length * w + (top.length - 1) * 30) / 2 + k * (w + 30), cy = 400;
    const im = withImg ? await loadImg(s.img.startsWith('data:') ? s.img : hiOf(s)) : null;
    x.fillStyle = '#2C2F42'; x.beginPath(); x.roundRect ? x.roundRect(cx, cy, w, h, 18) : x.rect(cx, cy, w, h); x.fill();
    if (im) { x.save(); x.beginPath(); x.roundRect ? x.roundRect(cx, cy, w, h, 18) : x.rect(cx, cy, w, h); x.clip(); x.drawImage(im, cx, cy, w, h); x.restore(); }
    x.fillStyle = '#F2F3F8'; fitText(x, s.name, w, 34, 700); x.fillText(s.name, cx + w / 2, cy + h + 56);
    x.fillStyle = '#FFD23F'; x.font = '800 40px Rubik, sans-serif'; x.fillText(gbp(s.value), cx + w / 2, cy + h + 108);
  }
  x.fillStyle = '#A3A7BD'; x.font = '500 28px Inter, sans-serif'; x.fillText('Card Scanner', 540, 1300);
  return c;
}, 'my-card-collection.png');

// ---------- backup ----------
$('backupBtn').onclick = () => {
  const data = { app: 'card-scanner', version: 1, saved: new Date().toISOString(), scans, unsure: unsure.map(u => ({ ...u, big: undefined })), traded, prefs };
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  a.download = `card-collection-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  ls.set('lastBackup', Date.now()); $('backupNote').textContent = `Saved ${scans.length.toLocaleString('en-GB')} cards. Keep the file somewhere safe, like Google Drive.`;
};
$('restoreBtn').onclick = () => $('restoreFile').click();
$('restoreFile').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.app !== 'card-scanner' || !Array.isArray(d.scans)) throw new Error('not a backup');
    const have = new Set(scans.map(s => s.at + '|' + s.id));
    const add = d.scans.filter(s => s && s.id && s.name && !have.has(s.at + '|' + s.id));
    scans = scans.concat(add).sort((a, b) => (b.at || 0) - (a.at || 0)); ls.set('scans-v1', scans);
    if (Array.isArray(d.traded)) { const ht = new Set(traded.map(x => x.at + '|' + x.id)); traded = traded.concat(d.traded.filter(x => x && x.id && !ht.has(x.at + '|' + x.id))); saveTraded(); } if (Array.isArray(d.unsure)) { const hu = new Set(unsure.map(u => u.at)); unsure = unsure.concat(d.unsure.filter(u => u && !hu.has(u.at))); saveUnsure(); renderUnsure(); }
    $('backupNote').textContent = `Restored ${add.length.toLocaleString('en-GB')} cards${d.scans.length - add.length ? ` (${d.scans.length - add.length} were already here)` : ''}.`;
    renderList();
  } catch (err) { $('backupNote').textContent = "That file isn't a card scanner backup."; }
  e.target.value = '';
};
const lb = ls.get('lastBackup', 0);
$('backupNote').textContent = lb ? `Last backup: ${new Date(lb).toLocaleDateString('en-GB')}.` : 'No backup saved yet.';

// ---------- settings ----------
function cardUrl(id) { return id.startsWith('ja:') ? 'https://api.tcgdex.net/v2/ja/cards/' + encodeURIComponent(id.slice(3)) : API + '/cards/' + encodeURIComponent(id); } function setUrl(id) { return id.startsWith('ja:') ? 'https://api.tcgdex.net/v2/ja/sets/' + encodeURIComponent(id.slice(3)) : API + '/sets/' + encodeURIComponent(id); } function jpPill(id) { return String(id).startsWith('ja:') ? '<span class="chip" style="background:rgba(242,140,200,.18);color:#F7B3DA">Japanese</span>' : ''; } async function addJapanese() { if (!prefs.ja || !lib) return; try { const [c2, h2] = await Promise.all([fetch('index/ja-cards.json'), fetch('index/ja-hashes.bin')]); if (!c2.ok || !h2.ok) { toast('The Japanese card library is not ready yet.'); return; } const jc = await c2.json(), jh = new Uint8Array(await h2.arrayBuffer()); if (jh.length !== jc.length * 64) return; const all = new Uint8Array(lib.length + jh.length); all.set(lib); all.set(jh, lib.length); lib = all; libCards = libCards.concat(jc.map(r => ['ja:' + r[0], r[1], r[2], r[3]])); libIdx = null; } catch (e) { } } $('setFlash').closest('.box').insertAdjacentHTML('beforeend', '<label class="auto"><input type="checkbox" id="setJa"> Japanese cards: also match about 4,000 newer Japanese cards, with Japanese prices</label>'); $('setJa').checked = !!prefs.ja; $('setJa').onchange = e => { prefs.ja = e.target.checked; ls.set('prefs', prefs); $('libNote').textContent = 'Loading card library…'; loadLibrary(); }; $('setSound').checked = prefs.sound; $('setBuzz').checked = prefs.buzz; $('setFlash').value = prefs.flash;
$('setSound').onchange = e => { prefs.sound = e.target.checked; ls.set('prefs', prefs); if (prefs.sound) chime(); };
$('setBuzz').onchange = e => { prefs.buzz = e.target.checked; ls.set('prefs', prefs); };
$('setFlash').onchange = e => { prefs.flash = Math.max(0, +e.target.value || 0); e.target.value = prefs.flash; ls.set('prefs', prefs); };

$('clearBtn').onclick = openClear;
$('csvBtn').onclick = () => {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = ['Name,Set,Number,Rarity,Energy type,Version,Value GBP,Value when scanned GBP,Centering worst %,Scanned'].concat(scans.map(s => [s.name, s.set, s.number, s.rarity || '', (s.types || []).join(' '), s.variant || '', s.value?.toFixed(2) ?? '', s.v0?.toFixed(2) ?? '', s.centering ?? '', s.at ? new Date(s.at).toLocaleString('en-GB') : ''].map(q).join(','))).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'pokemon-cards.csv'; a.click();
};

// ---------- buttons ----------
function showErr(t) { const e = $('err'); e.textContent = t; e.style.display = 'block'; }
function hideErr() { $('err').style.display = 'none'; }
$('startBtn').onclick = () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { } startCamera(); };
$('scanBtn').onclick = () => capture2(null);
$('calBtn').onclick = calibrate;
$('torchBtn').onclick = async () => {
  torchOn = !torchOn;
  try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch (e) { torchOn = false; }
  $('torchBtn').textContent = torchOn ? 'Light on' : 'Light off';
  setTimeout(calibrate, 600);
};

$('aiKey').addEventListener('change', e => { const v = e.target.value.trim(); if (v && !v.startsWith('••')) { aiKey = v; ls.set('ai-key', aiKey); if (!ai.on) { ai.on = true; ls.set('ai', ai); } } else if (!v) { aiKey = ''; ls.set('ai-key', ''); } showAi(); });
$('aiOn').onchange = e => { ai.on = e.target.checked; ls.set('ai', ai); };
$('aiAlways').onchange = e => { ai.always = e.target.checked; ls.set('ai', ai); };
$('aiForget').onclick = () => { aiKey = ''; ls.set('ai-key', ''); ai.on = false; ls.set('ai', ai); showAi(); };

$('q').placeholder = 'Name, number or set, e.g. Pikachu Jungle'; renderSession(); renderList(); renderUnsure(); setsReady = loadSets(); loadRates().then(showAi); loadLibrary(); showAi(); window.APP = { get scans() { return scans; }, get prefs() { return prefs; }, ls, gbp, hiOf, wrap(n, f) { if (n === 'flash') flash = f(flash); if (n === 'onAdded') onAdded = f(onAdded); if (n === 'renderSession') renderSession = f(renderSession); if (n === 'renderList') renderList = f(renderList); } };
})();
