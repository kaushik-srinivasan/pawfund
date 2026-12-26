/*!
 * Plain-node tests for engine.js (no dependencies).  Run:  node tests/engine.test.js
 * MIT License - Copyright (c) 2026 Kaushik Srinivasan.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const E = require('../engine.js');

const model = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'model.json'), 'utf8'));
const petsDoc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'pets.json'), 'utf8'));
const pets = petsDoc.pets;
let passed = 0;
const pending = [];
function test(name, fn) {
  pending.push(Promise.resolve().then(fn).then(() => { passed++; console.log('ok   - ' + name); },
    (e) => { console.log('FAIL - ' + name + '\n       ' + (e && e.message)); process.exitCode = 1; }));
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' got ' + a + ' expected ' + b);
const defaults = () => { const o = {}; model.ui.forEach(u => { o[u.name] = u.default; }); return o; };
const FIX = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'model', 'parity_fixture.json'), 'utf8')); } catch (e) { return null; } })();

/* ---------------------------------------------------------- tree / model */
test('model.json has the expected schema', () => {
  assert.ok(Array.isArray(model.features) && model.features.length > 0);
  assert.strictEqual(model.num_class, 5);
  assert.strictEqual(model.init.length, 5);
  assert.ok(model.trees.length > 0);
  model.trees.forEach(t => { assert.strictEqual(t.f.length, t.l.length); assert.strictEqual(t.f.length, t.v.length); });
  model.ui.forEach(u => assert.ok(model.features.includes(u.name), u.name));
});

test('tree eval: hand-built tree, <= goes left, leaf returns v', () => {
  const t = { cls: 0, f: [0, -1, -1], t: [5, 0, 0], l: [1, -1, -1], r: [2, -1, -1], v: [0, 10, 20] };
  assert.strictEqual(E.evalTree(t, [5]), 10);
  assert.strictEqual(E.evalTree(t, [5.0001]), 20);
  assert.strictEqual(E.evalTree(t, [-3]), 10);
  assert.strictEqual(E.evalTree(t, [NaN]), 10, 'missing goes left by default');
  assert.strictEqual(E.evalTree(Object.assign({ d: [1, 0, 0] }, t), [NaN]), 20, 'missing goes right when d=1');
});

test('softmax sums to 1 and is stable for huge scores', () => {
  const p = E.softmax([1000, 1001, 999, -1000, 0]);
  near(p.reduce((a, b) => a + b, 0), 1, 1e-12);
  assert.ok(p.every(Number.isFinite));
});

test('model matches precomputed outputs of all 24 fictional pets (rounded to 4 dp)', () => {
  assert.strictEqual(pets.length, 24);
  pets.forEach(p => {
    const vec = model.features.map(f => p.features[f]);
    const r = E.evalModel(model, vec);
    near(r.pLong, p.model.p_long_stay, 6e-4, p.id + ' p_long');
    near(r.expectedDays, p.model.expected_days, 0.06, p.id + ' days');
    r.probs.forEach((x, k) => near(x, p.model.probs[k], 6e-4, p.id + ' prob' + k));
  });
});

test('model matches python/LightGBM parity fixture (200 synthetic rows)', () => {
  if (!FIX) { console.log('       (fixture not found, skipped)'); return; }
  FIX.rows.forEach((row, i) => {
    const r = E.evalModel(model, row);
    near(r.expectedDays, FIX.expected_days[i], 1e-3, 'row ' + i);
    near(r.pLong, FIX.p_long_stay[i], 1e-5, 'row ' + i);
    r.probs.forEach((x, k) => near(x, FIX.probs[i][k], 1e-5));
  });
});

test('fictional pets are all fictional and have no photos', () => {
  pets.forEach(p => { assert.strictEqual(p.fictional, true); assert.ok(!('photo' in p) && !('image' in p)); });
});

test('data.js (file:// fallback) is in sync with model.json and pets.json, if present', () => {
  const p = path.join(__dirname, '..', 'data.js');
  if (!fs.existsSync(p)) { console.log('       (data.js absent, skipped; run tools/embed.py for file:// use)'); return; }
  const src = fs.readFileSync(p, 'utf8');
  const sandbox = { window: {} };
  new Function('window', src)(sandbox.window);
  assert.deepStrictEqual(sandbox.window.PAWFUND_DATA.model, model, 'stale data.js: re-run python tools/embed.py');
  assert.deepStrictEqual(sandbox.window.PAWFUND_DATA.pets, petsDoc, 'stale data.js: re-run python tools/embed.py');
});

