/*!
 * PawFund embeddable widget (demo).
 *   <script src="widget.js" data-pet="fic-03" data-base=""></script>
 * Renders a compact need + gift card for ONE fictional pet inside a Shadow DOM, so host-page CSS cannot break it.
 * Loads engine.js, common.js, model.json and pets.json from data-base (default: the folder widget.js is served from).
 * Makes NO requests to any third party. MIT License - Copyright (c) 2026 Kaushik Srinivasan.
 */
(function () {
  'use strict';
  var me = document.currentScript;
  if (!me) { var all = document.getElementsByTagName('script'); me = all[all.length - 1]; }
  var petId = me.getAttribute('data-pet');
  var base = me.getAttribute('data-base');
  if (!base) base = me.src ? me.src.replace(/[^\/]*$/, '') : '';
  if (base && base.slice(-1) !== '/') base += '/';

  var host = document.createElement('div');
  host.className = 'pawfund-widget';
  me.parentNode.insertBefore(host, me.nextSibling);
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

  var CSS = ':host{display:block;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2330}' +
    '.w{border:1px solid #cfc7b8;border-radius:14px;background:#fff;padding:12px;max-width:360px;box-shadow:0 2px 10px rgba(0,0,0,.08)}' +
    '.hd{display:flex;gap:10px;align-items:center}.hd svg{width:64px;height:64px;flex:none}' +
    'h4{margin:0;font-size:1.05rem}.m{color:#566075;font-size:.82rem}' +
    '.n{font-size:1.9rem;font-weight:800;line-height:1.1}.b{display:inline-block;padding:1px 9px;border-radius:99px;font-size:.78rem;font-weight:700;background:#fff1e4;color:#8a3b0c;border:1px solid #f0c39a}' +
    '.bar{height:9px;border-radius:5px;background:#ece6da;overflow:hidden;margin:8px 0 4px}.bar>i{display:block;height:100%;background:#0b6e64}' +
    '.g{display:flex;gap:6px;margin-top:8px}.g a{flex:1;text-align:center;padding:9px 4px;min-height:44px;border-radius:9px;background:#0b6e64;color:#fff;text-decoration:none;font-weight:700;display:flex;align-items:center;justify-content:center}' +
    '.g a:focus-visible{outline:3px solid #1a56db;outline-offset:2px}.sim{background:#fff4c2;border:1px solid #c9a400;color:#4a3c00;font-weight:700;font-size:.72rem;text-align:center;border-radius:7px;padding:2px 4px;margin-bottom:8px}' +
    '.e{color:#a11d33;font-weight:600}';

  function msg(t, cls) { root.innerHTML = '<style>' + CSS + '</style><div class="w"><div class="' + (cls || 'm') + '"></div></div>'; root.querySelector('.w > div').textContent = t; }

  function load(src) {
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Could not load ' + src)); }; document.head.appendChild(s); });
  }

  if (!petId) { msg('PawFund widget: add data-pet="..." to the script tag.', 'e'); return; }
  msg('Loading PawFund widget...');
  // several widgets on one page share one loader (engine.js + common.js are fetched once)
  var loader = window.__pawfundLoader || (window.__pawfundLoader =
    (window.PawEngine ? Promise.resolve() : load(base + 'engine.js')).then(function () { return window.PawUI ? 0 : load(base + 'common.js'); }));
  loader.then(function () { return PawUI.loadData(base); }).then(function (d) {
    var E = PawEngine, UI = PawUI;
    var m = d.model, pet = d.pets.filter(function (p) { return p.id === petId; })[0];
    if (!pet) { msg('PawFund widget: no pet with id "' + petId + '" in this demo.', 'e'); return; }
    var s = UI.settings(), cur = me.getAttribute('data-cur') || s.cur, perDay = Number(me.getAttribute('data-per-day')) || s.perDay;
    var r = E.evalModel(m, m.features.map(function (f) { return pet.features[f]; }));
    var b = E.band(m, r.pLong), gap = E.fundingGap(r.expectedDays, perDay);
    var tot = new E.Ledger(UI.local).totals(), named = ((tot.byPet[pet.id] || {}).namedCents || 0) / 100;
    var pct = gap > 0 ? Math.min(100, Math.round(named / gap * 100)) : 100;
    function esc(x) { return String(x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    var give = [300, 500, 1000].map(function (c) {
      return '<a href="' + esc(base) + 'give.html?pet=' + encodeURIComponent(pet.id) + '&amp;amount=' + (c / 100) + '" target="_blank" rel="noopener" aria-label="Give ' + esc(E.fmtCents(c, cur)) + ' to ' + esc(pet.name) + ' (simulated)">' + esc(E.fmtCents(c, cur).replace('.00', '')) + '</a>';
    }).join('');
    root.innerHTML = '<style>' + CSS + '</style><div class="w" role="group" aria-label="PawFund care funding for ' + esc(pet.name) + '">' +
      '<div class="sim">SIMULATED DEMO - fictional pet, no money moves</div>' +
      '<div class="hd">' + UI.avatarSvg(pet.avatar, 64) + '<div><h4>' + esc(pet.name) + '</h4><div class="m">' + esc(pet.species) + ' &middot; ' + esc(UI.ageText(pet.features.Age)) + '</div></div></div>' +
      '<div style="margin-top:8px"><span class="n">' + E.fmtPct(r.pLong) + '</span> <span class="b">' + esc(b.label) + '</span><div class="m">need score: chance of waiting 100+ days (model estimate)</div></div>' +
      '<div class="bar" role="img" aria-label="' + pct + '% of care funding covered"><i style="width:' + pct + '%"></i></div>' +
      '<div class="m">Care funding gap ' + esc(E.fmtMoney(gap, cur)) + ' (about ' + esc(E.fmtNum(r.expectedDays)) + ' days x ' + esc(E.fmtMoney(perDay, cur)) + '/day, assumption). Gifts so far ' + esc(E.fmtMoney(named, cur)) + '.</div>' +
      '<div class="g">' + give + '</div></div>';
  }).catch(function (e) { msg('PawFund widget could not load: ' + (e && e.message || e), 'e'); });
})();
