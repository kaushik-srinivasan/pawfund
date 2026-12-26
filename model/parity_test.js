// Plain node, no deps. Usage: node parity_test.js [model.json] [fixture.json]
// Evaluates model.json trees in JS (go left if x<=t) and compares with Python/LightGBM probabilities.
const fs = require('fs'), path = require('path');
const mp = process.argv[2] || path.join(__dirname, '..', 'app', 'model.json');
const fp = process.argv[3] || path.join(__dirname, 'parity_fixture.json');
const model = JSON.parse(fs.readFileSync(mp, 'utf8')), fx = JSON.parse(fs.readFileSync(fp, 'utf8'));
if (JSON.stringify(fx.features) !== JSON.stringify(model.features)) throw new Error('feature order mismatch');
function scoreRow(x) {
  const s = model.init.slice();
  for (const t of model.trees) {
    let n = 0;
    while (t.f[n] >= 0) n = (x[t.f[n]] <= t.t[n]) ? t.l[n] : t.r[n];
    s[t.cls] += t.v[n];
  }
  return s;
}
function softmax(s) { const m = Math.max(...s), e = s.map(v => Math.exp(v - m)), z = e.reduce((a, b) => a + b, 0); return e.map(v => v / z); }
function iso(x, kx, ky) {
  if (x <= kx[0]) return ky[0]; if (x >= kx[kx.length - 1]) return ky[ky.length - 1];
  let lo = 0, hi = kx.length - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (kx[mid] <= x) lo = mid; else hi = mid; }
  return ky[lo] + (ky[hi] - ky[lo]) * (x - kx[lo]) / (kx[hi] - kx[lo]);
}
let maxP = 0, maxC = 0, maxD = 0;
const cal = model.calibration && model.calibration.p_long_stay;
fx.rows.forEach((x, i) => {
  const p = softmax(scoreRow(x));
  p.forEach((v, k) => { maxP = Math.max(maxP, Math.abs(v - fx.probs[i][k])); });
  const c = cal ? iso(p[4], cal.x, cal.y) : p[4];
  maxC = Math.max(maxC, Math.abs(c - fx.p_long_stay[i]));
  const d = p.reduce((a, v, k) => a + v * model.classes[k].days, 0);
  maxD = Math.max(maxD, Math.abs(d - fx.expected_days[i]) / 150);   // days scaled by the 150-day max so it is comparable to a probability
});
console.log(`rows=${fx.rows.length} max|dP|=${maxP.toExponential(2)} max|dP_long_stay|=${maxC.toExponential(2)} max|dExpDays|/150=${maxD.toExponential(2)}`);
if (Math.max(maxP, maxC, maxD) < 1e-5) console.log('PARITY PASS (< 1e-5)'); else { console.log('PARITY FAIL'); process.exit(1); }