/* ----------------------------------------------------------- edge inputs */
test('default form predicts a finite, sane result', () => {
  const r = E.predict(model, defaults(), 'A friendly dog.');
  assert.ok(r.ok);
  const x = r.result;
  [x.pLong, x.expectedDays, ...x.probs].forEach(v => assert.ok(Number.isFinite(v)));
  assert.ok(x.pLong >= 0 && x.pLong <= 1);
  near(x.probs.reduce((a, b) => a + b, 0), 1, 1e-9);
});

test('empty form -> per-field errors, no result, no NaN', () => {
  const r = E.predict(model, {}, '');
  assert.strictEqual(r.ok, false);
  assert.ok(Object.keys(r.errors).length >= 5);
  assert.ok(!('result' in r));
  const r2 = E.predict(model, null, undefined);
  assert.strictEqual(r2.ok, false);
});

test('age 0 and age 240 months (beyond training range) are handled with a warning', () => {
  const d = defaults();
  d.Age = 0; const a = E.predict(model, d, 'x'); assert.ok(a.ok); assert.ok(Number.isFinite(a.result.expectedDays));
  d.Age = 240; const b = E.predict(model, d, 'x'); assert.ok(b.ok);
  assert.ok(b.warnings.some(w => /Age/.test(w) && /180/.test(w)), 'warns about max 180');
  d.Age = 180; const c = E.predict(model, d, 'x');
  assert.strictEqual(b.result.expectedDays, c.result.expectedDays, '240 is clamped to 180');
});

test('huge fee is clamped with a warning', () => {
  const d = defaults(); d.Fee = 99999999;
  const r = E.predict(model, d, 'x');
  assert.ok(r.ok && r.warnings.some(w => /fee/i.test(w)));
  assert.ok(Number.isFinite(r.result.pLong));
});

test('invalid numbers: text, negative, Infinity, blank, bad select -> inline errors', () => {
  const d = defaults();
  d.Age = 'abc'; assert.ok(E.predict(model, d, '').errors.Age);
  d.Age = '-5'; assert.ok(E.predict(model, d, '').errors.Age);
  d.Age = Infinity; assert.ok(E.predict(model, d, '').errors.Age);
  d.Age = '  '; assert.ok(E.predict(model, d, '').errors.Age);
  d.Age = '12'; d.Type = 7; assert.ok(E.predict(model, d, '').errors.Type);
  d.Type = 1; d.Fee = '1,200'; assert.ok(E.predict(model, d, '').ok, 'thousands separator accepted');
  d.Fee = '1,5'; assert.ok(!E.predict(model, d, '').ok, 'European decimal comma "1,5" is refused, not read as 15');
});

test('very long and non-English text: derived length features are finite, clamped, never NaN', () => {
  const d = defaults();
  const long = 'Anak kucing ini sangat manja. '.repeat(5000);
  const r = E.predict(model, d, long);
  assert.ok(r.ok);
  assert.strictEqual(r.result.derived.desc_len, model.ui.find(u => u.name === 'desc_len').max);
  assert.ok(r.warnings.some(w => /only saw up to/.test(w)));
  const ta = E.predict(model, d, 'இந்த நாய்க்குட்டி மிகவும் நட்பானது'); assert.ok(ta.ok && Number.isFinite(ta.result.pLong));
  const cjk = E.predict(model, d, '这只小狗非常友好，喜欢玩耍，需要一个温暖的家。'.repeat(10)); assert.ok(cjk.ok);
  assert.ok(cjk.result.derived.desc_words > 1, 'no-space script gets a length-based word estimate');
  const emoji = E.textStats('a\u{1F436}b'); assert.strictEqual(emoji.len, 3, 'code points, not UTF-16 units');
  assert.deepStrictEqual(E.textStats(''), { len: 0, words: 0 });
  assert.deepStrictEqual(E.textStats(undefined), { len: 0, words: 0 });
  assert.strictEqual(E.textStats('  a   b \n c ').words, 3);
});

