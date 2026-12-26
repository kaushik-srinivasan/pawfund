/*!
 * PawFund engine - model evaluation, what-if, formatting, ledger, safeguards.
 * NO DOM code: runs in the browser (window.PawEngine) and in node (require).
 * MIT License - Copyright (c) 2026 Kaushik Srinivasan. See ../LICENSE.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PawEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var E = {};

  /* ------------------------------------------------------------------ utils */
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function num(x, d) { return isNum(x) ? x : (d === undefined ? 0 : d); }
  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
  E.isNum = isNum;
  E.clamp = clamp;

  /* ----------------------------------------------------------- tree model */
  // Tree rule: go left if x <= t. Missing (null/NaN/undefined) goes left unless tree.d[i]===1 (right).
  function evalTree(tree, vec) {
    var i = 0, guard = 0, f = tree.f;
    while (f[i] >= 0) {
      var x = vec[f[i]];
      var missing = !(typeof x === 'number' && x === x);
      var goRight;
      if (missing) goRight = !!(tree.d && tree.d[i] === 1);
      else goRight = !(x <= tree.t[i]);
      i = goRight ? tree.r[i] : tree.l[i];
      if (++guard > 10000) throw new Error('tree loop');
    }
    return tree.v[i];
  }
  E.evalTree = evalTree;

  function rawScores(model, vec) {
    var k, K = model.num_class || 5, s = new Array(K);
    for (k = 0; k < K; k++) s[k] = num(model.init && model.init[k], 0);
    var trees = model.trees || [];
    for (var j = 0; j < trees.length; j++) s[trees[j].cls] += evalTree(trees[j], vec);
    return s;
  }
  E.rawScores = rawScores;

  function softmax(s) {
    var m = -Infinity, i, sum = 0, out = new Array(s.length);
    for (i = 0; i < s.length; i++) if (s[i] > m) m = s[i];
    for (i = 0; i < s.length; i++) { out[i] = Math.exp(s[i] - m); sum += out[i]; }
    for (i = 0; i < s.length; i++) out[i] /= sum;
    return out;
  }
  E.softmax = softmax;

  function classDays(model) {
    var K = model.num_class || 5, d = [], i;
    for (i = 0; i < K; i++) {
      var c = (model.classes || []).filter(function (c) { return c.id === i; })[0] || (model.classes || [])[i];
      d.push(c && isNum(c.days) ? c.days : [0, 7, 21, 60, 120][i] || 0);
    }
    return d;
  }
  E.classDays = classDays;

  /** Calibration of P(100+ days). Supported: {p_long_stay:{x[],y[]}} (isotonic knots, np.interp), {type:'platt',a,b}, none. */
  function calibrateP(model, p) {
    var c = model && model.calibration;
    if (!c || !isNum(p)) return p;
    var iso = c.p_long_stay || (c.x && c.y ? c : null);
    if (iso && iso.x && iso.y && iso.x.length === iso.y.length && iso.x.length > 1) {
      var xs = iso.x, ys = iso.y, n = xs.length;
      if (p <= xs[0]) return ys[0];
      if (p >= xs[n - 1]) return ys[n - 1];
      for (var i = 1; i < n; i++) {
        if (p <= xs[i]) {
          var w = xs[i] === xs[i - 1] ? 0 : (p - xs[i - 1]) / (xs[i] - xs[i - 1]);
          return ys[i - 1] + w * (ys[i] - ys[i - 1]);
        }
      }
    }
    if (c.type === 'platt' && isNum(c.a) && isNum(c.b)) {
      var q = clamp(p, 1e-6, 1 - 1e-6);
      return 1 / (1 + Math.exp(-(c.a * Math.log(q / (1 - q)) + c.b)));
    }
    return p;
  }
  E.calibrateP = calibrateP;

  /** Evaluate a feature vector. Returns {probs, pLongRaw, pLong, expectedDays}. Never NaN. */
  function evalModel(model, vec) {
    var raw = rawScores(model, vec);
    var probs = softmax(raw);
    var days = classDays(model), ed = 0, i;
    for (i = 0; i < probs.length; i++) ed += probs[i] * days[i];
    var K = probs.length, pRaw = probs[K - 1];
    var pCal = clamp(calibrateP(model, pRaw), 0, 1);
    if (!isNum(ed)) ed = 0;
    return { probs: probs, pLongRaw: pRaw, pLong: isNum(pCal) ? pCal : pRaw, expectedDays: ed };
  }
  E.evalModel = evalModel;

  /* --------------------------------------------------- inputs -> features */
  function textStats(text) {
    var t = typeof text === 'string' ? text : '';
    var trimmed = t.trim();
    return {
      len: Array.from(t).length,                              // code points, not UTF-16 units
      words: trimmed ? trimmed.split(/\s+/).length : 0
    };
  }
  E.textStats = textStats;

  function uiByName(model) {
    var o = {};
    (model.ui || []).forEach(function (u) { o[u.name] = u; });
    return o;
  }

  /**
   * Validate raw form inputs (strings or numbers) against model.ui. Text-derived features (ui[].derive) are skipped here.
   * Returns {clean:{name:number}, errors:{name:msg}, warnings:[msg], complete:bool}
   */
  function validateInputs(model, inputs) {
    var errors = {}, warnings = [], clean = {};
    (model.ui || []).forEach(function (u) {
      if (u.derive) return;
      var raw = inputs ? inputs[u.name] : undefined;
      var label = u.label || u.name;
      var blank = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
      if (blank) { errors[u.name] = label + ': please enter a value.'; return; }
      var v = typeof raw === 'number' ? raw : Number(stripThousands(String(raw).trim()));
      if (!isNum(v)) { errors[u.name] = label + ': "' + String(raw).slice(0, 20) + '" is not a number.'; return; }
      if (u.kind === 'select') {
        var ok = (u.options || []).some(function (o) { return Number(o[0]) === v; });
        if (!ok) { errors[u.name] = label + ': choose one of the listed options.'; return; }
        clean[u.name] = v; return;
      }
      if (v < 0 && !(isNum(u.min) && u.min < 0)) { errors[u.name] = label + ': cannot be negative.'; return; }
      if (isNum(u.min) && v < u.min) {
        warnings.push(label + ' ' + fmtNum(v) + ' is below the training range (min ' + fmtNum(u.min) + '); the model treats it as ' + fmtNum(u.min) + '.');
        v = u.min;
      }
      if (isNum(u.max) && v > u.max) {
        warnings.push(label + ' ' + fmtNum(v) + ' is beyond the training range (max ' + fmtNum(u.max) + '); the model treats it as ' + fmtNum(u.max) + '.');
        v = u.max;
      }
      clean[u.name] = v;
    });
    return { clean: clean, errors: errors, warnings: warnings, complete: Object.keys(errors).length === 0 };
  }
  E.validateInputs = validateInputs;

  /** Features derived from the description text (ui[].derive = description_chars | description_words). */
  function derivedFeatures(model, text) {
    var ts = textStats(text), out = {}, warnings = [], cpw = (model.meta && model.meta.chars_per_word) || 5.4;
    var words = ts.words;
    // Scripts written without spaces (CJK, Thai) would give words=1 for a long text: estimate from length instead.
    if (ts.len > 40 && words < ts.len / 25) words = Math.round(ts.len / cpw);
    (model.ui || []).forEach(function (u) {
      if (!u.derive) return;
      var raw = /word/i.test(u.derive) ? words : ts.len;
      var v = raw;
      if (isNum(u.max) && v > u.max) {
        warnings.push((u.label || u.name) + ' is ' + fmtNum(raw) + '; the model only saw up to ' + fmtNum(u.max) + ', so it treats it as ' + fmtNum(u.max) + '.');
        v = u.max;
      }
      out[u.name] = v;
    });
    return { values: out, warnings: warnings, stats: { len: ts.len, words: words } };
  }
  E.derivedFeatures = derivedFeatures;

  /** Build the model feature vector from cleaned inputs + derived values. Unknown features -> NaN (missing, goes left). */
  function buildVector(model, clean, derived) {
    var defaults = (model.meta && model.meta.defaults) || {};
    return (model.features || []).map(function (name) {
      if (clean && isNum(clean[name])) return clean[name];
      if (derived && isNum(derived[name])) return derived[name];
      if (isNum(defaults[name])) return defaults[name];
      return NaN;
    });
  }
  E.buildVector = buildVector;

  /** Full prediction from a raw form. Returns {ok, errors, warnings, result?}. Never produces NaN. */
  function predict(model, inputs, text) {
    var v = validateInputs(model, inputs);
    if (!v.complete) return { ok: false, errors: v.errors, warnings: v.warnings };
    var d = derivedFeatures(model, text);
    var vec = buildVector(model, v.clean, d.values);
    var r = evalModel(model, vec);
    r.vector = vec; r.clean = v.clean; r.derived = d.values; r.textStats = d.stats;
    return { ok: true, errors: {}, warnings: v.warnings.concat(d.warnings), result: r };
  }
  E.predict = predict;

  /* ------------------------------------------------------------ what-if */
  /**
   * model.meta.whatif levers: {feature, label, text, action:'set_min'|'set_value'|'set_max', value, also_set:{f:'ratio'}}.
   * 'ratio' sets desc_words from the new desc_len using meta.chars_per_word. Re-scores the vector; association, NOT causal.
   */
  function whatIf(model, vec, topN) {
    var idx = {}; (model.features || []).forEach(function (n, i) { idx[n] = i; });
    var base = evalModel(model, vec), out = [], cpw = (model.meta && model.meta.chars_per_word) || 5.4;
    ((model.meta && model.meta.whatif) || []).forEach(function (lv) {
      var i = idx[lv.feature];
      if (i === undefined) return;
      var cur = vec[i], target = lv.value, act = lv.action || 'set_value';
      var nv = act === 'set_min' ? Math.max(cur, target) : act === 'set_max' ? Math.min(cur, target) : target;
      if (!isNum(nv) || nv === cur) return;
      var v2 = vec.slice(); v2[i] = nv;
      if (lv.also_set) Object.keys(lv.also_set).forEach(function (f) {
        if (idx[f] !== undefined && lv.also_set[f] === 'ratio') v2[idx[f]] = Math.round(nv / cpw);
      });
      var r = evalModel(model, v2);
      out.push({ feature: lv.feature, label: lv.label || lv.feature, text: lv.text || '', from: cur, to: nv,
        pLong: r.pLong, expectedDays: r.expectedDays, dPLong: r.pLong - base.pLong, dDays: r.expectedDays - base.expectedDays });
    });
    out.sort(function (a, b) { return a.dDays - b.dDays; });
    return { base: base, fixes: out.filter(function (x) { return x.dDays < -1e-6; }).slice(0, topN || 3), all: out };
  }
  E.whatIf = whatIf;

  /* ------------------------------------------------------------- bands etc */
  var DEFAULT_BANDS = [
    { max: 0.15, id: 'low', label: 'Lower need', text: 'This profile looks like pets that are usually adopted quickly.' },
    { max: 0.30, id: 'moderate', label: 'Moderate need', text: 'About as likely to wait a long time as an average listing.' },
    { max: 0.50, id: 'elevated', label: 'Elevated need', text: 'Noticeably more likely than average to wait 100+ days.' },
    { max: 1.01, id: 'high', label: 'High need', text: 'Profiles like this often wait 100+ days; extra care funding helps most here.' }
  ];
  function band(model, p) {
    var b = (model && model.meta && model.meta.bands) || DEFAULT_BANDS;
    p = isNum(p) ? p : 0;
    for (var i = 0; i < b.length; i++) if (p < b[i].max) return b[i];
    return b[b.length - 1];
  }
  E.band = band;

  function fundingGap(expectedDays, perDay) {
    var d = Math.max(0, num(expectedDays)), c = Math.max(0, num(perDay));
    return Math.round(d * c * 100) / 100;
  }
  E.fundingGap = fundingGap;

  /** Gift ladder: 1 day / 1 week / 1 month of care at perDay, rounded to whole currency, deduped, capped to gap. */
  function giftLadder(perDay, gap) {
    var steps = [1, 7, 30], out = [], seen = {};
    steps.forEach(function (d) {
      var amt = Math.max(1, Math.round(d * num(perDay)));
      if (gap > 0 && amt > Math.ceil(gap)) amt = Math.max(1, Math.ceil(gap));
      if (!seen[amt]) { seen[amt] = 1; out.push({ days: perDay > 0 ? Math.round(amt / perDay * 10) / 10 : 0, amount: amt }); }
    });
    return out;
  }
  E.giftLadder = giftLadder;

  /* --------------------------------------------------------- formatting */
  function fmtNum(x, dp) {
    if (!isNum(x)) return '-';
    return Number(x).toLocaleString('en-US', { maximumFractionDigits: dp === undefined ? 0 : dp, minimumFractionDigits: 0 });
  }
  function fmtPct(p, dp) { return isNum(p) ? (p * 100).toFixed(dp === undefined ? 0 : dp) + '%' : '-'; }
  function fmtMoney(amount, cur) {
    if (!isNum(amount)) return (cur || 'RM') + ' -';
    var neg = amount < 0 ? '-' : '';
    var s = Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return neg + (cur || 'RM') + '\u00A0' + s;
  }
  function fmtCents(cents, cur) { return fmtMoney(num(cents) / 100, cur); }
  function fmtDays(d) { return isNum(d) ? fmtNum(d, d < 10 ? 1 : 0) + ' days' : '-'; }
  E.fmtNum = fmtNum; E.fmtPct = fmtPct; E.fmtMoney = fmtMoney; E.fmtCents = fmtCents; E.fmtDays = fmtDays;

  /** A comma is accepted only as a thousands separator ("1,200", "12,345.5"). "1,5" (a European decimal comma) is NOT silently read as 15:
   *  the string is returned unchanged so Number() gives NaN and the caller shows its "not a number" message. */
  function stripThousands(s) { return /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s; }
  E.stripThousands = stripThousands;

  /** Parse a user money string like "3", "3.50", "RM 1,000.50" into integer cents, or null. Max 2 dp; comma = thousands separator only. */
  function parseCents(s) {
    if (typeof s === 'number') s = String(s);
    if (typeof s !== 'string') return null;
    s = stripThousands(s.trim().replace(/^[A-Za-z$]+\s*/, ''));
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    var c = Math.round(parseFloat(s) * 100);
    return isNum(c) ? c : null;
  }
  E.parseCents = parseCents;

  /* ------------------------------------------------------------- campaign */
  function campaignBlurb(o) {
    // o: {name, species, ageMonths, band, pLong, days, gap, cur, perDay}
    var name = (o.name && String(o.name).trim()) || 'This pet';
    var age = o.ageMonths;
    var yrs = isNum(age) ? Math.round(age / 12 * 10) / 10 : 0;
    var ageTxt = !isNum(age) ? '' : age < 1 ? 'under a month old' : age < 24 ? fmtNum(age) + (age === 1 ? ' month' : ' months') + ' old'
      : yrs + ' years old';
    var lines = [];
    lines.push(name + (o.species ? ' is a ' + o.species : '') + (ageTxt ? ', ' + ageTxt : '') + ', looking for a home.');
    lines.push('Pets with a profile like this can wait around ' + fmtNum(o.days) + ' days for a family - that is ' +
      fmtNum(o.days) + ' days of food, shelter and vet care (about ' + fmtMoney(o.gap, o.cur) + ').');
    lines.push('A small gift helps: ' + fmtMoney(o.perDay, o.cur) + ' covers one day of care. Every sen goes to ' + (o.name && String(o.name).trim() ? name : 'this pet') + (o.poolPct ? ' and the shared pool for pets who wait longest' : '') + '.');
    lines.push('Share this page - an adoption is the best gift of all.');
    return lines.join('\n\n');
  }
  E.campaignBlurb = campaignBlurb;

  /* ======================================================== money split */
  /** Split a gift in integer cents: named share rounded to nearest cent, pool gets the remainder. Sums exactly. */
  function splitGift(cents, namedPct) {
    cents = Math.round(num(cents));
    var pct = clamp(num(namedPct, 70), 0, 100);
    var named = Math.round(cents * pct / 100);
    return { total: cents, named: named, pool: cents - named, namedPct: pct };
  }
  E.splitGift = splitGift;

  /** Largest-remainder apportionment of totalCents over weights (>=0). Sums exactly to totalCents. */
  function apportion(totalCents, weights) {
    var sum = 0, i, n = weights.length, out = new Array(n);
    for (i = 0; i < n; i++) { weights[i] = Math.max(0, num(weights[i])); sum += weights[i]; }
    if (!n) return [];
    if (sum <= 0) { for (i = 0; i < n; i++) out[i] = 0; return out; }
    var rem = [], given = 0;
    for (i = 0; i < n; i++) {
      var exact = totalCents * weights[i] / sum;
      out[i] = Math.floor(exact);
      given += out[i];
      rem.push({ i: i, r: exact - out[i] });
    }
    rem.sort(function (a, b) { return b.r - a.r || a.i - b.i; });
    for (var k = 0; k < totalCents - given; k++) out[rem[k % n].i] += 1;
    return out;
  }
  E.apportion = apportion;

  /* ================================================================ ledger */
  function memStore() {
    var m = {};
    return { getItem: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
             setItem: function (k, v) { m[k] = String(v); }, removeItem: function (k) { delete m[k]; } };
  }
  E.memStore = memStore;

  function Ledger(store, key) {
    this.store = store || memStore();
    this.key = key || 'pawfund.ledger.v1';
  }
  Ledger.prototype.all = function () {
    try { var a = JSON.parse(this.store.getItem(this.key) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  };
  Ledger.prototype._save = function (a) { this.store.setItem(this.key, JSON.stringify(a)); };
  Ledger.prototype.add = function (g) {
    var a = this.all();
    var split = splitGift(g.cents, g.namedPct);
    var rec = { id: 'g' + (a.length + 1) + '-' + (g.ts || Date.now()).toString(36), ts: g.ts || Date.now(), petId: g.petId,
      petName: g.petName || '', cents: split.total, namedCents: split.named, poolCents: split.pool,
      namedPct: split.namedPct, cur: g.cur || 'RM', sim: true, tokenHash: g.tokenHash || '' };
    a.push(rec); this._save(a); return rec;
  };
  Ledger.prototype.totals = function () {
    var t = { count: 0, cents: 0, namedCents: 0, poolCents: 0, byPet: {} };
    this.all().forEach(function (r) {
      t.count++; t.cents += r.cents; t.namedCents += r.namedCents; t.poolCents += r.poolCents;
      var p = t.byPet[r.petId] || (t.byPet[r.petId] = { count: 0, namedCents: 0 });
      p.count++; p.namedCents += r.namedCents;
    });
    return t;
  };
  Ledger.prototype.reset = function () { this.store.removeItem(this.key); };
  E.Ledger = Ledger;

  /* =========================================================== ranking */
  /**
   * Rank pets by remaining funding gap. pets: [{id, need:{pLong, expectedDays}, attention}] with perDayCents.
   * Pool (all pool cents so far) is apportioned over the high-need, low-attention pets by remaining gap.
   * Returns [{pet, gapCents, namedCents, poolCents, remainingCents, flag}] sorted by remaining desc.
   */
  function rankPets(pets, totals, perDayCents, opts) {
    opts = opts || {};
    var hiNeed = isNum(opts.highNeedP) ? opts.highNeedP : 0.30;
    var atts = pets.map(function (p) { return num(p.attention); }).sort(function (a, b) { return a - b; });
    var medAtt = atts.length ? atts[Math.floor(atts.length / 2)] : 0;
    var rows = pets.map(function (p) {
      var gapCents = Math.round(num(p.need && p.need.expectedDays) * perDayCents);
      var named = (totals.byPet[p.id] && totals.byPet[p.id].namedCents) || 0;
      var flag = (num(p.need && p.need.pLong) >= hiNeed && num(p.attention) <= medAtt);
      return { pet: p, gapCents: gapCents, namedCents: named, poolCents: 0, remainingCents: 0, flag: flag };
    });
    var cand = rows.filter(function (r) { return r.flag; });
    var w = cand.map(function (r) { return Math.max(0, r.gapCents - r.namedCents); });
    var shares = apportion(totals.poolCents || 0, w);
    cand.forEach(function (r, i) { r.poolCents = shares[i]; });
    rows.forEach(function (r) { r.remainingCents = Math.max(0, r.gapCents - r.namedCents - r.poolCents); });
    rows.sort(function (a, b) { return b.remainingCents - a.remainingCents || String(a.pet.id).localeCompare(String(b.pet.id)); });
    return rows;
  }
  E.rankPets = rankPets;

  /** Deterministic SYNTHETIC "listing views this week" (60..900) from the pet id, used only as a stand-in for attention. */
  function syntheticViews(id) {
    var h = 2166136261, s = String(id);
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return 60 + (h % 841);
  }
  E.syntheticViews = syntheticViews;

  /* ============================================================ SHA-256 */
  var K256 = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
    0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];

  function utf8(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var s = unescape(encodeURIComponent(str)), a = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  }
  /** Pure-JS SHA-256 -> Uint8Array(32). Fallback where crypto.subtle is unavailable (insecure http origins). */
  function sha256Js(bytes) {
    var l = bytes.length, nb = ((l + 9 + 63) >> 6) << 6, m = new Uint8Array(nb);
    m.set(bytes); m[l] = 0x80;
    var dv = new DataView(m.buffer);
    dv.setUint32(nb - 8, Math.floor(l / 0x20000000), false); dv.setUint32(nb - 4, (l << 3) >>> 0, false);
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Uint32Array(64);
    function rr(x, n) { return (x >>> n) | (x << (32 - n)); }
    for (var o = 0; o < nb; o += 64) {
      var i;
      for (i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4, false);
      for (i = 16; i < 64; i++) {
        var s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i++) {
        var S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25), ch = (e & f) ^ (~e & g), t1 = (hh + S1 + ch + K256[i] + w[i]) | 0;
        var S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22), mj = (a & b) ^ (a & c) ^ (b & c), t2 = (S0 + mj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    var out = new Uint8Array(32), ov = new DataView(out.buffer);
    for (var j = 0; j < 8; j++) ov.setUint32(j * 4, h[j] >>> 0, false);
    return out;
  }
  E.sha256Js = sha256Js;

  function toHex(u8) { var s = ''; for (var i = 0; i < u8.length; i++) s += (u8[i] < 16 ? '0' : '') + u8[i].toString(16); return s; }
  function subtle() {
    var c = (typeof globalThis !== 'undefined' && globalThis.crypto) || null;
    return c && c.subtle ? c.subtle : null;
  }
  /** SHA-256 hex of a string via crypto.subtle (falls back to pure JS). Returns a Promise. */
  function sha256Hex(str) {
    var b = utf8(str), s = subtle();
    if (!s) return Promise.resolve(toHex(sha256Js(b)));
    return s.digest('SHA-256', b).then(function (d) { return toHex(new Uint8Array(d)); });
  }
  E.sha256Hex = sha256Hex;
  E.usesSubtle = function () { return !!subtle(); };

  /* =============================================================== PoW */
  function leadingZeroBits(hex) {
    var n = 0;
    for (var i = 0; i < hex.length; i++) {
      var v = parseInt(hex[i], 16);
      if (v === 0) { n += 4; continue; }
      n += Math.clz32(v) - 28; break;
    }
    return n;
  }
  E.leadingZeroBits = leadingZeroBits;

  var POW_BITS = 16;
  E.POW_BITS = POW_BITS;

  /** Server-issued challenge bound to pet, amount and time. */
  function newChallenge(petId, cents, now, rnd) {
    var s = '', i;
    if (!rnd && typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
      var u = new Uint8Array(8); globalThis.crypto.getRandomValues(u); s = toHex(u);
    } else {
      var f = rnd || Math.random;
      for (i = 0; i < 16; i++) s += Math.floor(f() * 16).toString(16);
    }
    return petId + '|' + Math.round(cents) + '|' + s + '|' + (now === undefined ? Date.now() : now);
  }
  E.newChallenge = newChallenge;

  /**
   * Solve PoW: find nonce so SHA-256(challenge + '#' + nonce) has >= bits leading zero bits. Promise<{token,nonce,hash,tries}>.
   * The search loop uses the in-page JS SHA-256 (about 4x faster than one crypto.subtle call per candidate); the winning
   * token is then re-hashed with crypto.subtle (the same function the server-side verifier uses) before it is returned.
   */
  function solvePow(challenge, bits, onProgress) {
    bits = bits === undefined ? POW_BITS : bits;
    var nonce = 0, CHUNK = 8000;
    function step() {
      for (var k = 0; k < CHUNK; k++, nonce++) {
        var t = challenge + '#' + nonce, h = toHex(sha256Js(utf8(t)));
        if (leadingZeroBits(h) >= bits) {
          return sha256Hex(t).then(function (hh) { return { token: t, nonce: nonce, hash: hh, tries: nonce + 1 }; });
        }
      }
      if (onProgress) onProgress(nonce);
      return new Promise(function (res) { setTimeout(res, 0); }).then(step);
    }
    return Promise.resolve().then(step);
  }
  E.solvePow = solvePow;

  function verifyPow(token, bits) {
    bits = bits === undefined ? POW_BITS : bits;
    if (typeof token !== 'string' || token.indexOf('#') < 0) return Promise.resolve({ ok: false, hash: '' });
    return sha256Hex(token).then(function (h) { return { ok: leadingZeroBits(h) >= bits, hash: h }; });
  }
  E.verifyPow = verifyPow;

  /* ============================================================ limiters */
  /** Sliding-window per-session rate limiter. Timestamps in `store` (sessionStorage in the browser). */
  function RateLimiter(max, windowMs, store, key, nowFn) {
    this.max = max; this.windowMs = windowMs; this.store = store || memStore(); this.key = key || 'pawfund.rl.v1';
    this.now = nowFn || Date.now;
  }
  RateLimiter.prototype._hits = function () {
    var n = this.now(), w = this.windowMs;
    var a; try { a = JSON.parse(this.store.getItem(this.key) || '[]'); } catch (e) { a = []; }
    return (Array.isArray(a) ? a : []).filter(function (t) { return isNum(t) && n - t < w; });
  };
  RateLimiter.prototype.check = function () {
    var h = this._hits();
    if (h.length >= this.max) {
      var retry = Math.max(0, this.windowMs - (this.now() - h[0]));
      return { ok: false, retryMs: retry, used: h.length };
    }
    return { ok: true, retryMs: 0, used: h.length };
  };
  RateLimiter.prototype.record = function () { var h = this._hits(); h.push(this.now()); this.store.setItem(this.key, JSON.stringify(h)); };
  RateLimiter.prototype.reset = function () { this.store.removeItem(this.key); };
  E.RateLimiter = RateLimiter;

  /**
   * Simulated server-side state: used-token set (replay), per-pet velocity (timestamps from ANY session / seeded).
   * In production this lives in a Cloudflare Worker + KV; here it is localStorage-backed and labelled SIMULATED.
   */
  function SimServer(store, nowFn, opts) {
    opts = opts || {};
    this.store = store || memStore(); this.now = nowFn || Date.now;
    this.key = 'pawfund.srv.v1';
    this.velocityMax = opts.velocityMax || 8;
    this.velocityWindowMs = opts.velocityWindowMs || 10 * 60 * 1000;
    this.challengeTtlMs = opts.challengeTtlMs || 5 * 60 * 1000;
    this.bits = opts.bits === undefined ? POW_BITS : opts.bits;
  }
  SimServer.prototype._load = function () {
    try { var s = JSON.parse(this.store.getItem(this.key) || '{}'); return { used: s.used || {}, vel: s.vel || {} }; }
    catch (e) { return { used: {}, vel: {} }; }
  };
  SimServer.prototype._save = function (s) { this.store.setItem(this.key, JSON.stringify(s)); };
  SimServer.prototype.issue = function (petId, cents) { return newChallenge(petId, cents, this.now()); };
  SimServer.prototype.seedVelocity = function (petId, n) {
    var s = this._load(), t = this.now(); s.vel[petId] = (s.vel[petId] || []);
    for (var i = 0; i < n; i++) s.vel[petId].push(t - i * 500);
    this._save(s);
  };
  SimServer.prototype.velocityUsed = function (petId) {
    var s = this._load(), n = this.now(), w = this.velocityWindowMs;
    return (s.vel[petId] || []).filter(function (t) { return n - t < w; }).length;
  };
  SimServer.prototype.reset = function () { this.store.removeItem(this.key); };

  /**
   * Evaluate one gift attempt through every safeguard. Order matters (cheap checks first).
   * req: {petId, cents, honeypot, token, challenge}, limiter: RateLimiter (session). Returns Promise<{ok, code, message, tokenHash}>.
   * On ok, records limiter + server state (token burned, velocity counted).
   */
  SimServer.prototype.submit = function (req, limiter) {
    var self = this;
    function no(code, message) { return { ok: false, code: code, message: message }; }
    if (req.honeypot !== undefined && req.honeypot !== null && String(req.honeypot).trim() !== '')
      return Promise.resolve(no('honeypot', 'Blocked: hidden "website" field was filled in (humans never see it).'));
    if (!isNum(req.cents) || req.cents < 100 || req.cents > 50000 || Math.round(req.cents) !== req.cents)
      return Promise.resolve(no('amount', 'Gift must be between 1.00 and 500.00.'));
    if (limiter) {
      var rl = limiter.check();
      if (!rl.ok) return Promise.resolve(no('rate_limit', 'Rate limit: ' + limiter.max + ' gifts per ' + Math.round(limiter.windowMs / 60000) +
        ' minutes per session. Try again in ' + Math.ceil(rl.retryMs / 1000) + ' s.'));
    }
    var token = req.token;
    if (typeof token !== 'string' || token.indexOf('#') < 0) return Promise.resolve(no('pow_missing', 'Blocked: no proof-of-work token.'));
    var ch = token.slice(0, token.lastIndexOf('#')), parts = ch.split('|');
    if (parts.length !== 4 || parts[0] !== String(req.petId) || Number(parts[1]) !== req.cents)
      return Promise.resolve(no('pow_mismatch', 'Blocked: token was issued for a different pet or amount.'));
    var age = this.now() - Number(parts[3]);
    if (!isNum(age) || age > this.challengeTtlMs || age < -60000) return Promise.resolve(no('pow_expired', 'Blocked: proof-of-work token expired.'));
    return verifyPow(token, this.bits).then(function (v) {
      if (!v.ok) return no('pow_invalid', 'Blocked: proof-of-work does not meet ' + self.bits + ' leading zero bits.');
      var st = self._load();
      if (st.used[v.hash]) return no('pow_replay', 'Blocked: this token was already used (replay).');
      var nowT = self.now(), w = self.velocityWindowMs;
      var vel = (st.vel[req.petId] || []).filter(function (t) { return nowT - t < w; });
      if (vel.length >= self.velocityMax)
        return no('velocity', 'Velocity cap: ' + self.velocityMax + ' gifts per pet per ' + Math.round(w / 60000) + ' min already reached for this pet.');
      st.used[v.hash] = nowT; vel.push(nowT); st.vel[req.petId] = vel;
      // prune old used tokens
      Object.keys(st.used).forEach(function (h) { if (nowT - st.used[h] > 3600000) delete st.used[h]; });
      self._save(st);
      if (limiter) limiter.record();
      return { ok: true, code: 'ok', message: 'Accepted.', tokenHash: v.hash };
    });
  };
  E.SimServer = SimServer;

  /* ================================================================= card */
  /** SIMULATED checkout validation. Accepts only the processor test card. Never store the result's inputs. */
  function checkTestCard(number, expiry, cvc, nowDate) {
    var digits = String(number || '').replace(/[\s-]/g, '');
    if (!digits) return { ok: false, field: 'number', message: 'Enter the test card number 4242 4242 4242 4242.' };
    if (!/^\d+$/.test(digits)) return { ok: false, field: 'number', message: 'Card number must be digits only.' };
    if (digits !== '4242424242424242')
      return { ok: false, field: 'number', message: 'This is a simulation: only the test card 4242 4242 4242 4242 is accepted. Do not enter a real card.' };
    var m = /^(\d{1,2})\s*\/\s*(\d{2})$/.exec(String(expiry || '').trim());
    if (!m || +m[1] < 1 || +m[1] > 12) return { ok: false, field: 'expiry', message: 'Expiry must look like 12/34 (any future date).' };
    var d = nowDate || new Date(), y = 2000 + +m[2];
    if (y < d.getFullYear() || (y === d.getFullYear() && +m[1] < d.getMonth() + 1))
      return { ok: false, field: 'expiry', message: 'Expiry date is in the past (use any future date).' };
    if (!/^\d{3}$/.test(String(cvc || '').trim())) return { ok: false, field: 'cvc', message: 'CVC must be 3 digits (any, e.g. 123).' };
    return { ok: true };
  }
  E.checkTestCard = checkTestCard;

  /* ===================================================== pets & data bits */
  /** Pick the fields of a pets.json record the UI needs, tolerant of small schema variations. */
  function petFeatures(p) { return p.features || p.inputs || p.x || {}; }
  E.petFeatures = petFeatures;

  E.FOOTER = 'Demo with fictional pets and simulated payments. Model trained on PetFinder.my Adoption Prediction data (Kaggle); no competition data or photos are included.';

  return E;
});
