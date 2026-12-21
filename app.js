// Hands-free Pokémon card scanner: camera + motion trigger + OCR + TCGdex prices. No AI services.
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
  if (det.state === 'empty') { medBase = f.mg; setStatus('empty', 'Ready: slide a card in'); }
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

let worker = null;
async function ocr(canvas, psm, whitelist) {
  if (!worker) {
    setStatus('busy', 'Loading text reader (first time only)…');
    worker = await Tesseract.createWorker('eng');
  }
  await worker.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: whitelist || '' });
  const r = await worker.recognize(canvas);
  return r.data.text || '';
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
    let card = crop(full, bx, by, bw, bh);
    if (card.width > card.height) { withMargin = rotate(withMargin, 90); card = rotate(card, 90); }

    // centering (orientation-independent apart from swapping, which we resolve after OCR)
    const wm = withMargin.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, withMargin.width, withMargin.height);
    const cent = C.measureCentering(wm.data, withMargin.width, withMargin.height);

    // number: try bottom strip, then the card upside down, then the other 90° turn
    let parsed = null, raw = '', flipped = false;
    const tries = [card, rotate(card, 180)];
    for (let t = 0; t < tries.length && !parsed; t++) {
      const c = tries[t], H = c.height, W = c.width;
      const strip = crop(c, 0, H * 0.89, W, H * 0.11, Math.min(3, 1600 / W), true);
      dbg(strip);
      raw = await ocr(strip, 11, '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ ');
      parsed = C.parseNumber(raw);
      if (parsed) { flipped = t === 1; if (flipped) card = c; }
    }
    // name from the top strip of the (now upright) card
    const H = card.height, W = card.width;
    const nameStrip = crop(card, W * 0.08, H * 0.025, W * 0.62, H * 0.085, Math.min(3, 1200 / (W * 0.62)), true);
    const nameRaw = await ocr(nameStrip, 7, '');
    const name = C.cleanName(nameRaw);
    $('dbgText').textContent = `number OCR: ${raw.trim()}\nparsed: ${JSON.stringify(parsed)}\nname OCR: ${nameRaw.trim()} -> ${name}\ncentering: ${JSON.stringify(cent)}`;

    const photo = crop(card, 0, 0, W, H, 240 / W).toDataURL('image/jpeg', 0.7);
    if (!parsed && !name) { renderFail(photo); return; }
    setStatus('busy', 'Looking up prices…');
    await lookup({ parsed, name, photo, cent });
  } catch (e) {
    console.error(e); showErr('Something went wrong reading that card. Try again, or type the name below.');
  } finally {
    busy = false; if (det.state === 'empty') setStatus('empty', 'Ready: slide a card in');
  }
}

function dbg(c) { const d = $('dbg'); d.width = c.width; d.height = c.height; d.getContext('2d').drawImage(c, 0, 0); }

// ---------- lookup ----------
async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); }

async function lookup({ parsed, name, photo, cent }) {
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
        for (const c of got) if (c && c.id && !seen.has(c.id)) { seen.add(c.id); cards.push({ id: c.id, localId: c.localId, name: c.name, image: c.image }); }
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
  if (confident) return showCard(list[0].id, photo, cent);
  renderChoices(list.slice(0, 12), photo, cent, parsed, name);
}