test('what-if: top fixes lower expected days, labelled, finite, deltas consistent', () => {
  pets.slice(0, 24).forEach(p => {
    const vec = model.features.map(f => p.features[f]);
    const w = E.whatIf(model, vec, 3);
    assert.ok(w.fixes.length <= 3);
    w.fixes.forEach(f => {
      assert.ok(f.dDays < 0 && Number.isFinite(f.dPLong) && f.label);
      near(f.expectedDays - w.base.expectedDays, f.dDays, 1e-9);
    });
    for (let i = 1; i < w.fixes.length; i++) assert.ok(w.fixes[i - 1].dDays <= w.fixes[i].dDays, 'sorted best-first');
  });
});

test('what-if does not mutate the input vector', () => {
  const vec = model.features.map(f => pets[0].features[f]); const copy = vec.slice();
  E.whatIf(model, vec, 3); assert.deepStrictEqual(vec, copy);
});

/* ----------------------------------------------------------- formatting */
test('formatting never emits NaN/undefined/Infinity', () => {
  [NaN, undefined, null, Infinity, 'x'].forEach(b => {
    [E.fmtNum(b), E.fmtPct(b), E.fmtMoney(b, 'RM'), E.fmtCents(b, 'RM'), E.fmtDays(b)].forEach(s => {
      assert.ok(!/NaN|undefined|Infinity/.test(s), s);
    });
  });
  assert.strictEqual(E.fmtMoney(1234.5, 'RM'), 'RM\u00A01,234.50');
  assert.strictEqual(E.fmtPct(0.256), '26%');
  assert.strictEqual(E.fundingGap(60, 6), 360);
  assert.strictEqual(E.fundingGap(NaN, 6), 0);
  assert.strictEqual(E.fundingGap(60, -2), 0);
  const ladder = E.giftLadder(6, 360); assert.deepStrictEqual(ladder.map(x => x.amount), [6, 42, 180]);
  assert.deepStrictEqual(E.giftLadder(6, 10).map(x => x.amount), [6, 10], 'capped and deduped');
  assert.ok(E.band(model, 0.6).id === 'high' && E.band(model, 0).id === 'low' && E.band(model, NaN).id === 'low');
  assert.ok(!/NaN/.test(E.campaignBlurb({ name: '', species: 'dog', ageMonths: NaN, days: 60, gap: 360, cur: 'RM', perDay: 6 })));
});

test('parseCents: money strings', () => {
  assert.strictEqual(E.parseCents('3'), 300);
  assert.strictEqual(E.parseCents('3.5'), 350);
  assert.strictEqual(E.parseCents('RM 10.25'), 1025);
  assert.strictEqual(E.parseCents('1,000'), 100000);
  assert.strictEqual(E.parseCents('0.1'), 10);
  ['-3', '3.555', 'abc', '', '1e3', NaN, null, '1,5', '1,50', '12,34', ',5', '1,,000'].forEach(b => assert.strictEqual(E.parseCents(b), null, String(b)));
  assert.strictEqual(E.parseCents('RM 1,000.50'), 100050);
});

/* --------------------------------------------------------- money & ledger */
test('splitGift: parts sum exactly to the gift, in whole cents, for every amount 1c..2000c and many percents', () => {
  for (let c = 0; c <= 2000; c++) {
    [0, 1, 33, 50, 70, 99, 100].forEach(pct => {
      const s = E.splitGift(c, pct);
      assert.strictEqual(s.named + s.pool, c);
      assert.ok(Number.isInteger(s.named) && Number.isInteger(s.pool) && s.named >= 0 && s.pool >= 0);
    });
  }
  assert.deepStrictEqual(E.splitGift(300, 70), { total: 300, named: 210, pool: 90, namedPct: 70 });
  assert.deepStrictEqual(E.splitGift(500, 70), { total: 500, named: 350, pool: 150, namedPct: 70 });
  assert.deepStrictEqual(E.splitGift(1000, 70), { total: 1000, named: 700, pool: 300, namedPct: 70 });
  const odd = E.splitGift(333, 70); assert.strictEqual(odd.named, 233); assert.strictEqual(odd.pool, 100);
  assert.deepStrictEqual(E.splitGift(NaN, 70), { total: 0, named: 0, pool: 0, namedPct: 70 });
  assert.strictEqual(E.splitGift(100, 500).named, 100, 'pct clamped to 100');
});

