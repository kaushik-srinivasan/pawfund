/*!
 * "Give" page: ranked synthetic pets, SIMULATED checkout, pooled split receipt, ledger, safeguards + abuse test hooks.
 * No real card data is ever read into storage or sent anywhere. MIT License - Copyright (c) 2026 Kaushik Srinivasan.
 */
(function () {
  'use strict';
  var E = PawEngine, UI = PawUI, h = UI.h;
  var model, pets = [], list = [], busy = false;
  var ledger = new E.Ledger(UI.local);
  var server = new E.SimServer(UI.local, Date.now, { bits: E.POW_BITS, velocityMax: 8 });
  var limiter = new E.RateLimiter(5, 10 * 60 * 1000, UI.session, 'pawfund.rl.v1');
  var sgLog = [];

  function $(id) { return document.getElementById(id); }
  function cfg() { var s = UI.settings(); return { cur: s.cur, perDay: s.perDay, namedPct: s.namedPct }; }

  UI.loadData('').then(function (d) {
    model = d.model; pets = d.pets;
    buildList(); bindControls();
    UI.initLang(function () { render(); });
    render();
    var q = new URLSearchParams(location.search);
    if (q.get('demo') === 'abuse') { showAbuse(); if (q.get('autorun') === '1') runAll(); }
    var pid = q.get('pet'), cents = E.parseCents(q.get('amount') || '');
    if (pid && list.some(function (p) { return p.id === pid; })) {
      var okAmt = cents && cents >= 100 && cents <= 50000;
      openCheckout(pid, okAmt ? cents : 500);
      if (q.get('amount') && !okAmt) { // invalid / out-of-range link amount: say so instead of silently using the default
        var note = h('div', { class: 'banner warn small', role: 'status', id: 'amt_note' }, 'The amount in the link ("' + q.get('amount').slice(0, 20) + '") is not valid (allowed 1.00 to 500.00), so the default 5.00 is shown. You can cancel and pick another amount.');
        var hd = $('dlg_body').querySelector('h2'); if (hd && hd.nextSibling) hd.parentNode.insertBefore(note, hd.nextSibling);
      }
    }
  }).catch(function (e) { UI.showError($('list'), String(e && e.message || e)); });

  function buildList() {
    var m = UI.effectiveModel(model);
    list = pets.map(function (p) {
      var vec = m.features.map(function (f) { var v = p.features[f]; return typeof v === 'number' ? v : NaN; });
      var r = E.evalModel(m, vec);
      return { id: p.id, raw: p, need: { pLong: r.pLong, expectedDays: r.expectedDays }, attention: typeof p.views === 'number' ? p.views : E.syntheticViews(p.id) };
    });
  }

  function bindControls() {
    var s = cfg();
    $('named').value = s.namedPct; $('named_v').textContent = s.namedPct + '%';
    $('perday').value = s.perDay;
    $('named').addEventListener('input', function () { var v = Number($('named').value); $('named_v').textContent = v + '%'; UI.saveSettings({ namedPct: v }); render(); });
    $('perday').addEventListener('input', function () {
      var raw = $('perday').value.trim(), v = Number(E.stripThousands(raw));
      if (raw === '' || !isFinite(v) || v <= 0 || v > 100000) { $('e_perday').textContent = 'Enter a daily cost above 0 (max 100,000).'; $('perday').setAttribute('aria-invalid', 'true'); return; }
      $('e_perday').textContent = ''; $('perday').removeAttribute('aria-invalid'); UI.saveSettings({ perDay: v }); render();
    });
    ['q', 'sp', 'sortby'].forEach(function (id) { $(id).addEventListener('input', render); });
    $('reset').addEventListener('click', function () {
      ledger.reset(); server.reset(); limiter.reset(); sgLog = [];
      $('reset_note').textContent = 'Demo reset: ledger, used tokens and rate-limit counters cleared.'; render();
    });
    $('showabuse').addEventListener('click', showAbuse);
  }

  /* ------------------------------------------------------------ render */
  function money(c) { return E.fmtCents(c, cfg().cur); }

  function render() {
    var c = cfg(), perDayCents = Math.round(c.perDay * 100), totals = ledger.totals();
    var rows = E.rankPets(list, totals, perDayCents);
    var q = $('q').value.trim().toLowerCase(), sp = $('sp').value, sort = $('sortby').value;
    rows = rows.filter(function (r) {
      var p = r.pet.raw;
      return (!sp || p.species === sp) && (!q || (p.name + ' ' + p.shelter).toLowerCase().indexOf(q) >= 0);
    });
    if (sort === 'need') rows.sort(function (a, b) { return b.pet.need.pLong - a.pet.need.pLong; });
    else if (sort === 'views') rows.sort(function (a, b) { return a.pet.attention - b.pet.attention; });
    var box = UI.clear($('list'));
    if (!rows.length) box.appendChild(h('p', { class: 'banner info' }, 'No pets match this search.'));
    rows.forEach(function (r, i) { box.appendChild(petCard(r, i, c)); });
    UI.applyI18n(box);

    UI.clear($('kpis')).appendChild(h('div', null,
      h('div', { class: 'kpis' },
        kpi('Gifts (simulated)', E.fmtNum(totals.count)), kpi('Total given', money(totals.cents)),
        kpi('To named pets', money(totals.namedCents)), kpi('Shared pool', money(totals.poolCents)))));
    renderLedger();
    var rl = limiter.check();
    $('sg_live').textContent = 'This session: ' + rl.used + ' of ' + limiter.max + ' gifts used in the last 10 minutes' + (rl.ok ? '.' : '; the limit is reached (retry in ' + Math.ceil(rl.retryMs / 1000) + ' s).');
    var lg = UI.clear($('sg_log'));
    if (sgLog.length) { lg.appendChild(h('b', null, 'Safeguard events this session:')); lg.appendChild(h('ul', null, sgLog.slice(-6).map(function (x) { return h('li', null, x); }))); }
  }
  function kpi(l, v) { return h('div', { class: 'kpi' }, l, h('b', null, v)); }

  function petCard(r, rank, c) {
    var p = r.pet.raw, b = E.band(model, r.pet.need.pLong);
    var funded = r.namedCents + r.poolCents, pct = r.gapCents > 0 ? Math.min(100, Math.round(funded / r.gapCents * 100)) : 100;
    var customId = 'c_' + p.id, errId = 'ce_' + p.id;
    var custom = h('input', { id: customId, type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: 'Other amount', 'aria-label': 'Custom gift amount for ' + p.name, 'aria-describedby': errId });
    var err = h('div', { class: 'err', id: errId, 'aria-live': 'polite' });
    var gifts = [300, 500, 1000].map(function (cents) {
      return h('button', { type: 'button', 'aria-label': 'Give ' + E.fmtCents(cents, c.cur) + ' to ' + p.name, onclick: function () { openCheckout(p.id, cents); } }, E.fmtCents(cents, c.cur).replace('.00', ''));
    });
    return h('article', { class: 'card pet', 'aria-label': p.name },
      h('div', { class: 'top' }, UI.avatarEl(p.avatar, 80),
        h('div', null, h('h3', null, '#' + (rank + 1) + ' ' + p.name),
          h('div', { class: 'small muted' }, p.species + ' \u00B7 ' + UI.ageText(p.features.Age) + ' \u00B7 ' + p.shelter),
          h('div', { class: 'chips' }, h('span', { class: 'chip ' + b.id }, b.label), r.flag ? h('span', { class: 'chip flag' }, 'High need, low attention') : null))),
      h('div', { class: 'small' }, 'Need score ', h('b', null, E.fmtPct(r.pet.need.pLong)), ' \u00B7 expected wait ', h('b', null, E.fmtDays(r.pet.need.expectedDays)),
        ' \u00B7 gap ', h('b', null, money(r.gapCents))),
      h('div', { class: 'bar', role: 'img', 'aria-label': pct + '% of the funding gap covered' }, h('span', { style: 'width:' + pct + '%' })),
      h('div', { class: 'small muted' }, 'Funded ' + money(funded) + ' of ' + money(r.gapCents) + ' (gifts ' + money(r.namedCents) + ' + pool share ' + money(r.poolCents) + '). Remaining ' + money(r.remainingCents) + '.'),
      h('div', { class: 'small muted' }, 'Synthetic listing views this week: ' + r.pet.attention),
      h('details', null, h('summary', null, 'About ' + p.name), h('p', { class: 'small' }, p.description), h('p', { class: 'small muted' }, 'Fictional pet. Fee ' + E.fmtMoney(p.fee_rm || 0, 'RM') + '.')),
      h('div', { class: 'gifts' }, gifts),
      h('div', { class: 'row' }, custom, h('button', { type: 'button', class: 'secondary', onclick: function () {
        var cents = E.parseCents(custom.value);
        if (custom.value.trim() === '') { err.textContent = 'Type an amount, for example 7.50.'; return; }
        if (cents === null) { err.textContent = '"' + custom.value.slice(0, 20) + '" is not a valid amount. Use digits with up to 2 decimals.'; custom.setAttribute('aria-invalid', 'true'); return; }
        if (cents < 100) { err.textContent = 'The minimum gift is 1.00.'; custom.setAttribute('aria-invalid', 'true'); return; }
        if (cents > 50000) { err.textContent = 'The maximum gift in this demo is 500.00.'; custom.setAttribute('aria-invalid', 'true'); return; }
        err.textContent = ''; custom.removeAttribute('aria-invalid'); openCheckout(p.id, cents);
      } }, UI.t('give_btn', 'Give'))), err);
  }

  function renderLedger() {
    var box = UI.clear($('ledger')), all = ledger.all().slice().reverse();
    if (!all.length) { box.appendChild(h('p', { class: 'muted' }, 'No gifts yet. Everything here is stored only in this browser (localStorage) and is removed by "Reset demo".')); return; }
    var t = h('table', { class: 't' }, h('tr', null, ['Time', 'Pet', 'Gift', 'Named pet', 'Pool', 'Split'].map(function (x) { return h('th', null, x); })));
    all.slice(0, 20).forEach(function (r) {
      t.appendChild(h('tr', null, h('td', null, new Date(r.ts).toLocaleTimeString()), h('td', null, r.petName), h('td', null, E.fmtCents(r.cents, r.cur)),
        h('td', null, E.fmtCents(r.namedCents, r.cur)), h('td', null, E.fmtCents(r.poolCents, r.cur)), h('td', null, r.namedPct + '/' + (100 - r.namedPct))));
    });
    box.appendChild(h('div', { class: 'tscroll' }, t));
    if (all.length > 20) box.appendChild(h('p', { class: 'small muted' }, 'Showing the latest 20 of ' + all.length + '.'));
  }

  /* ---------------------------------------------------------- checkout */
  function dlgOpen(d) { if (typeof d.showModal === 'function') { if (!d.open) d.showModal(); } else { d.setAttribute('open', ''); d.classList.add('fallback'); } }
  function dlgClose(d) { if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); }

  function openCheckout(petId, cents) {
    var rec = list.filter(function (p) { return p.id === petId; })[0]; if (!rec) return;
    var p = rec.raw, c = cfg(), split = E.splitGift(cents, c.namedPct), d = $('dlg'), body = UI.clear($('dlg_body'));
    var num = h('input', { id: 'cc_num', type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: '4242 4242 4242 4242', 'aria-describedby': 'cc_help' });
    var exp = h('input', { id: 'cc_exp', type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: 'MM/YY' });
    var cvc = h('input', { id: 'cc_cvc', type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: '123', maxlength: 4 });
    var honey = h('input', { id: 'cc_site', type: 'text', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });
    var errBox = h('div', { id: 'cc_err', role: 'alert', class: 'err' });
    var pow = h('div', { id: 'pow', class: 'small mono', 'aria-live': 'polite' }, 'Proof-of-work: runs when you press Pay (' + E.POW_BITS + ' bits).');
    var pay = h('button', { type: 'submit', id: 'pay' }, UI.t('pay', 'Pay (simulated)') + ' ' + E.fmtCents(cents, c.cur));
    var form = h('form', { novalidate: true, autocomplete: 'off', 'aria-label': 'Simulated checkout' },
      h('div', { class: 'field' }, h('label', { for: 'cc_num' }, 'Test card number'), num, h('div', { class: 'help', id: 'cc_help' }, 'Only the test card 4242 4242 4242 4242 works (any future expiry, any 3-digit CVC). Never enter a real card; nothing is stored or sent.')),
      h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'cc_exp' }, 'Expiry'), exp), h('div', { class: 'field' }, h('label', { for: 'cc_cvc' }, 'CVC'), cvc)),
      h('div', { class: 'hp', 'aria-hidden': 'true' }, h('label', { for: 'cc_site' }, 'Website (leave this empty)'), honey),
      pow, errBox,
      h('div', { class: 'row', style: 'margin-top:10px' }, pay, h('button', { type: 'button', class: 'secondary', id: 'cancel', onclick: function () { if (!busy) dlgClose(d); } }, 'Cancel')));
    body.appendChild(h('h2', { id: 'dlg_h' }, 'Gift to ' + p.name));
    body.appendChild(h('div', { class: 'banner sim' }, 'SIMULATED - no money moves, no processor'));
    body.appendChild(h('p', null, E.fmtCents(cents, c.cur) + ' to ', h('b', null, p.name), ' (' + p.shelter + ')'));
    body.appendChild(h('p', { class: 'small' }, E.fmtCents(cents, c.cur) + ' = ' + E.fmtCents(split.named, c.cur) + ' (' + split.namedPct + '%) to ' + p.name + ' + ' + E.fmtCents(split.pool, c.cur) + ' (' + (100 - split.namedPct) + '%) to the shared pool.'));
    body.appendChild(form);
    form.addEventListener('submit', function (e) { e.preventDefault(); submit(rec, cents, { num: num, exp: exp, cvc: cvc, honey: honey, err: errBox, pow: pow, pay: pay, form: form }); });
    dlgOpen(d);
    num.focus();
  }

  function logBlock(msg) { sgLog.push(new Date().toLocaleTimeString() + ' - ' + msg); }

  function submit(rec, cents, f) {
    if (busy) return;                                   // double-click / double-submit guard
    f.err.textContent = '';
    var card = E.checkTestCard(f.num.value, f.exp.value, f.cvc.value);
    if (!card.ok) { f.err.textContent = card.message; ({ number: f.num, expiry: f.exp, cvc: f.cvc })[card.field].focus(); return; }
    busy = true; f.pay.disabled = true; f.pay.textContent = 'Working...';
    var honeyVal = f.honey.value;
    // card fields are cleared immediately: they are never kept, logged or sent
    f.num.value = ''; f.exp.value = ''; f.cvc.value = '';
    var ch = server.issue(rec.id, cents), t0 = Date.now();
    f.pow.textContent = 'Proof-of-work: solving (need ' + E.POW_BITS + ' zero bits)... challenge ' + ch;
    E.solvePow(ch, E.POW_BITS, function (n) { f.pow.textContent = 'Proof-of-work: ' + E.fmtNum(n) + ' hashes tried...'; }).then(function (sol) {
      f.pow.textContent = 'Proof-of-work done: ' + E.fmtNum(sol.tries) + ' hashes in ' + (Date.now() - t0) + ' ms. token ...#' + sol.nonce + ' sha256 ' + sol.hash.slice(0, 20) + '... (' + E.leadingZeroBits(sol.hash) + ' leading zero bits)';
      return server.submit({ petId: rec.id, cents: cents, token: sol.token, honeypot: honeyVal }, limiter).then(function (res) { return { res: res, sol: sol, ch: ch }; });
    }).then(function (o) {
      busy = false;
      if (!o.res.ok) {
        logBlock(o.res.code + ' - ' + o.res.message);
        f.err.textContent = o.res.message; f.pay.disabled = false; f.pay.textContent = UI.t('pay', 'Pay (simulated)') + ' ' + E.fmtCents(cents, cfg().cur);
        render(); return;
      }
      var c = cfg();
      var g = ledger.add({ petId: rec.id, petName: rec.raw.name, cents: cents, namedPct: c.namedPct, cur: c.cur, tokenHash: o.res.tokenHash });
      render(); showReceipt(rec, g, o.sol, o.ch);
    }, function (e) { busy = false; f.err.textContent = 'Something went wrong: ' + (e && e.message || e); f.pay.disabled = false; });
  }

  function showReceipt(rec, g, sol, ch) {
    var body = UI.clear($('dlg_body')), c = cfg(), cur = g.cur;
    var rows = E.rankPets(list, ledger.totals(), Math.round(c.perDay * 100)).filter(function (r) { return r.poolCents > 0; })
      .sort(function (a, b) { return b.poolCents - a.poolCents; }).slice(0, 3);
    body.appendChild(h('h2', { id: 'dlg_h' }, UI.t('receipt', 'Receipt (simulated)')));
    body.appendChild(h('div', { class: 'banner sim' }, 'SIMULATED - no money moved. Not a tax receipt.'));
    body.appendChild(h('div', { class: 'banner good', role: 'status' }, 'Thank you! Your simulated gift was accepted.'));
    body.appendChild(h('dl', { class: 'receipt' },
      h('dt', null, 'Receipt id'), h('dd', null, g.id),
      h('dt', null, 'Time'), h('dd', null, new Date(g.ts).toLocaleString()),
      h('dt', null, 'Gift'), h('dd', null, E.fmtCents(g.cents, cur) + ' to ' + g.petName),
      h('dt', null, 'How it was split (' + g.namedPct + '% / ' + (100 - g.namedPct) + '%)'),
      h('dd', null, E.fmtCents(g.cents, cur) + ' x ' + g.namedPct + '% = ' + E.fmtCents(g.namedCents, cur) + ' to ' + g.petName,
        h('br'), E.fmtCents(g.cents, cur) + ' - ' + E.fmtCents(g.namedCents, cur) + ' = ' + E.fmtCents(g.poolCents, cur) + ' to the shared pool',
        h('br'), E.fmtCents(g.namedCents, cur) + ' + ' + E.fmtCents(g.poolCents, cur) + ' = ' + E.fmtCents(g.cents, cur) + ' (checks to the cent)'),
      h('dt', null, 'Shared pool right now: ' + E.fmtCents(ledger.totals().poolCents, cur) + ', shared among high-need, low-attention pets by remaining need'),
      h('dd', null, rows.length ? rows.map(function (r) { return r.pet.raw.name + ' ' + E.fmtCents(r.poolCents, cur); }).join(', ') : 'No pet currently qualifies (pool waits).'),
      h('dt', null, 'Anti-abuse token'), h('dd', { class: 'mono' }, 'sha256 ' + g.tokenHash.slice(0, 24) + '... (' + E.fmtNum(sol.tries) + ' hashes)')));
    body.appendChild(h('div', { class: 'row' },
      h('button', { type: 'button', id: 'done', onclick: function () { dlgClose($('dlg')); } }, 'Done'),
      h('button', { type: 'button', class: 'secondary', onclick: function () { dlgClose($('dlg')); location.hash = '#list'; } }, 'Give to another pet')));
    $('done').focus();
  }

  /* ------------------------------------------------------- abuse tests */
  function showAbuse() {
    var box = $('abuse'); if (!box.hidden) return; box.hidden = false;
    var btns = UI.clear($('abuse_btns'));
    SCENARIOS.forEach(function (s, i) { btns.appendChild(h('button', { type: 'button', class: 'secondary', id: 'ab_' + i, onclick: function () { runOne(i); } }, s.name)); });
    btns.appendChild(h('button', { type: 'button', id: 'ab_all', onclick: runAll }, 'Run all'));
    UI.clear($('abuse_out')).appendChild(h('div', { class: 'tscroll' }, h('table', { class: 't', id: 'ab_tbl' }, h('tr', null, ['Attack', 'Expected', 'Result', 'Safeguard message'].map(function (x) { return h('th', null, x); })))));
    box.scrollIntoView && box.scrollIntoView({ block: 'nearest' });
  }

  function sandbox(bits) {
    var now = Date.now, srv = new E.SimServer(E.memStore(), now, { bits: bits || E.POW_BITS, velocityMax: 8 });
    return { srv: srv, rl: new E.RateLimiter(5, 600000, E.memStore(), 'sb', now) };
  }
  function good(sb, petId, cents) { var ch = sb.srv.issue(petId, cents); return E.solvePow(ch, sb.srv.bits).then(function (s) { return { ch: ch, sol: s }; }); }
  function summarize(rs) { return rs.map(function (r) { return r.ok ? 'accepted' : r.code; }); }

  var SCENARIOS = [
    { name: 'Bot burst (8 gifts)', expect: '5 accepted then rate_limit x3', run: function () {
        var sb = sandbox(), out = [], p = Promise.resolve();
        for (var i = 0; i < 8; i++) (function () { p = p.then(function () { return good(sb, 'fic-01', 100).then(function (g) { return sb.srv.submit({ petId: 'fic-01', cents: 100, token: g.sol.token, honeypot: '' }, sb.rl); }); }).then(function (r) { out.push(r); }); })();
        return p.then(function () { var s = summarize(out); return { ok: s.slice(0, 5).every(function (x) { return x === 'accepted'; }) && s.slice(5).every(function (x) { return x === 'rate_limit'; }), got: s.join(', '), msg: out[7].message }; });
      } },
    { name: 'Honeypot filled', expect: 'honeypot', run: function () {
        var sb = sandbox(); return good(sb, 'fic-02', 500).then(function (g) { return sb.srv.submit({ petId: 'fic-02', cents: 500, token: g.sol.token, honeypot: 'http://spam.example' }, sb.rl); })
          .then(function (r) { return { ok: r.code === 'honeypot', got: r.code, msg: r.message }; }); } },
    { name: 'No / forged proof-of-work', expect: 'pow_invalid', run: function () {
        var sb = sandbox(), ch = sb.srv.issue('fic-03', 500), n = 0;
        function find() { return E.sha256Hex(ch + '#' + n).then(function (hx) { if (E.leadingZeroBits(hx) < sb.srv.bits) return ch + '#' + n; n++; return find(); }); }
        return find().then(function (tok) { return sb.srv.submit({ petId: 'fic-03', cents: 500, token: tok, honeypot: '' }, sb.rl); })
          .then(function (r) { return { ok: r.code === 'pow_invalid', got: r.code, msg: r.message }; }); } },
    { name: 'Replay a used token', expect: 'accepted, then pow_replay', run: function () {
        var sb = sandbox(); return good(sb, 'fic-04', 500).then(function (g) { var req = { petId: 'fic-04', cents: 500, token: g.sol.token, honeypot: '' };
          return sb.srv.submit(req, sb.rl).then(function (a) { return sb.srv.submit(req, sb.rl).then(function (b) { return { ok: a.ok && b.code === 'pow_replay', got: (a.ok ? 'accepted' : a.code) + ', ' + b.code, msg: b.message }; }); }); }); } },
    { name: 'Velocity: pet hammered by other sessions', expect: 'velocity', run: function () {
        var sb = sandbox(); sb.srv.seedVelocity('fic-05', 8);
        return good(sb, 'fic-05', 500).then(function (g) { return sb.srv.submit({ petId: 'fic-05', cents: 500, token: g.sol.token, honeypot: '' }, sb.rl); })
          .then(function (r) { return { ok: r.code === 'velocity', got: r.code + ' (8 gifts seeded as other sessions)', msg: r.message }; }); } },
    { name: 'Token reused for another pet', expect: 'pow_mismatch', run: function () {
        var sb = sandbox(); return good(sb, 'fic-06', 500).then(function (g) { return sb.srv.submit({ petId: 'fic-07', cents: 500, token: g.sol.token, honeypot: '' }, sb.rl); })
          .then(function (r) { return { ok: r.code === 'pow_mismatch', got: r.code, msg: r.message }; }); } },
    { name: 'Bad amounts (0, -5, 99999)', expect: 'amount x3', run: function () {
        var sb = sandbox(); return Promise.all([0, -500, 9999900].map(function (c) { return sb.srv.submit({ petId: 'fic-08', cents: c, token: 'x#1', honeypot: '' }, sb.rl); }))
          .then(function (rs) { return { ok: rs.every(function (r) { return r.code === 'amount'; }), got: summarize(rs).join(', '), msg: rs[0].message }; }); } }
  ];

  function runOne(i) {
    var s = SCENARIOS[i], tbl = $('ab_tbl'), tr = h('tr', null, h('td', null, s.name), h('td', null, s.expect), h('td', null, 'running...'), h('td', null, ''));
    tbl.appendChild(tr);
    return s.run().then(function (r) {
      tr.children[2].appendChild(h('span', { class: r.ok ? 'ok' : 'no' }, (r.ok ? 'BLOCKED as expected: ' : 'UNEXPECTED: ') + r.got));
      tr.children[2].removeChild(tr.children[2].firstChild); tr.children[3].textContent = r.msg || '';
      logBlock('test hook "' + s.name + '": ' + (r.ok ? 'blocked as expected' : 'UNEXPECTED'));
      return r.ok;
    }, function (e) { tr.children[2].textContent = 'error ' + (e && e.message); return false; });
  }
  function runAll() {
    var p = Promise.resolve(), n = 0;
    SCENARIOS.forEach(function (s, i) { p = p.then(function () { return runOne(i); }).then(function (ok) { if (ok) n++; }); });
    return p.then(function () { $('abuse_out').appendChild(h('p', { class: n === SCENARIOS.length ? 'ok' : 'no', id: 'ab_summary', role: 'status' }, n + ' of ' + SCENARIOS.length + ' attacks blocked as expected.')); render(); });
  }
  window.PawAbuse = { runAll: runAll, scenarios: SCENARIOS };
})();