async function showCard(id, photo, cent) {
  let c;
  try { c = await getJSON(`${API}/cards/${encodeURIComponent(id)}`); }
  catch (e) { showErr('Could not load that card. Try again.'); return; }
  const rows = C.summarisePrices(c.pricing, rates) || [];
  const main = rows.find(r => r.src === 'Cardmarket' && r.gbp != null) || rows.find(r => r.gbp != null);
  const cg = C.centeringGrade(cent);
  current = { id: c.id, name: c.name, set: c.set?.name || '', number: `${c.localId}/${c.set?.cardCount?.official ?? '?'}`, value: main?.gbp ?? null, img: c.image ? c.image + '/low.webp' : photo, centering: cg?.worst ?? null };
  const img = c.image ? c.image + '/high.webp' : photo;
  const bar = (label, p) => p ? `<div class="bar"><span>${label}</span><div class="track"><i style="left:calc(${p[0]}% - 2px)"></i></div><b>${p[0]}/${p[1]}</b></div>` : `<div class="bar"><span>${label}</span><span class="small">not measured</span><span></span></div>`;
  $('result').innerHTML = `<div class="res">
    <div class="top"><img class="card" src="${esc(img)}" alt="${esc(c.name)}"><div>
      <h2>${esc(c.name)}</h2>
      <div class="meta">${esc(c.set?.name || '')} · ${esc(c.localId)}/${esc(c.set?.cardCount?.official ?? '?')}${c.rarity ? ' · ' + esc(c.rarity) : ''}</div>
      <div class="big">${gbp(main?.gbp)}</div>
      <div class="small">${main ? esc(main.src + ' ' + main.variant.toLowerCase() + ' trend') : 'No price listed'}</div>
    </div></div>
    <div class="sec"><h3>Prices</h3>${rows.length ? `<div class="tw"><table><tr><th>Source</th><th>Variant</th><th class="n">Market</th><th class="n">Low</th><th class="n">≈ £</th></tr>${rows.map(r => `<tr><td>${esc(r.src)}</td><td>${esc(r.variant)}</td><td class="n">${money(r.trend, r.cur)}</td><td class="n">${money(r.low, r.cur)}</td><td class="n"><b>${gbp(r.gbp)}</b></td></tr>`).join('')}</table></div>
      <p class="small">Check whether your copy is normal, holo or reverse holo and read the matching row.${c.pricing?.cardmarket?.updated ? ' Cardmarket updated ' + esc(new Date(c.pricing.cardmarket.updated).toLocaleDateString('en-GB')) + '.' : ''}</p>` : '<p class="small">No marketplace prices for this card.</p>'}</div>
    <div class="sec"><h3>Centering (front)</h3>${cent ? bar('Left/right', cent.lr) + bar('Top/bottom', cent.tb) + `<p class="small"><b>${esc(cg.label)}</b>. Corners, edges and surface need checking by eye.</p>` : '<p class="small">Borders couldn\'t be measured (full-art cards have none). Check centering by eye.</p>'}</div>
    <div class="row"><button class="red" id="saveBtn">Add to list</button><button id="wrongBtn">Wrong card?</button></div>
  </div>`;
  $('saveBtn').onclick = save;
  $('wrongBtn').onclick = () => { $('q').focus(); $('q').value = c.name; };
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (autoAdd) save();
}

function renderChoices(list, photo, cent, parsed, name) {
  $('result').innerHTML = `<div class="res"><div class="sec" style="border:0"><h3>Which card is it? ${parsed ? 'Number ' + esc(parsed.text) : ''} ${name ? '· “' + esc(name) + '”' : ''}</h3>
    <div class="choices">${list.map(c => `<button data-id="${esc(c.id)}"><img src="${esc(c.image ? c.image + '/low.webp' : '')}" alt="" loading="lazy">${esc(c.name)}<span class="small">${esc(c.setName)}</span></button>`).join('')}</div></div></div>`;
  $('result').querySelectorAll('.choices button').forEach(b => b.onclick = () => showCard(b.dataset.id, photo, cent));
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
  await lookup({ parsed, name, photo: '', cent: null });
});

// ---------- collection ----------
let current = null, autoAdd = ls.get('autoAdd', false);
$('autoAdd').checked = autoAdd;
$('autoAdd').onchange = e => { autoAdd = e.target.checked; ls.set('autoAdd', autoAdd); };
let scans = ls.get('scans-v1', []);
function save() {
  if (!current) return;
  scans.unshift({ ...current, at: Date.now() }); ls.set('scans-v1', scans); renderList();
  const b = $('saveBtn'); if (b) { b.textContent = 'Added ✓'; b.disabled = true; }
  current = null;
}
function renderList() {
  const L = $('list');
  if (!scans.length) { L.innerHTML = '<p class="small">Cards you add appear here with a running total.</p>'; $('total').innerHTML = ''; return; }
  L.innerHTML = scans.map((s, i) => `<div class="item"><img src="${esc(s.img)}" alt=""><div><b>${esc(s.name)}</b><span class="small">${esc(s.set)} · ${esc(s.number)}</span></div><b>${gbp(s.value)}</b><button class="del" data-i="${i}" aria-label="Remove">×</button></div>`).join('');
  const t = scans.reduce((a, s) => a + (s.value || 0), 0);
  $('total').innerHTML = `<b>${gbp(t)}</b><span class="small">${scans.length} card${scans.length > 1 ? 's' : ''}</span>`;
}
$('list').addEventListener('click', e => { const b = e.target.closest('.del'); if (!b) return; scans.splice(+b.dataset.i, 1); ls.set('scans-v1', scans); renderList(); });
$('clearBtn').onclick = () => { if (!scans.length) return; const b = $('clearBtn'); if (b.dataset.sure) { scans = []; ls.set('scans-v1', scans); renderList(); b.textContent = 'Clear list'; delete b.dataset.sure; } else { b.textContent = 'Tap again to clear'; b.dataset.sure = 1; setTimeout(() => { b.textContent = 'Clear list'; delete b.dataset.sure; }, 3000); } };
$('csvBtn').onclick = () => {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = ['Name,Set,Number,Value GBP,Centering worst %,Scanned'].concat(scans.map(s => [s.name, s.set, s.number, s.value?.toFixed(2) ?? '', s.centering ?? '', new Date(s.at).toLocaleString('en-GB')].map(q).join(','))).join('\n');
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

renderList(); setsReady = loadSets(); loadRates();
})();
