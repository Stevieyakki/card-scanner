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
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
  } catch (e) {
    showErr('Could not open the camera. Check the page is opened over https and camera permission is allowed for this site in Chrome.');
    return;
  }
  video.srcObject = stream; await video.play();
  track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  try { if (caps.focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (e) { }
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
  const ev = det.feed(f.tg, now);
  if (det.state === 'empty') { medBase = f.mg; setStatus('empty', 'Ready: slide a card in'); if (pending) parkPending(); if (awaitType) pickType(awaitType.opts[0], true); }
  else if (det.state === 'moving') setStatus('moving', 'Card moving…');
  else if (det.state === 'settling') setStatus('settling', 'Hold still…');
  else if (det.state === 'done' && !ev) setStatus('empty', 'Done: take the card out for the next one');
  if (ev === 'capture') { navigator.vibrate?.(60); capture(f); }
}

// ---------- capture & image processing ----------
function setStatus(cls, text) { $('led').className = cls; $('statusText').textContent = text; }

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
let lib = null, libCards = null, libIdx = null; function imgUrl(image, size) { if (!image) return ''; return image.includes('pokemontcg.io') ? image + (size === 'high' ? '_hires.png' : '.png') : image + '/' + size + '.webp'; } function libImage(id) { if (!libCards) return null; if (!libIdx) libIdx = new Map(libCards.map(r => [r[0], r[2]])); return libIdx.get(id) || null; }
async function loadLibrary() {
  try {
    const [c, h] = await Promise.all([fetch('index/cards.json'), fetch('index/hashes.bin')]);
    if (!c.ok || !h.ok) throw new Error('missing');
    libCards = await c.json(); lib = new Uint8Array(await h.arrayBuffer());
    if (lib.length !== libCards.length * 64) throw new Error('mismatch');
    $('libNote').textContent = `Card library: ${libCards.length.toLocaleString('en-GB')} cards`;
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
const aiReady = () => !!(aiKey && ai.on);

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
  if (busy) return; busy = true;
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
      cands = best.map(b => { const [id, name, image] = libCards[b.i]; const sid = id.slice(0, id.lastIndexOf('-')); return { id, name, image, score: b.score, setName: sets.get(sid)?.name || sid }; });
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
    renderFail(photo, null, '');
  } catch (e) {
    console.error(e); showErr('Something went wrong reading that card. Try again, or type the name below.');
  } finally {
    busy = false; if (det.state === 'empty') setStatus('empty', 'Ready: slide a card in');
  }
}

function dbg(c) { const d = $('dbg'); d.width = c.width; d.height = c.height; d.getContext('2d').drawImage(c, 0, 0); }

// ---------- lookup ----------
async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); }

