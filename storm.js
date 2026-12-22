// Storm core look: an add-on layer over the app. Turn it off in Stats > Scanning settings.
(function () {
  var A = window.APP; if (!A) return;
  var prefs = A.prefs, ls = A.ls, gbp = A.gbp, hiOf = A.hiOf;
  var on = prefs.classic !== true;
  var meta = document.querySelector('meta[name=theme-color]');
  var MILES = [50, 100, 250, 500, 1000, 1500, 2000, 3000, 4000, 5000, 7500, 10000];
  function nextMile(n) { for (var i = 0; i < MILES.length; i++) if (n < MILES[i]) return MILES[i]; return Math.ceil((n + 1) / 5000) * 5000; }
  function prevMile(n) { var p = 0; for (var i = 0; i < MILES.length; i++) if (n >= MILES[i]) p = MILES[i]; return p; }
  function owned() { return A.scans.length; }

  function sky() {
    var d = document.createElement('div'); d.id = 'stormSky';
    d.innerHTML = '<svg viewBox="0 0 390 844" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<path class="b1" d="M20 120 L70 190 L48 200 L110 300"/>' +
      '<path class="b2" d="M380 150 L320 230 L345 240 L290 330"/>' +
      '<path class="b3" d="M10 560 L80 520 L70 545 L150 500"/>' +
      '<path class="b4" d="M385 640 L320 600 L330 625 L250 580"/></svg>';
    document.body.insertBefore(d, document.body.firstChild);
  }
  function hexes() {
    var st = document.getElementById('stage'); if (!st) return;
    var a = '<div class="hexring h1"><svg viewBox="0 0 360 360" aria-hidden="true"><polygon points="180,8 329,94 329,266 180,352 31,266 31,94" fill="none" stroke="#22D3EE" stroke-width="2" stroke-dasharray="30 12" opacity=".75"/></svg></div>';
    var b = '<div class="hexring h2"><svg viewBox="0 0 310 310" aria-hidden="true"><polygon points="155,6 284,80 284,230 155,304 26,230 26,80" fill="none" stroke="#E879F9" stroke-width="3" stroke-dasharray="6 18" opacity=".85"/></svg></div>';
    document.getElementById('guide').insertAdjacentHTML('beforebegin', a + b);
  }
  function chargeBar() {
    var s3 = document.querySelector('#tab-scan .stats3'); if (!s3) return;
    s3.insertAdjacentHTML('beforebegin', '<div id="charge"><div class="ct"><span>Core charge</span><b id="chargeN"></b></div><div class="cb"><i id="chargeBar"></i></div><div class="ct" style="margin-top:4px"><span id="chargeNext"></span><span id="chargeLeft"></span></div></div>');
  }
  function renderCharge() {
    if (!document.getElementById('chargeN')) return;
    var n = owned(), nx = nextMile(n), pv = prevMile(n);
    document.getElementById('chargeN').textContent = n.toLocaleString('en-GB') + ' cards absorbed';
    document.getElementById('chargeBar').style.width = Math.max(2, Math.min(100, (n - pv) / (nx - pv) * 100)) + '%';
    document.getElementById('chargeNext').textContent = 'Overload at ' + nx.toLocaleString('en-GB');
    document.getElementById('chargeLeft').textContent = (nx - n).toLocaleString('en-GB') + ' to go';
  }
  function labels() {
    var h = document.querySelector('#tab-scan header h1'); if (h) h.textContent = 'Storm Core';
    var sp = document.querySelectorAll('#tab-scan .stats3 .stat > span');
    if (sp[0]) sp[0].textContent = 'Absorbed'; if (sp[1]) sp[1].textContent = 'Power'; if (sp[2]) sp[2].textContent = 'Chain';
    var sb = document.getElementById('sessStreak'); if (sb) sb.dataset.x = '1';
  }
  function boomEl() {
    var b = document.getElementById('boom'); if (b) return b;
    b = document.createElement('div'); b.id = 'boom'; b.setAttribute('role', 'dialog'); b.setAttribute('aria-live', 'polite');
    b.innerHTML = '<div class="rays"></div><div class="wave"></div><div class="wave w2"></div><div class="kick"></div><div class="title"></div><div class="bc"><img alt=""></div><div class="bn"></div><div class="bv"></div><div class="tap">TAP TO CONTINUE</div>';
    b.onclick = function () { b.classList.remove('on'); };
    document.body.appendChild(b); return b;
  }
  function tier(v) { return v >= 100 ? 'MYTHIC' : v >= 40 ? 'LEGENDARY' : v >= 20 ? 'EPIC' : 'BIG PULL'; }
  function boom(o) {
    var b = boomEl();
    b.classList.toggle('cool', !!o.cool);
    b.querySelector('.kick').textContent = o.kick;
    b.querySelector('.title').textContent = o.title;
    var bc = b.querySelector('.bc'), im = bc.querySelector('img');
    if (o.img) { im.src = o.img; bc.style.display = ''; } else bc.style.display = 'none';
    b.querySelector('.bn').textContent = o.name || '';
    b.querySelector('.bv').textContent = o.value || '';
    b.classList.remove('on'); void b.offsetWidth; b.classList.add('on');
    clearTimeout(boom.h); boom.h = setTimeout(function () { b.classList.remove('on'); }, o.ms || 4000);
  }

  // keep the originals so the classic look still works
  // wrap the app's own functions; the classic look still works when Storm is off
  A.wrap('flash', function (oldFlash) {
    return function (s) {
      if (!on) return oldFlash(s);
      var img = '';
      try { img = hiOf(s) || s.img || ''; } catch (e) { img = s.img || ''; }
      boom({ kick: 'CORE OVERLOAD', title: tier(s.value || 0), img: img, name: s.name, value: gbp(s.value) });
    };
  });
  A.wrap('onAdded', function (oldOnAdded) {
    return function (s, dupBefore) {
      var before = owned() - 1;
      oldOnAdded(s, dupBefore);
      renderCharge();
      if (on && nextMile(before) <= owned() && !(prefs.flash > 0 && (s.value || 0) >= prefs.flash)) {
        boom({ cool: true, kick: 'CORE FULLY CHARGED', title: owned().toLocaleString('en-GB') + ' CARDS', img: '', name: 'Next overload at ' + nextMile(owned()).toLocaleString('en-GB'), value: '', ms: 3500 });
      }
    };
  });
  A.wrap('renderSession', function (o) { return function () { o(); renderCharge(); }; });
  A.wrap('renderList', function (o) { return function () { o(); renderCharge(); }; });

  function setting() {
    var box = document.getElementById('setFlash'); if (!box) return;
    box.closest('.box').insertAdjacentHTML('beforeend', '<label class="auto"><input type="checkbox" id="setStorm"> Storm Core look (lightning, glow and big-pull explosions)</label>');
    var c = document.getElementById('setStorm'); c.checked = on;
    c.onchange = function () { prefs.classic = !c.checked; ls.set('prefs', prefs); location.reload(); };
  }

  setting();
  if (!on) return;
  document.body.classList.add('storm');
  if (meta) meta.setAttribute('content', '#0A0318');
  sky(); hexes(); chargeBar(); labels(); renderCharge();
  window.stormBoom = boom;
})();
