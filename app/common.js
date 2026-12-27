/*!
 * PawFund shared UI helpers: data loading, settings, i18n (EN / short MS), DOM builder, SVG avatars.
 * MIT License - Copyright (c) 2026 Kaushik Srinivasan. See ../LICENSE.
 */
(function (root) {
  'use strict';
  var UI = {};
  var E = root.PawEngine;

  /* ------------------------------------------------------------- storage */
  function safeStore(kind) {
    try { var s = root[kind]; var k = '__t'; s.setItem(k, '1'); s.removeItem(k); return s; } catch (e) { return E.memStore(); }
  }
  UI.local = safeStore('localStorage');
  UI.session = safeStore('sessionStorage');

  var DEFAULTS = { cur: 'RM', perDay: 6, lang: 'en', namedPct: 70, classDays: null };
  UI.settings = function () {
    var s; try { s = JSON.parse(UI.local.getItem('pawfund.settings.v1') || '{}'); } catch (e) { s = {}; }
    return Object.assign({}, DEFAULTS, s && typeof s === 'object' ? s : {});
  };
  UI.saveSettings = function (patch) {
    var s = Object.assign(UI.settings(), patch);
    UI.local.setItem('pawfund.settings.v1', JSON.stringify(s));
    return s;
  };

  /* ---------------------------------------------------------------- i18n */
  var MS = {
    nav_add: 'Tambah haiwan', nav_give: 'Beri sumbangan', nav_widget: 'Widget',
    lang: 'Bahasa', h_add: 'Tambah haiwan', h_give: 'Sumbang untuk jagaan',
    need_score: 'Skor keperluan', need_sub: 'Anggaran peluang menunggu 100+ hari',
    expected_days: 'Anggaran hari jagaan tambahan', funding_gap: 'Jurang pembiayaan',
    gift: 'Hadiah', give_btn: 'Beri', simulated: 'SIMULASI - tiada wang bergerak, tiada pemproses bayaran',
    fixes: 'Penambahbaikan profil (korelasi model, bukan sebab-akibat)', assumption: 'ANDAIAN',
    campaign: 'Teks kempen', share_card: 'Kad kongsi', download_png: 'Muat turun PNG', copy: 'Salin',
    pet_name: 'Nama haiwan (pilihan)', description: 'Penerangan (pilihan)', no_js: 'Demo ini memerlukan JavaScript.',
    safeguards: 'Perlindungan penyalahgunaan', about_model: 'Tentang model', receipt: 'Resit (simulasi)',
    reset_demo: 'Set semula demo', pay: 'Bayar (simulasi)'
  };
  UI.lang = function () { return UI.settings().lang === 'ms' ? 'ms' : 'en'; };
  UI.t = function (key, en) { return UI.lang() === 'ms' && MS[key] ? MS[key] : en; };
  UI.applyI18n = function (scope) {
    var els = (scope || document).querySelectorAll('[data-i18n]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i], k = el.getAttribute('data-i18n');
      if (!el.hasAttribute('data-en')) el.setAttribute('data-en', el.textContent);
      el.textContent = UI.t(k, el.getAttribute('data-en'));
    }
    document.documentElement.lang = UI.lang() === 'ms' ? 'ms' : 'en';
  };
  UI.initLang = function (onChange) {
    var sel = document.getElementById('lang');
    if (sel) {
      sel.value = UI.lang();
      sel.addEventListener('change', function () {
        UI.saveSettings({ lang: sel.value }); UI.applyI18n(); if (onChange) onChange();
      });
    }
    UI.applyI18n();
  };

  /* ----------------------------------------------------------------- DOM */
  /** h('div', {class:'x', onclick:fn, 'aria-label':'y'}, child, 'text', [children]) - text is always escaped (textContent). */
  UI.h = function (tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  };
  function add(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }
    el.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }
  UI.clear = function (el) { while (el.firstChild) el.removeChild(el.firstChild); return el; };

  /* ---------------------------------------------------------------- data */
  UI.loadData = function (base) {
    base = base || '';
    function j(u) { return fetch(u).then(function (r) { if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); }); }
    var viaFile = root.location && root.location.protocol === 'file:';   // fetch() of local JSON is blocked there
    return (viaFile ? Promise.reject(new Error('file protocol')) : Promise.all([j(base + 'model.json'), j(base + 'pets.json')])).catch(function () {
      // file:// or blocked fetch: fall back to data.js (built by tools/embed.py) which defines window.PAWFUND_DATA
      return new Promise(function (res, rej) {
        if (root.PAWFUND_DATA) return res([root.PAWFUND_DATA.model, root.PAWFUND_DATA.pets]);
        var s = document.createElement('script'); s.src = base + 'data.js';
        s.onload = function () { root.PAWFUND_DATA ? res([root.PAWFUND_DATA.model, root.PAWFUND_DATA.pets]) : rej(new Error('data.js empty')); };
        s.onerror = function () { rej(new Error('Could not load model.json / pets.json. Serve this folder with: python -m http.server (see README).')); };
        document.head.appendChild(s);
      });
    }).then(function (a) { return { model: a[0], pets: (a[1] && a[1].pets) || a[1] || [], petsDoc: a[1] }; });
  };

  /** Model with the user's editable class->days assumption table applied (does not mutate the original). */
  UI.effectiveModel = function (model) {
    var cd = UI.settings().classDays;
    if (!cd || !cd.length) return model;
    var m = Object.assign({}, model);
    m.classes = model.classes.map(function (c, i) { return Object.assign({}, c, { days: isFinite(cd[i]) && cd[i] !== null ? cd[i] : c.days }); });
    return m;
  };

  UI.showError = function (el, msg) {
    UI.clear(el);
    el.appendChild(UI.h('div', { class: 'banner bad', role: 'alert' }, msg));
  };

  /* -------------------------------------------------------------- avatar */
  function hsl(h, s, l) { return 'hsl(' + Math.round(h) + ',' + Math.round(s) + '%,' + Math.round(l) + '%)'; }
  /** Returns an SVG markup string. Stylised illustration from a spec - never a photo. */
  UI.avatarSvg = function (a, px) {
    a = a || {};
    var cat = a.species === 'cat', hue = isFinite(a.hue) ? a.hue : 30, sat = isFinite(a.saturation) ? a.saturation : 45;
    var size = isFinite(a.size) ? a.size : 2, fur = isFinite(a.fur) ? a.fur : 1, young = isFinite(a.age_months) && a.age_months < 12;
    var s = 0.86 + size * 0.07;
    var c1 = hsl(hue, sat, 58), c2 = hsl(hue, sat, 40), c3 = hsl(hue, Math.max(20, sat - 15), 88);
    var o = [];
    o.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="' + (px || 80) + '" height="' + (px || 80) + '" role="img" aria-label="Illustrated ' + (cat ? 'cat' : 'dog') + ' avatar (a drawing, not a photo)">');
    o.push('<circle cx="60" cy="60" r="58" fill="' + hsl(hue, 45, 93) + '"/>');
    // tail
    if (a.tail === 'long') o.push('<path d="M88 106 Q116 98 108 66" fill="none" stroke="' + c1 + '" stroke-width="9" stroke-linecap="round"/>');
    else o.push('<circle cx="95" cy="104" r="7" fill="' + c1 + '"/>');
    o.push('<ellipse cx="60" cy="112" rx="34" ry="26" fill="' + c1 + '"/>');
    // ears
    var hx = 30 * s, hy = 27 * s;
    if (cat || a.ears === 'pointy') {
      var ey = 62 - hy + 4, ex = hx - 6;
      o.push('<polygon points="' + (60 - ex - 14) + ',' + (ey + 14) + ' ' + (60 - ex + 4) + ',' + (ey - 20) + ' ' + (60 - ex + 22) + ',' + (ey + 8) + '" fill="' + c2 + '"/>');
      o.push('<polygon points="' + (60 + ex + 14) + ',' + (ey + 14) + ' ' + (60 + ex - 4) + ',' + (ey - 20) + ' ' + (60 + ex - 22) + ',' + (ey + 8) + '" fill="' + c2 + '"/>');
    } else {
      o.push('<ellipse cx="' + (60 - hx + 2) + '" cy="68" rx="9" ry="19" fill="' + c2 + '" transform="rotate(12 ' + (60 - hx) + ' 62)"/>');
      o.push('<ellipse cx="' + (60 + hx - 2) + '" cy="68" rx="9" ry="19" fill="' + c2 + '" transform="rotate(-12 ' + (60 + hx) + ' 62)"/>');
    }
    // head
    o.push('<ellipse cx="60" cy="62" rx="' + hx + '" ry="' + hy + '" fill="' + c1 + '"' + (fur >= 2 ? ' stroke="' + c3 + '" stroke-width="' + (fur * 2) + '" stroke-dasharray="2 3"' : '') + '/>');
    if (a.spots) {
      o.push('<circle cx="' + (60 - hx * .45) + '" cy="48" r="5" fill="' + c2 + '" opacity=".7"/><circle cx="' + (60 + hx * .55) + '" cy="56" r="4" fill="' + c2 + '" opacity=".7"/><circle cx="66" cy="42" r="3" fill="' + c2 + '" opacity=".7"/>');
    }
    o.push('<ellipse cx="60" cy="75" rx="15" ry="10.5" fill="' + (a.muzzle_light ? c3 : c2) + '"/>');
    var er = young ? 5.2 : 3.9;
    o.push('<circle cx="47" cy="58" r="' + er + '" fill="#1d2330"/><circle cx="73" cy="58" r="' + er + '" fill="#1d2330"/>');
    o.push('<circle cx="48.4" cy="56.6" r="1.4" fill="#fff"/><circle cx="74.4" cy="56.6" r="1.4" fill="#fff"/>');
    if (cat) {
      o.push('<polygon points="56,70 64,70 60,75" fill="#c9506b"/>');
      o.push('<path d="M60 75 Q56 80 52 78 M60 75 Q64 80 68 78" fill="none" stroke="#1d2330" stroke-width="1.6" stroke-linecap="round"/>');
      o.push('<path d="M40 72 L24 68 M40 76 L24 78 M80 72 L96 68 M80 76 L96 78" stroke="#1d2330" stroke-width="1.2" stroke-linecap="round"/>');
    } else {
      o.push('<ellipse cx="60" cy="70" rx="6" ry="4.2" fill="#1d2330"/>');
      o.push('<path d="M60 74 L60 78 Q55 83 51 80 M60 78 Q65 83 69 80" fill="none" stroke="#1d2330" stroke-width="1.8" stroke-linecap="round"/>');
    }
    o.push('</svg>');
    return o.join('');
  };
  UI.avatarEl = function (a, px) {
    var d = document.createElement('div'); d.innerHTML = UI.avatarSvg(a, px); return d.firstChild;
  };
  /** Avatar spec derived from add-a-pet inputs (stable hue from the name). */
  UI.avatarFromInputs = function (clean, name) {
    var h = 0, s = String(name || 'x'); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return { species: clean.Type === 2 ? 'cat' : 'dog', hue: h, saturation: 45, size: clean.MaturitySize || 2, fur: clean.FurLength || 1,
      ears: clean.Type === 2 || (clean.MaturitySize || 2) <= 2 ? 'pointy' : 'floppy', tail: 'long', spots: clean.n_colors >= 2,
      muzzle_light: clean.n_colors === 1, age_months: clean.Age };
  };

  /** Age in months -> short human text. */
  UI.ageText = function (m) {
    if (!isFinite(m)) return '';
    if (m < 1) return 'under 1 month';
    if (m < 24) return Math.round(m) + (Math.round(m) === 1 ? ' month' : ' months');
    return (Math.round(m / 12 * 10) / 10) + ' years';
  };

  UI.currencies = ['RM', 'USD', 'SGD', 'GBP', 'EUR'];
  root.PawUI = UI;
})(typeof self !== 'undefined' ? self : this);