test('apportion: largest remainder sums exactly and handles zero weights', () => {
  for (let t = 0; t < 300; t++) {
    const w = [Math.random() * 10, Math.random(), 0, Math.random() * 3];
    const total = Math.floor(Math.random() * 100000);
    const a = E.apportion(total, w.slice());
    assert.strictEqual(a.reduce((x, y) => x + y, 0), total);
    assert.strictEqual(a[2], 0);
  }
  assert.deepStrictEqual(E.apportion(100, [0, 0]), [0, 0]);
  assert.deepStrictEqual(E.apportion(100, []), []);
  assert.deepStrictEqual(E.apportion(1, [1, 1, 1]), [1, 0, 0]);
});

test('ledger: add, totals, per-pet, reset, persistence via store, corrupted store', () => {
  const store = E.memStore(); const L = new E.Ledger(store);
  L.add({ petId: 'a', petName: 'A', cents: 300, namedPct: 70, ts: 1 });
  L.add({ petId: 'a', petName: 'A', cents: 500, namedPct: 70, ts: 2 });
  L.add({ petId: 'b', petName: 'B', cents: 1000, namedPct: 70, ts: 3 });
  const L2 = new E.Ledger(store); const t = L2.totals();
  assert.strictEqual(t.count, 3); assert.strictEqual(t.cents, 1800);
  assert.strictEqual(t.namedCents + t.poolCents, t.cents);
  assert.strictEqual(t.namedCents, 210 + 350 + 700); assert.strictEqual(t.poolCents, 90 + 150 + 300);
  assert.strictEqual(t.byPet.a.count, 2); assert.strictEqual(t.byPet.a.namedCents, 560);
  L2.reset(); assert.strictEqual(L2.totals().count, 0);
  store.setItem('pawfund.ledger.v1', '{not json'); assert.deepStrictEqual(new E.Ledger(store).all(), []);
  assert.ok(L.all().every(r => r.sim === true), 'every record is marked simulated');
});

test('rankPets: pool apportioned to high-need low-attention pets, totals reconcile, ranked by remaining gap', () => {
  const perDayCents = 600;
  const ps = pets.map(p => {
    const r = E.evalModel(model, model.features.map(f => p.features[f]));
    return { id: p.id, need: { pLong: r.pLong, expectedDays: r.expectedDays }, attention: E.syntheticViews(p.id) };
  });
  const L = new E.Ledger(E.memStore());
  for (let i = 0; i < 7; i++) L.add({ petId: ps[i % 3].id, cents: 500 + i * 37, namedPct: 70 });
  const totals = L.totals();
  const rows = E.rankPets(ps, totals, perDayCents);
  assert.strictEqual(rows.length, 24);
  assert.strictEqual(rows.reduce((a, r) => a + r.poolCents, 0), rows.some(r => r.flag) ? totals.poolCents : 0, 'pool fully allocated');
  rows.forEach((r, i) => { assert.ok(r.remainingCents >= 0 && Number.isInteger(r.remainingCents)); if (i) assert.ok(rows[i - 1].remainingCents >= r.remainingCents); });
  const r0 = rows.find(r => r.pet.id === ps[0].id); assert.strictEqual(r0.namedCents, totals.byPet[ps[0].id].namedCents);
});

