/*!
 * Escape test for UI.avatarSvg / avatarFromInputs (common.js:163 sets innerHTML from this markup).
 * Run: node tests/avatar_escape.test.js   MIT License - Copyright (c) 2026 Kaushik Srinivasan.
 */
'use strict';
const assert = require('assert');
const E = require('../engine.js');
const root = { PawEngine: E };
root.window = root;
const fs = require('fs'), vm = require('vm'), path = require('path');
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'common.js'), 'utf8'), Object.assign(root, { console }));
const UI = root.PawUI || root.UI;
assert.ok(UI && UI.avatarSvg, 'UI.avatarSvg exported');
const evil = '"><img src=x onerror=window.__xss=1><script>alert(1)</script>';
const specs = [
  UI.avatarFromInputs({ Type: 2, MaturitySize: 2, FurLength: 1, n_colors: 2, Age: 5 }, evil),   // hostile pet name
  { species: evil, hue: evil, saturation: evil, size: evil, fur: evil, ears: evil, tail: evil, spots: evil, muzzle_light: evil, age_months: evil },
  { species: 'cat', hue: '12"><svg onload=1>', saturation: '1e9' },
  null, undefined, {}
];
let n = 0;
for (const spec of specs) {
  const svg = UI.avatarSvg(spec, spec && spec.px);
  // every tag in the output must be one of the known SVG elements, and no attribute may carry a quote-break
  const tags = svg.match(/<\/?([a-zA-Z0-9]+)/g).map(t => t.replace(/<\/?/, ''));
  for (const t of tags) assert.ok(['svg', 'circle', 'path', 'ellipse', 'polygon'].includes(t), 'unexpected tag ' + t + ' in ' + svg.slice(0, 120));
  assert.ok(!/onerror|onload|<script|<img/i.test(svg), 'hostile string reached markup');
  assert.ok(!/NaN/.test(svg), 'NaN leaked into markup');
  n++;
}
console.log('ok   - avatarSvg inert for ' + n + ' hostile/degenerate specs');
