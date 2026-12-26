#!/usr/bin/env node
/* Time client-side inference: score N random pets with engine.js (full predict path + evalModel only).
 * Usage: node tools/bench_infer.js [N=1000] [--json]   (CPU only, no network). MIT License - Copyright (c) 2026 Kaushik Srinivasan. */
'use strict';
const fs = require('fs'), path = require('path');
const E = require('../engine.js');
const N = parseInt(process.argv[2], 10) || 1000;
const asJson = process.argv.includes('--json');
const mp = path.join(__dirname, '..', 'model.json');
const t0 = process.hrtime.bigint();
const model = JSON.parse(fs.readFileSync(mp, 'utf8'));
const parseMs = Number(process.hrtime.bigint() - t0) / 1e6;
let s = 12345; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;   // deterministic LCG
function randPet() {
  const o = {}, text = 'x'.repeat(Math.floor(rnd() * 800));
  model.ui.forEach(u => {
    if (u.derive) return;
    if (u.options && u.options.length) o[u.name] = u.options[Math.floor(rnd() * u.options.length)][0];
    else o[u.name] = Math.round(u.min + rnd() * (Math.min(u.max, u.min + 200) - u.min));
  });
  return { o, text };
}
const pets = Array.from({ length: N }, randPet);
const vecs = pets.map(p => { const r = E.predict(model, p.o, p.text); if (!r.ok) throw new Error(JSON.stringify(r.errors)); return r.result.vector; });
for (let i = 0; i < 50; i++) E.predict(model, pets[i].o, pets[i].text);   // warm-up
function time(fn) { const a = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - a) / 1e6; }
const runs = [];
for (let r = 0; r < 5; r++) runs.push({
  full: time(() => pets.forEach(p => E.predict(model, p.o, p.text))),
  eval: time(() => vecs.forEach(v => E.evalModel(model, v))),
  whatif: time(() => vecs.slice(0, 100).forEach(v => E.whatIf(model, v, 3))),
});
const med = k => runs.map(x => x[k]).sort((a, b) => a - b)[2];
const out = { n: N, node: process.version, trees: model.trees.length, model_json_parse_ms: +parseMs.toFixed(1),
  predict_full_ms_per_1000: +(med('full') * 1000 / N).toFixed(1), evalModel_ms_per_1000: +(med('eval') * 1000 / N).toFixed(1),
  whatif_top3_ms_per_100: +med('whatif').toFixed(1), cpu: require('os').cpus()[0].model, note: 'median of 5 runs, node, no GPU; browsers are similar order of magnitude (not measured here)' };
console.log(asJson ? JSON.stringify(out) : Object.entries(out).map(([k, v]) => k + ': ' + v).join('\n'));