/* ------------------------------------------------------------------ PoW */
test('sha256: known vectors (subtle and pure JS agree)', async () => {
  const v = { '': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'abc': 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
  for (const k of Object.keys(v)) {
    assert.strictEqual(await E.sha256Hex(k), v[k]);
    const js = Array.from(E.sha256Js(new TextEncoder().encode(k))).map(b => b.toString(16).padStart(2, '0')).join('');
    assert.strictEqual(js, v[k]);
  }
  const long = 'x'.repeat(1000);
  const jsLong = Array.from(E.sha256Js(new TextEncoder().encode(long))).map(b => b.toString(16).padStart(2, '0')).join('');
  assert.strictEqual(jsLong, await E.sha256Hex(long));
  assert.ok(E.usesSubtle(), 'crypto.subtle available in this node');
});

test('leadingZeroBits', () => {
  assert.strictEqual(E.leadingZeroBits('00ff'), 8); assert.strictEqual(E.leadingZeroBits('0fff'), 4);
  assert.strictEqual(E.leadingZeroBits('1000'), 3); assert.strictEqual(E.leadingZeroBits('8000'), 0);
  assert.strictEqual(E.leadingZeroBits('0000'), 16);
});

test('PoW: solve at 16 bits, verify true; tampered / low-work tokens fail', async () => {
  const ch = E.newChallenge('fic-01', 500, 1000, () => 0.5);
  const sol = await E.solvePow(ch, 16);
  assert.ok(E.leadingZeroBits(sol.hash) >= 16);
  assert.strictEqual((await E.verifyPow(sol.token, 16)).ok, true);
  const h2 = await E.sha256Hex(ch + '#' + (sol.nonce + 1));
  assert.strictEqual((await E.verifyPow(ch + '#' + (sol.nonce + 1), 16)).ok, E.leadingZeroBits(h2) >= 16, 'verify = recompute');
  assert.strictEqual((await E.verifyPow('no-hash-here', 16)).ok, false);
  assert.strictEqual((await E.verifyPow(null, 16)).ok, false);
  const easy = await E.solvePow(ch, 4); assert.strictEqual((await E.verifyPow(easy.token, 24)).ok, easy.hash.startsWith('000000'));
});

/* ------------------------------------------------- limiter / server gate */
test('rate limiter: 5 per 10 min per session, window slides, reset', () => {
  let now = 1e6; const rl = new E.RateLimiter(5, 600000, E.memStore(), 'k', () => now);
  for (let i = 0; i < 5; i++) { assert.ok(rl.check().ok); rl.record(); now += 1000; }
  const c = rl.check(); assert.strictEqual(c.ok, false); assert.ok(c.retryMs > 0 && c.retryMs <= 600000);
  now += 600000 - 5000 + 1; assert.ok(rl.check().ok, 'first hit expired');
  rl.reset(); assert.strictEqual(rl.check().used, 0);
});

function mkServer(opts) {
  const state = { now: 1e9 };
  const srv = new E.SimServer(E.memStore(), () => state.now, Object.assign({ bits: 8 }, opts || {}));
  const rl = new E.RateLimiter(5, 600000, E.memStore(), 'rl', () => state.now);
  return { srv, rl, state };
}
async function gift(srv, rl, petId, cents, extra) {
  const ch = srv.issue(petId, cents);
  const sol = await E.solvePow(ch, srv.bits);
  return srv.submit(Object.assign({ petId, cents, token: sol.token, honeypot: '' }, extra || {}), rl);
}

test('gate: a valid gift is accepted; limiter and velocity are charged', async () => {
  const { srv, rl } = mkServer();
  const r = await gift(srv, rl, 'fic-01', 500);
  assert.ok(r.ok, r.message); assert.strictEqual(rl.check().used, 1); assert.strictEqual(srv.velocityUsed('fic-01'), 1);
});

test('gate: honeypot filled -> blocked before anything is charged', async () => {
  const { srv, rl } = mkServer();
  const r = await gift(srv, rl, 'fic-01', 500, { honeypot: 'http://spam.example' });
  assert.strictEqual(r.code, 'honeypot'); assert.strictEqual(rl.check().used, 0); assert.strictEqual(srv.velocityUsed('fic-01'), 0);
});

test('gate: amount validation (0, negative, huge, fractional cents, NaN)', async () => {
  const { srv, rl } = mkServer();
  for (const c of [0, -300, 99, 50001, 1e12, 250.5, NaN, '500', null]) {
    const r = await srv.submit({ petId: 'p', cents: c, token: 'x#1', honeypot: '' }, rl);
    assert.strictEqual(r.code, 'amount', String(c));
  }
});

test('gate: missing / mismatched / expired / invalid PoW', async () => {
  const { srv, rl, state } = mkServer({ bits: 12 });
  assert.strictEqual((await srv.submit({ petId: 'p', cents: 300, token: undefined, honeypot: '' }, rl)).code, 'pow_missing');
  const ch = srv.issue('p', 300), sol = await E.solvePow(ch, 12);
  assert.strictEqual((await srv.submit({ petId: 'q', cents: 300, token: sol.token, honeypot: '' }, rl)).code, 'pow_mismatch', 'other pet');
  assert.strictEqual((await srv.submit({ petId: 'p', cents: 500, token: sol.token, honeypot: '' }, rl)).code, 'pow_mismatch', 'other amount');
  // low-work token: bits=1 solution at a server demanding 12
  let weak; for (let n = 0; ; n++) { const t = ch + '#' + n; if (E.leadingZeroBits(await E.sha256Hex(t)) < 12) { weak = t; break; } }
  assert.strictEqual((await srv.submit({ petId: 'p', cents: 300, token: weak, honeypot: '' }, rl)).code, 'pow_invalid');
  state.now += 6 * 60 * 1000;
  assert.strictEqual((await srv.submit({ petId: 'p', cents: 300, token: sol.token, honeypot: '' }, rl)).code, 'pow_expired');
});

test('gate: replayed token is rejected the second time', async () => {
  const { srv, rl } = mkServer();
  const ch = srv.issue('fic-02', 300), sol = await E.solvePow(ch, srv.bits);
  const req = { petId: 'fic-02', cents: 300, token: sol.token, honeypot: '' };
  assert.ok((await srv.submit(req, rl)).ok);
  const again = await srv.submit(req, rl);
  assert.strictEqual(again.code, 'pow_replay'); assert.strictEqual(srv.velocityUsed('fic-02'), 1, 'replay not counted');
});

test('gate: per-session rate limit trips on the 6th gift with a clear message', async () => {
  const { srv, rl } = mkServer({ velocityMax: 100 });
  for (let i = 0; i < 5; i++) assert.ok((await gift(srv, rl, 'fic-0' + (1 + i % 3), 300)).ok);
  const r = await gift(srv, rl, 'fic-01', 300);
  assert.strictEqual(r.code, 'rate_limit'); assert.ok(/5 gifts per 10 minutes/.test(r.message) && /\d+ s/.test(r.message));
});

test('gate: per-pet velocity cap fires across sessions; other pets unaffected', async () => {
  const { srv, rl, state } = mkServer({ velocityMax: 8 });
  srv.seedVelocity('fic-03', 8);
  const r = await gift(srv, rl, 'fic-03', 300);
  assert.strictEqual(r.code, 'velocity');
  assert.ok((await gift(srv, rl, 'fic-04', 300)).ok);
  state.now += 11 * 60 * 1000; // window passes (also fresh limiter window)
  assert.ok((await gift(srv, rl, 'fic-03', 300)).ok, 'cap clears after the window');
});

test('gate: a bot burst of 30 attempts with no PoW is stopped entirely; a no-PoW bot never reaches the ledger', async () => {
  const { srv, rl } = mkServer();
  let ok = 0; for (let i = 0; i < 30; i++) if ((await srv.submit({ petId: 'fic-01', cents: 300, token: 'bot#' + i, honeypot: '' }, rl)).ok) ok++;
  assert.strictEqual(ok, 0);
});

/* ----------------------------------------------------------------- card */
test('test card: only 4242... accepted; real-looking numbers refused; never throws', () => {
  const now = new Date(2026, 11, 25);
  assert.ok(E.checkTestCard('4242 4242 4242 4242', '12/34', '123', now).ok);
  assert.ok(E.checkTestCard('4242-4242-4242-4242', '1/30', '999', now).ok);
  [['4111 1111 1111 1111', '12/34', '123', 'number'], ['', '12/34', '123', 'number'], ['abcd', '12/34', '123', 'number'],
   ['4242424242424242', '13/34', '123', 'expiry'], ['4242424242424242', '01/20', '123', 'expiry'],
   ['4242424242424242', '12/34', '12', 'cvc'], ['4242424242424242', '', '123', 'expiry']].forEach(a => {
    const r = E.checkTestCard(a[0], a[1], a[2], now); assert.strictEqual(r.ok, false); assert.strictEqual(r.field, a[3]);
  });
  assert.strictEqual(E.checkTestCard(null, null, null, now).ok, false);
});

Promise.all(pending).then(() => {
  console.log('\n' + passed + ' passed, ' + (process.exitCode ? 'SOME FAILED' : '0 failed'));
});