async function lookup({ parsed, name, photo, cent, via }) {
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
  cards = cards.filter(c => c && c.id && c.localId);
  if (!cards.length) { renderFail(photo, parsed, name); return; }
  const { list, confident } = C.rankCandidates(cards, sets, parsed, name);
  if (confident) return showCard(list[0].id, photo, cent, via);
  renderChoices(list.slice(0, 12), photo, cent, parsed, name, !!via);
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

async function showCard(id, photo, cent, via, picked) {
  let c;
  try { c = await getJSON(`${API}/cards/${encodeURIComponent(id)}`); }
  catch (e) { showErr('Could not load that card. Try again.'); return; } if (!c.image) c.image = libImage(c.id);
  const rows = C.summarisePrices(c.pricing, rates) || [];
  const main = rows.find(r => r.src === 'Cardmarket' && r.gbp != null) || rows.find(r => r.gbp != null);
  const cg = C.centeringGrade(cent);
  const opts = variantOptions(c);
  current = { id: c.id, name: c.name, set: c.set?.name || '', number: `${c.localId}/${c.set?.cardCount?.official ?? '?'}`, value: opts[0].gbp ?? main?.gbp ?? null, variant: opts[0].label.replace(/ \(.*/, ''), img: c.image ? imgUrl(c.image, 'low') : photo, centering: cg?.worst ?? null };
  current.opts = opts.map(o => ({ label: o.label.replace(/ \(.*/, ''), gbp: o.gbp }));
  const ask = opts.length > 1;
  const img = c.image ? imgUrl(c.image, 'high') : photo;
  const bar = (label, p) => p ? `<div class="bar"><span>${label}</span><div class="track"><i style="left:calc(${p[0]}% - 2px)"></i></div><b>${p[0]}/${p[1]}</b></div>` : `<div class="bar"><span>${label}</span><span class="small">not measured</span><span></span></div>`;
  $('result').innerHTML = `<div class="res">
    <div class="top"><img class="card" src="${esc(img)}" alt="${esc(c.name)}"><div>
      <h2>${esc(c.name)}</h2>
      <div class="meta">${esc(c.set?.name || '')} · ${esc(c.localId)}/${esc(c.set?.cardCount?.official ?? '?')}${c.rarity ? ' · ' + esc(c.rarity) : ''}</div>
      <div class="big" id="bigPrice">${ask ? '?' : gbp(current.value)}</div>
      <div class="small" id="priceNote">${ask ? 'Pick the type below' : esc(current.variant)}</div>
      ${via ? `<div class="small">Found by ${esc(via)}${photo ? ' · <a href="#" id="notIt">not this card?</a>' : ''}</div>` : ''}
    </div></div>
    ${ask ? `<div class="sec" id="typeBox"><h3>What type is it?</h3><div class="types">${opts.map((o, i) => `<button data-i="${i}">${esc(o.label)}<span class="small">${gbp(o.gbp)}</span></button>`).join('')}</div></div>` : ''}
    <div class="sec"><h3>Prices</h3>${rows.length ? `<div class="tw"><table><tr><th>Source</th><th>Variant</th><th class="n">Market</th><th class="n">Low</th><th class="n">≈ £</th></tr>${rows.map(r => `<tr><td>${esc(r.src)}</td><td>${esc(r.variant)}</td><td class="n">${money(r.trend, r.cur)}</td><td class="n">${money(r.low, r.cur)}</td><td class="n"><b>${gbp(r.gbp)}</b></td></tr>`).join('')}</table></div>
      <p class="small">Check whether your copy is normal, holo or reverse holo and read the matching row.${c.pricing?.cardmarket?.updated ? ' Cardmarket updated ' + esc(new Date(c.pricing.cardmarket.updated).toLocaleDateString('en-GB')) + '.' : ''}</p>` : '<p class="small">No marketplace prices for this card.</p>'}</div>
    <div class="sec"><h3>Centering (front)</h3>${cent ? bar('Left/right', cent.lr) + bar('Top/bottom', cent.tb) + `<p class="small"><b>${esc(cg.label)}</b>. Corners, edges and surface need checking by eye.</p>` : '<p class="small">Borders couldn\'t be measured (full-art cards have none). Check centering by eye.</p>'}</div>
    <div class="row"><button class="red" id="saveBtn">Add to list</button><button id="wrongBtn">Wrong card?</button>${photo && aiKey && lastBig ? '<button id="fakeBtn">Check for signs of a fake</button>' : ''}</div>
    <div id="fakeOut"></div>
  </div>`;
  $('saveBtn').onclick = () => current ? save() : undoSave();
  awaitType = ask ? { opts, entry: current } : null;
  if (ask) $('typeBox').querySelectorAll('button').forEach(b => b.onclick = () => pickType(opts[+b.dataset.i], false));
  if ($('fakeBtn')) { const big = lastBig, off = c.image ? imgUrl(c.image, 'high') : null, nm = c.name; $('fakeBtn').onclick = () => fakeCheck(big, off, nm); }
  $('wrongBtn').onclick = () => { $('q').focus(); $('q').value = c.name; };
  if ($('notIt')) $('notIt').onclick = ev => { ev.preventDefault(); if (lastChoices) renderChoices(...lastChoices); else { $('q').focus(); $('q').value = c.name; } };
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (pending && pending.photo === photo) { resolvePending(); }
  if (autoAdd && (via || picked) && photo && !ask) save();
  if (ask) { autoAddAfterType = !!(autoAdd && (via || picked) && photo); }
}
let autoAddAfterType = false, savedFrom = null;

// set the version (and its price); saves it if auto-add is on, or updates it if it's already in the list
function pickType(o, guessed) {
  if (!awaitType) return;
  const e = awaitType.entry; awaitType = null;
  e.variant = o.label.replace(/ \(.*/, '') + (guessed ? ' (guessed)' : ''); e.value = o.gbp;
  if ($('bigPrice')) { $('bigPrice').textContent = gbp(o.gbp); $('priceNote').textContent = e.variant; }
  if ($('typeBox')) $('typeBox').querySelectorAll('button').forEach(b => { b.disabled = true; b.classList.toggle('on', b.textContent.startsWith(o.label)); });
  if (lastSaved && savedFrom === e) { Object.assign(lastSaved, { variant: e.variant, value: e.value, opts: e.opts }); ls.set('scans-v1', scans); renderList(); }
  else if (current === e && autoAddAfterType) save();
}

let lastChoices = null;
function renderChoices(list, photo, cent, parsed, name, fromScan, unsureAt) {
  lastChoices = [list, photo, cent, parsed, name, fromScan, unsureAt];
  if (fromScan && photo && !unsureAt) pending = { photo, cent, big: lastBig, cands: list.slice(0, 9).map(c => ({ id: c.id, name: c.name, image: c.image, setName: c.setName })) };
  $('result').innerHTML = `<div class="res"><div class="sec" style="border:0"><h3>Which card is it? ${parsed ? 'Number ' + esc(parsed.text) : ''} ${name ? '· “' + esc(name) + '”' : ''}</h3>
    <div class="choices">${list.map(c => `<button data-id="${esc(c.id)}"><img src="${esc(c.image ? imgUrl(c.image, 'low') : '')}" alt="" loading="lazy">${esc(c.name)}<span class="small">${esc(c.setName)}</span></button>`).join('')}</div>
    ${photo ? `<div class="row" style="border:0;padding:12px 0 0">${aiKey && (pending?.big || unsureAt) ? '<button id="noneAi">None of these: ask the AI</button>' : ''}<button id="noneSearch">None of these: search</button></div>
    <p class="small">${unsureAt ? 'Saved from an earlier scan.' : 'Take the card out to save it to Needs checking and carry on.'}</p>` : ''}</div></div>`;
  $('result').querySelectorAll('.choices button').forEach(b => b.onclick = () => { if (unsureAt) dropUnsure(unsureAt); showCard(b.dataset.id, photo, cent, null, true); });
  if ($('noneSearch')) $('noneSearch').onclick = () => { $('q').focus(); $('q').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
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

function renderFail(photo, parsed, name) {
  $('result').innerHTML = `<div class="res"><div class="top"><img class="card" src="${esc(photo)}" alt="Photo"><div><h2>Couldn't read this card</h2><p class="small">${parsed || name ? 'No match for ' + esc((parsed?.text || '') + ' ' + (name || '')) + '.' : 'The number at the bottom wasn\'t readable.'} Check the card is flat and lit without glare, or type the name and number above.</p></div></div></div>`;
}

// ---------- manual search ----------
$('searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  const parsed = C.parseNumber(q) || (/^\d{1,3}$/.test(q) ? { number: q, prefix: '', total: null, text: q } : null);
  const name = C.cleanName(q.replace(/[A-Z]{0,4}\d+\s*\/\s*[A-Z]{0,4}\d+/i, '').replace(/^\d+$/, ''));
  $('q').blur();
  await lookup({ parsed, name, photo: pending ? pending.photo : '', cent: pending ? pending.cent : null, via: pending ? 'search' : undefined });
});

// ---------- collection ----------
let current = null, autoAdd = ls.get('autoAdd2', true), lastSaved = null;
// label, styles and Needs checking section are added here so the page itself needs no change
document.head.insertAdjacentHTML('beforeend', '<style>.types{display:grid;gap:8px}.types button{display:flex;justify-content:space-between;align-items:center;text-align:left;background:var(--bg);border:2px solid var(--line)}.types button.on{border-color:var(--yel);opacity:1}.types button:disabled:not(.on){opacity:.4}.tsel{display:block;margin-top:4px;max-width:100%;min-height:36px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink);font-size:14px;padding:0 6px}</style>');
$('autoAdd').parentNode.lastChild.textContent = ' Add matched cards to the list automatically';
$('coll').insertAdjacentHTML('beforebegin', '<div id="unsureBox" style="display:none"><div class="chd"><h2>Needs checking</h2><span class="small" id="unsureCount"></span></div><p class="small">Cards the scanner wasn\'t sure about. Tap one to pick the right card.</p><div id="unsureList"></div></div>');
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
  $('result').innerHTML = '<p class="small">That card went to Needs checking, below.</p>';
}
function resolvePending() { pending = null; }
function dropUnsure(at) { unsure = unsure.filter(u => u.at !== at); saveUnsure(); renderUnsure(); }
function undoSave() {
  if (!lastSaved) return;
  const i = scans.indexOf(lastSaved); if (i >= 0) { scans.splice(i, 1); ls.set('scans-v1', scans); renderList(); }
  current = lastSaved; lastSaved = null;
  const b = $('saveBtn'); if (b) { b.textContent = 'Add to list'; }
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
function save() {
  if (!current) return;
  lastSaved = { ...current, at: Date.now() }; savedFrom = current;
  scans.unshift(lastSaved); ls.set('scans-v1', scans); renderList();
  const b = $('saveBtn'); if (b) { b.textContent = 'Added ✓ (tap to undo)'; }
  current = null;
}
function renderList() {
  const L = $('list');
  if (!scans.length) { L.innerHTML = '<p class="small">Cards you add appear here with a running total.</p>'; $('total').innerHTML = ''; return; }
  L.innerHTML = scans.map((s, i) => `<div class="item"><img src="${esc(s.img)}" alt=""><div><b>${esc(s.name)}</b><span class="small">${esc(s.set)} · ${esc(s.number)}</span>${typePicker(s, i)}</div><b>${gbp(s.value)}</b><button class="del" data-i="${i}" aria-label="Remove">×</button></div>`).join('');
  const t = scans.reduce((a, s) => a + (s.value || 0), 0);
  $('total').innerHTML = `<b>${gbp(t)}</b><span class="small">${scans.length} card${scans.length > 1 ? 's' : ''}</span>`;
}
$('list').addEventListener('click', e => { const b = e.target.closest('.del'); if (!b) return; scans.splice(+b.dataset.i, 1); ls.set('scans-v1', scans); renderList(); });

// type dropdown in the list: changing it updates the card's value and the total
function typePicker(s, i) {
  if (!s.opts) return `<select class="tsel" data-i="${i}" data-load="1"><option>${esc(s.variant || 'Type')}</option><option value="load">Change type…</option></select>`;
  const cur = /\(guessed\)/.test(s.variant || '') ? null : s.variant;
  const opts = s.opts.map((o, k) => `<option value="${k}"${o.label === cur ? ' selected' : ''}>${esc(o.label)}${o.gbp != null ? ' · ' + esc(gbp(o.gbp)) : ''}</option>`).join('');
  return `<select class="tsel" data-i="${i}">${/\(guessed\)/.test(s.variant || '') ? `<option value="" selected>${esc(s.variant)}</option>` : ''}${opts}</select>`;
}
$('list').addEventListener('change', async e => {
  const sel = e.target.closest('.tsel'); if (!sel) return;
  const s = scans[+sel.dataset.i]; if (!s) return;
  if (sel.dataset.load) { // older entries: fetch the card's versions once
    sel.disabled = true;
    try { const c = await getJSON(`${API}/cards/${encodeURIComponent(s.id)}`); s.opts = variantOptions(c).map(o => ({ label: o.label.replace(/ \(.*/, ''), gbp: o.gbp })); ls.set('scans-v1', scans); }
    catch (err) { showErr('Could not load the types for that card. Check your internet connection.'); }
    renderList(); return;
  }
  if (sel.value === '') return;
  const o = s.opts[+sel.value]; s.variant = o.label; s.value = o.gbp;
  ls.set('scans-v1', scans); renderList();
});
$('clearBtn').onclick = () => { if (!scans.length) return; const b = $('clearBtn'); if (b.dataset.sure) { scans = []; ls.set('scans-v1', scans); renderList(); b.textContent = 'Clear list'; delete b.dataset.sure; } else { b.textContent = 'Tap again to clear'; b.dataset.sure = 1; setTimeout(() => { b.textContent = 'Clear list'; delete b.dataset.sure; }, 3000); } };
$('csvBtn').onclick = () => {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = ['Name,Set,Number,Type,Value GBP,Centering worst %,Scanned'].concat(scans.map(s => [s.name, s.set, s.number, s.variant || '', s.value?.toFixed(2) ?? '', s.centering ?? '', new Date(s.at).toLocaleString('en-GB')].map(q).join(','))).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'pokemon-cards.csv'; a.click();
};

// ---------- buttons ----------
function showErr(t) { const e = $('err'); e.textContent = t; e.style.display = 'block'; }
function hideErr() { $('err').style.display = 'none'; }
$('startBtn').onclick = startCamera;
$('scanBtn').onclick = () => capture(null);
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

renderList(); renderUnsure(); setsReady = loadSets(); loadRates().then(showAi); loadLibrary(); showAi();
})();
