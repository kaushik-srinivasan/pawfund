/*!
 * "Add a pet" page: form generated from model.ui, live need score, funding gap, what-ifs, blurb, share card.
 * MIT License - Copyright (c) 2026 Kaushik Srinivasan. See ../LICENSE.
 */
(function () {
  'use strict';
  var E = PawEngine, UI = PawUI, h = UI.h;
  var model = null, pets = [], timer = null, lastCard = null, photoNote = '';

  var GROUPS = [
    ['The animal', ['Type', 'Age', 'Gender', 'MaturitySize', 'FurLength', 'mixed_breed', 'n_colors']],
    ['Health and care', ['Vaccinated', 'Dewormed', 'Sterilized', 'Health']],
    ['The listing', ['Quantity', 'Fee', 'PhotoAmt', 'VideoAmt', 'rescuer_listings']]
  ];
  var SAMPLE_DESC = 'A gentle, friendly animal who loves attention and is good with children. Already settled in foster care, eats well and is learning house manners. Looking for a patient, loving family.';

  function $(id) { return document.getElementById(id); }
  function el(name) { return $('f_' + name); }

  UI.loadData('').then(function (d) {
    model = d.model; pets = d.pets;
    buildForm(); bindAssumptions(); renderAbout();
    UI.initLang(function () { buildForm(); render(); });
    $('petform').addEventListener('input', schedule);
    $('petform').addEventListener('change', schedule);
    $('petform').addEventListener('submit', function (e) { e.preventDefault(); render(); });
    render();
  }).catch(function (e) { UI.showError($('results'), String(e && e.message || e)); });

  function schedule() { clearTimeout(timer); timer = setTimeout(render, 120); }

  /* ------------------------------------------------------------- form */
  function fieldFor(u) {
    var id = 'f_' + u.name, hid = 'h_' + u.name, eid = 'e_' + u.name, ctl;
    if (u.kind === 'select') {
      ctl = h('select', { id: id, name: u.name, 'aria-describedby': hid + ' ' + eid },
        (u.options || []).map(function (o) { return h('option', { value: o[0] }, o[1]); }));
      ctl.value = u.default;
    } else {
      ctl = h('input', { id: id, name: u.name, type: 'text', inputmode: 'decimal', autocomplete: 'off', value: u.default, 'aria-describedby': hid + ' ' + eid });
    }
    var help = (u.help || '') + (u.kind === 'number' && isFinite(u.min) && isFinite(u.max) ? ' (' + u.min + ' to ' + E.fmtNum(u.max) + ')' : '');
    return h('div', { class: 'field' }, h('label', { for: id }, u.label || u.name), ctl,
      h('div', { class: 'help', id: hid }, help), h('div', { class: 'err', id: eid, 'aria-live': 'polite' }));
  }

  function buildForm() {
    var keep = {}; // preserve current values across language rebuilds
    (model.ui || []).forEach(function (u) { if (el(u.name)) keep[u.name] = el(u.name).value; });
    var keepDesc = $('desc') ? $('desc').value : SAMPLE_DESC, keepName = $('petname') ? $('petname').value : '';
    var box = UI.clear($('fields')), byName = {}, used = {};
    (model.ui || []).forEach(function (u) { if (!u.derive) byName[u.name] = u; });
    GROUPS.forEach(function (g) {
      var fs = h('fieldset', null, h('legend', null, g[0]));
      g[1].forEach(function (n) { if (byName[n]) { fs.appendChild(fieldFor(byName[n])); used[n] = 1; } });
      if (fs.children.length > 1) box.appendChild(fs);
    });
    var rest = Object.keys(byName).filter(function (n) { return !used[n]; });
    if (rest.length) { var fo = h('fieldset', null, h('legend', null, 'Other')); rest.forEach(function (n) { fo.appendChild(fieldFor(byName[n])); }); box.appendChild(fo); }
    // text + name + optional photo
    box.appendChild(h('fieldset', null, h('legend', null, 'Name, description and photo'),
      h('div', { class: 'field' }, h('label', { for: 'petname', 'data-i18n': 'pet_name' }, UI.t('pet_name', 'Pet name (optional)')),
        h('input', { id: 'petname', type: 'text', autocomplete: 'off', maxlength: 60, value: keepName })),
      h('div', { class: 'field' }, h('label', { for: 'desc', 'data-i18n': 'description' }, UI.t('description', 'Description (optional)')),
        h('textarea', { id: 'desc', 'aria-describedby': 'desc_help' }, keepDesc),
        h('div', { class: 'help', id: 'desc_help' }, 'Length and word count are measured in your browser and fed to the model (the text itself is never uploaded). Any language works; the model only uses its length.'),
        h('div', { id: 'desc_stats', class: 'help', 'aria-live': 'polite' })),
      h('div', { class: 'field' }, h('label', { for: 'photo' }, 'Photo (optional, not needed)'),
        h('input', { id: 'photo', type: 'file', accept: 'image/*' }),
        h('div', { class: 'help' }, 'Stays in this browser tab, is never uploaded, and is not used by the model - it only decorates the share card.'))));
    Object.keys(keep).forEach(function (n) { if (el(n)) el(n).value = keep[n]; });
    $('photo').addEventListener('change', onPhoto);
    UI.applyI18n(box);
  }

  var photoImg = null;
  function onPhoto() {
    var f = $('photo').files && $('photo').files[0];
    photoImg = null; photoNote = '';
    if (!f) return schedule();
    if (!/^image\//.test(f.type) || f.size > 12 * 1024 * 1024) { photoImg = null; $('photo').value = ''; setNote('Please choose an image under 12 MB.'); return; }
    var url = URL.createObjectURL(f), im = new Image();
    im.onload = function () { photoImg = im; URL.revokeObjectURL(url); schedule(); };
    im.onerror = function () { URL.revokeObjectURL(url); photoImg = null; setNote('That file is not a readable image.'); };
    im.src = url;
  }
  function setNote(msg) { photoNote = msg || ''; schedule(); } // kept in a variable: render() rewrites #desc_stats and used to wipe the photo message after ~120 ms

  function readInputs() { var o = {}; (model.ui || []).forEach(function (u) { if (!u.derive && el(u.name)) o[u.name] = el(u.name).value; }); return o; }

  /* ------------------------------------------------------ assumptions */
  function bindAssumptions() {
    var s = UI.settings(), cs = $('cur');
    UI.currencies.forEach(function (c) { cs.appendChild(h('option', { value: c }, c)); });
    cs.value = s.cur; $('perday').value = s.perDay;
    cs.addEventListener('change', function () { UI.saveSettings({ cur: cs.value }); render(); });
    $('perday').addEventListener('input', function () {
      var v = Number(E.stripThousands($('perday').value.trim()));
      var err = $('e_perday');
      if ($('perday').value.trim() === '' || !isFinite(v) || v < 0 || v > 100000) { err.textContent = 'Enter a daily cost between 0 and 100,000.'; $('perday').setAttribute('aria-invalid', 'true'); }
      else { err.textContent = ''; $('perday').removeAttribute('aria-invalid'); UI.saveSettings({ perDay: v }); }
      schedule();
    });
  }
  function perDay() { var v = Number(E.stripThousands(String($('perday').value).trim())); return $('perday').value.trim() !== '' && isFinite(v) && v >= 0 && v <= 100000 ? v : null; }

  /* ----------------------------------------------------------- render */
  function clearErrors() {
    (model.ui || []).forEach(function (u) { var e = $('e_' + u.name); if (e) e.textContent = ''; if (el(u.name)) el(u.name).removeAttribute('aria-invalid'); });
  }

  function render() {
    var out = UI.clear($('results')), m = UI.effectiveModel(model), cur = $('cur').value, pd = perDay();
    var text = $('desc').value, inputs = readInputs();
    clearErrors();
    var ts = E.textStats(text);
    $('desc_stats').textContent = ts.len ? E.fmtNum(ts.len) + ' characters, ' + E.fmtNum(ts.words) + ' words' : 'No description: the model will see an empty description (it tends to read as a weaker listing).';
    if (photoNote) $('desc_stats').textContent += ' Photo: ' + photoNote;
    var p = E.predict(m, inputs, text);
    if (!p.ok) {
      var keys = Object.keys(p.errors), first = null;
      keys.forEach(function (k) { var e = $('e_' + k); if (e) e.textContent = p.errors[k]; if (el(k)) { el(k).setAttribute('aria-invalid', 'true'); if (!first) first = el(k); } });
      var allBlank = keys.length >= (model.ui.filter(function (u) { return !u.derive; }).length);
      out.appendChild(h('div', { class: 'banner ' + (allBlank ? 'info' : 'warn'), role: 'status' },
        allBlank ? 'The form is empty. Fill in the details on the left (or press "Reset form") and the need score appears here.'
          : 'Fix ' + keys.length + ' highlighted field' + (keys.length > 1 ? 's' : '') + ' to see results: ' + keys.map(function (k) { return (m.ui.filter(function (u) { return u.name === k; })[0] || {}).label || k; }).join(', ') + '.'));
      return;
    }
    var r = p.result, b = E.band(m, r.pLong), days = r.expectedDays;
    var gap = pd === null ? null : E.fundingGap(days, pd);
    var name = $('petname').value.trim();
    var species = r.clean.Type === 2 ? 'cat' : 'dog';

    if (p.warnings.length) out.appendChild(h('div', { class: 'banner warn', role: 'status' }, h('b', null, 'Heads up: '), p.warnings.join(' ')));

    // need score
    out.appendChild(h('div', { class: 'card' },
      h('h2', { 'data-i18n': 'need_score' }, UI.t('need_score', 'Need score')),
      h('div', { style: 'display:flex;gap:14px;align-items:center;flex-wrap:wrap' },
        h('div', { class: 'big', 'aria-label': 'Need score ' + E.fmtPct(r.pLong) }, E.fmtPct(r.pLong)),
        h('div', null, h('span', { class: 'chip ' + b.id }, b.label), h('div', { class: 'small muted' }, UI.t('need_sub', 'Estimated chance this listing waits 100+ days')))),
      h('div', { class: 'bar' + (r.pLong >= 0.3 ? ' warnbar' : ''), role: 'img', 'aria-label': 'Need bar ' + E.fmtPct(r.pLong) }, h('span', { style: 'width:' + Math.round(r.pLong * 100) + '%' })),
      h('p', null, b.text),
      probBars(m, r.probs),
      h('p', { class: 'small muted' }, 'The percentage passes through an isotonic calibration step fitted on historical listings. Read it as an estimate for listings like this one, not a prediction for one animal.')));

    // care days + gap
    out.appendChild(h('div', { class: 'card' },
      h('h2', null, UI.t('funding_gap', 'Funding gap')),
      h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, 'Expected wait', h('b', null, E.fmtDays(days))),
        h('div', { class: 'kpi' }, 'Care cost per day', h('b', null, pd === null ? 'set below' : E.fmtMoney(pd, cur))),
        h('div', { class: 'kpi' }, UI.t('funding_gap', 'Funding gap'), h('b', null, gap === null ? '-' : E.fmtMoney(gap, cur)))),
      h('p', { class: 'small' }, gap === null ? 'Enter a daily care cost in "Funding assumptions" to see the gap.' :
        E.fmtDays(days) + ' x ' + E.fmtMoney(pd, cur) + ' per day = ' + E.fmtMoney(gap, cur) + '.'),
      h('p', { class: 'small muted' }, h('b', null, UI.t('assumption', 'ASSUMPTION') + ': '), 'the cost per day and the days-per-speed-class table (see "About the model") are editable assumptions, not measured data. Expected wait = sum of class probability x days for that class.')));

    // what-if
    var w = E.whatIf(m, r.vector, 3);
    var fx = h('div', { class: 'card' }, h('h2', { 'data-i18n': 'fixes' }, UI.t('fixes', 'Top profile fixes (model association, not causal)')));
    if (!w.fixes.length) fx.appendChild(h('p', null, 'No single change on our list lowers the score for this profile - it already has these in place.'));
    w.fixes.forEach(function (f, i) {
      fx.appendChild(h('div', { class: 'fix' },
        h('b', null, (i + 1) + '. ' + f.label), h('div', { class: 'small' }, f.text),
        h('div', null, 'Need score ', E.fmtPct(r.pLong), ' \u2192 ', h('b', null, E.fmtPct(f.pLong)), ' ', h('span', { class: 'delta-good' }, '(' + (f.dPLong * 100).toFixed(1) + ' pts)'),
          '; expected wait ', h('span', { class: 'delta-good' }, E.fmtNum(f.dDays, 1) + ' days'),
          pd === null ? '' : [' (', h('span', { class: 'delta-good' }, E.fmtMoney(f.dDays * pd, cur)), ' care cost)'])));
    });
    fx.appendChild(h('p', { class: 'small muted' }, (model.meta && model.meta.whatif_note) || 'These re-score the model with one input changed. They show what the model has learned from past listings; they do not prove the change will cause faster adoption.'));
    out.appendChild(fx);

    // blurb + ladder
    var blurb = E.campaignBlurb({ name: name, species: species, ageMonths: r.clean.Age, days: days, gap: gap || 0, cur: cur, perDay: pd || 0 });
    var ladder = pd === null ? [] : E.giftLadder(pd, gap);
    var ta = h('textarea', { class: 'copybox', id: 'blurb', 'aria-label': 'Campaign text' }, blurb);
    out.appendChild(h('div', { class: 'card' },
      h('h2', { 'data-i18n': 'campaign' }, UI.t('campaign', 'Campaign text')),
      h('p', { class: 'small muted' }, 'Filled from a template using the numbers above (no AI text generator involved). Edit freely.'),
      ta, h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { type: 'button', class: 'secondary', onclick: function () { copy(ta); } }, UI.t('copy', 'Copy text')), h('span', { id: 'copy_note', class: 'small muted', role: 'status' })),
      h('h3', null, 'Suggested gift ladder'),
      ladder.length ? h('div', { class: 'chips' }, ladder.map(function (g) { return h('span', { class: 'chip' }, E.fmtMoney(g.amount, cur) + ' = ' + (g.days ? E.fmtNum(g.days, 1) : '0') + ' day' + (g.days === 1 ? '' : 's') + ' of care'); })) : h('p', { class: 'small' }, 'Set a daily care cost to see a ladder.')));

    // share card
    var canvas = h('canvas', { class: 'share', width: 1080, height: 1080, role: 'img', 'aria-label': 'Share card preview' });
    lastCard = { name: name, species: species, r: r, band: b, gap: gap, cur: cur, pd: pd, days: days, avatar: UI.avatarFromInputs(r.clean, name) };
    out.appendChild(h('div', { class: 'card' }, h('h2', { 'data-i18n': 'share_card' }, UI.t('share_card', 'Share card')), canvas,
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { type: 'button', onclick: downloadCard }, UI.t('download_png', 'Download PNG')),
        h('a', { class: 'btn secondary', href: 'give.html' }, 'See how gifts are pooled'))));
    drawCard(canvas, lastCard);
    UI.applyI18n(out);
  }

  function probBars(m, probs) {
    var g = h('div', { class: 'probs', role: 'group', 'aria-label': 'How long similar listings waited' });
    probs.forEach(function (pr, i) {
      var c = m.classes[i] || { label: 'class ' + i };
      g.appendChild(h('span', null, c.label)); g.appendChild(h('div', { class: 'bar' }, h('span', { style: 'width:' + Math.round(pr * 100) + '%' }))); g.appendChild(h('span', null, E.fmtPct(pr)));
    });
    return g;
  }

  function copy(ta) {
    ta.select();
    var done = function () { var n = $('copy_note'); if (n) n.textContent = 'Copied.'; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(done, function () { document.execCommand('copy'); done(); });
    else { try { document.execCommand('copy'); } catch (e) { /* ignore */ } done(); }
  }

  /* ------------------------------------------------------- share card */
  function wrap(ctx, text, x, y, maxW, lh, maxLines) {
    var words = String(text).split(/\s+/), line = '', n = 0;
    for (var i = 0; i < words.length; i++) {
      var t = line ? line + ' ' + words[i] : words[i];
      if (ctx.measureText(t).width > maxW && line) { ctx.fillText(line, x, y); y += lh; line = words[i]; if (++n >= maxLines) return y; }
      else line = t;
    }
    if (line) { ctx.fillText(line, x, y); y += lh; }
    return y;
  }
  function drawCard(canvas, c) {
    var ctx = canvas.getContext('2d'), W = 1080, H = 1080;
    var g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#e2f3f0'); g.addColorStop(1, '#fff1e4');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff'; roundRect(ctx, 50, 50, W - 100, H - 100, 36); ctx.fill();
    ctx.fillStyle = '#0b6e64'; ctx.font = '700 40px system-ui, sans-serif'; ctx.fillText('PawFund demo - fictional example', 90, 120);
    var nm = c.name || 'This pet';
    ctx.fillStyle = '#1d2330'; ctx.font = '800 76px system-ui, sans-serif'; wrap(ctx, 'Help ' + nm + ' find a home', 90, 215, 900, 84, 2);
    ctx.font = '400 34px system-ui, sans-serif'; ctx.fillStyle = '#566075';
    ctx.fillText(c.species + ' \u00B7 ' + UI.ageText(c.r.clean.Age), 90, 360);
    ctx.fillStyle = '#1d2330'; ctx.font = '800 150px system-ui, sans-serif'; ctx.fillText(E.fmtPct(c.r.pLong), 90, 560);
    ctx.font = '600 34px system-ui, sans-serif'; ctx.fillStyle = '#566075'; ctx.fillText('need score - ' + c.band.label.toLowerCase(), 90, 610);
    ctx.fillStyle = '#1d2330'; ctx.font = '700 44px system-ui, sans-serif';
    ctx.fillText('~' + E.fmtNum(c.days) + ' days of care' + (c.gap === null ? '' : ' = ' + E.fmtMoney(c.gap, c.cur)), 90, 720);
    ctx.font = '400 34px system-ui, sans-serif'; ctx.fillStyle = '#566075';
    wrap(ctx, c.pd === null ? 'Every day of care counts.' : E.fmtMoney(c.pd, c.cur) + ' covers one day of care. Every small gift helps.', 90, 780, 900, 44, 2);
    ctx.fillStyle = '#566075'; ctx.font = '400 26px system-ui, sans-serif';
    wrap(ctx, 'Model estimate for listings like this one (association, not causal). Demo: fictional data, simulated payments.', 90, 960, 900, 34, 2);
    var done = function () { /* nothing */ };
    if (photoImg) {
      ctx.save(); ctx.beginPath(); ctx.arc(820, 420, 160, 0, Math.PI * 2); ctx.clip();
      var s = Math.max(320 / photoImg.width, 320 / photoImg.height), pw = photoImg.width * s, ph = photoImg.height * s;
      ctx.drawImage(photoImg, 820 - pw / 2, 420 - ph / 2, pw, ph); ctx.restore(); return done;
    }
    var im = new Image();
    im.onload = function () { ctx.drawImage(im, 660, 260, 320, 320); };
    im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(UI.avatarSvg(c.avatar, 320));
    return done;
  }
  function roundRect(ctx, x, y, w, hh, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + hh, r); ctx.arcTo(x + w, y + hh, x, y + hh, r);
    ctx.arcTo(x, y + hh, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function downloadCard() {
    var cv = document.querySelector('canvas.share'); if (!cv) return;
    cv.toBlob(function (blob) {
      if (!blob) { setNote('Could not create the PNG in this browser.'); return; }
      var a = h('a', { href: URL.createObjectURL(blob), download: 'pawfund-share-card.png' });
      document.body.appendChild(a); a.click(); document.body.removeChild(a); setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    }, 'image/png');
  }

  /* ------------------------------------------------------ edge cases */
  function setAll(patch, desc, name) {
    (model.ui || []).forEach(function (u) { if (!u.derive && el(u.name)) el(u.name).value = Object.prototype.hasOwnProperty.call(patch, u.name) ? patch[u.name] : u.default; });
    if (desc !== undefined) $('desc').value = desc;
    if (name !== undefined) $('petname').value = name;
    render();
  }
  window.PawEdge = {
    reset: function () { setAll({}, SAMPLE_DESC, ''); },
    empty: function () { var p = {}; (model.ui || []).forEach(function (u) { p[u.name] = ''; }); setAll(p, '', ''); },
    age0: function () { setAll({ Age: 0 }); },
    age240: function () { setAll({ Age: 240 }); },
    hugeFee: function () { setAll({ Fee: 99999999 }); },
    badNumber: function () { setAll({ Age: 'abc', Fee: '-5', Quantity: '1.5.2' }); },
    longText: function () { setAll({}, 'Anak kucing ini sangat manja dan suka bermain. '.repeat(400)); },
    nonEnglish: function () { setAll({}, 'Anak anjing ini sangat mesra dan sudah divaksin. \u0B87\u0BA8\u0BCD\u0BA4 \u0BA8\u0BBE\u0BAF\u0BCD\u0B95\u0BCD\u0B95\u0BC1\u0B9F\u0BCD\u0B9F\u0BBF \u0BAE\u0BBF\u0B95\u0BB5\u0BC1\u0BAE\u0BCD \u0BA8\u0B9F\u0BCD\u0BAA\u0BBE\u0BA9\u0BA4\u0BC1. \u8FD9\u53EA\u5C0F\u72D7\u975E\u5E38\u53CB\u597D\u3002', 'Si Comel'); }
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-edge]');
    if (b && window.PawEdge[b.getAttribute('data-edge')] && model) window.PawEdge[b.getAttribute('data-edge')]();
  });

  /* ------------------------------------------------------- about panel */
  function renderAbout() {
    var box = $('about'), cd = UI.clear($('classdays'));
    var s = UI.settings(), tb = h('table', { class: 't' }, h('tr', null, h('th', null, 'Adoption speed class'), h('th', null, 'Assumed days (editable)')));
    (model.classes || []).forEach(function (c, i) {
      var inp = h('input', { type: 'text', inputmode: 'decimal', value: s.classDays && s.classDays[i] != null ? s.classDays[i] : c.days, 'aria-label': 'Days for ' + c.label, style: 'max-width:110px', id: 'cd_' + i });
      inp.addEventListener('input', function () {
        var arr = model.classes.map(function (cc, k) { var v = Number($('cd_' + k).value); return isFinite(v) && v >= 0 && v <= 1000 && $('cd_' + k).value.trim() !== '' ? v : cc.days; });
        UI.saveSettings({ classDays: arr }); schedule();
      });
      tb.appendChild(h('tr', null, h('td', null, c.label), h('td', null, inp)));
    });
    cd.appendChild(tb);
    $('resetdays').onclick = function () { UI.saveSettings({ classDays: null }); renderAbout(); schedule(); };
    var meta = model.meta || {};
    $('modelmeta').textContent = 'Model v' + (meta.version || '?') + ', ' + (model.trees || []).length + ' decision trees, trained on ' + E.fmtNum(meta.n_train) + ' listings (parameters only; no data is shipped). Size of model.json is shown on the weights list in the README.';
  }
})();
