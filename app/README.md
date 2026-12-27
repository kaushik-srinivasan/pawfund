# PawFund static demo app (client-side only)

Vanilla HTML/CSS/JS, no build step, no framework, no CDN or other network calls at runtime. MIT licensed (see `LICENSE`).
Fictional pets, simulated payments. The model is `model.json` (LightGBM trees exported as JSON); every score is computed in the page.

## Serve it
```
cd demo/app
python -m http.server 8000      # then open http://localhost:8000/
```
Any static host works (GitHub Pages, Hugging Face static Space). `file://` also works: browsers block `fetch()` of local JSON,
so the pages fall back to `data.js` (built by `python tools/embed.py`; re-run it whenever `model.json` or `pets.json` change.
The unit tests fail if `data.js` is stale). `data.js` is never downloaded over http(s).

## Pages
| Page | What it does |
|---|---|
| `index.html` | **Add a pet**: form generated from `model.ui`, free-text description (length/words measured client-side), Need score (P(100+ days), isotonic-calibrated), expected extra care-days x editable cost/day = funding gap, top 3 what-if profile fixes (model association, not causal), template campaign text, gift ladder, canvas share card -> PNG. "Try an edge case" buttons (empty form, age 0 / 240, huge fee, invalid numbers, very long text, Malay/Tamil/Chinese). "About the model" panel (no appeal score: flags carry no signal) with an editable days-per-class assumption table. |
| `give.html` | **Give**: 24 fictional pets ranked by remaining funding gap, RM3/5/10/custom gifts, SIMULATED checkout (only test card 4242 4242 4242 4242; fields are cleared at once, never stored or sent), receipt with the pooled split arithmetic (default 70% named pet / 30% shared pool), ledger in `localStorage`, "Reset demo". Safeguards panel + abuse test panel (`?demo=abuse`, add `&autorun=1` to run all attacks on load). `?pet=ID&amount=5` opens checkout directly (used by the widget). |
| `widget-demo.html` | Fake listing site of our own design ("Tails & Homes") embedding `<script src="widget.js" data-pet="fic-24" data-base="">`. The widget renders in a Shadow DOM. Optional attributes: `data-cur`, `data-per-day`. |

## Files
`engine.js` (UMD, no DOM: tree eval, calibration, what-if, formatting, money split, ledger, ranking, SHA-256, proof-of-work, rate limiter, simulated server gate, test-card check) ·
`common.js` (loader, settings, EN/short-MS strings, SVG avatars) · `add.js` · `give.js` · `widget.js` · `style.css` · `model.json`, `pets.json` (from the model lane) · `tests/engine.test.js` · `tools/weigh.py`, `tools/embed.py`.

## Safeguards (all simulated client-side; the real Worker design is documented, not deployed)
honeypot field - per-session rate limit (5 gifts / 10 min, sessionStorage) - proof-of-work (SHA-256, 16 leading zero bits, bound to pet+amount+time, 5 min TTL; solved with an in-page SHA-256 loop and verified with `crypto.subtle`) -
replayed-token rejection (used-token set) - per-pet velocity cap (8 gifts / 10 min / pet across sessions).
Client-side checks can be bypassed by a determined attacker; the real design repeats them in a serverless Worker + KV store.

## Tests and page weights
```
node tests/engine.test.js        # 34 tests, no dependencies (tree eval vs pets.json and the LightGBM parity fixture, edge inputs, PoW, limits, ledger/split sums)
node tests/e2e_headless.mjs      # real headless Chrome end-to-end (132 checks, ~2 min): loads, edge inputs, gift flow, widget, 360px, no-JS, slow 3G; see docs/test_report.md
python tools/weigh.py            # bytes per file (raw + gzip) and per-page budget check (600 KB excl. model.json)
```
Current weights (bytes, raw): engine.js 33.5k, add.js 21.5k, give.js 22.5k, common.js 10.6k, style.css 8.6k, give.html 6.7k, index.html 6.3k, widget.js 5.7k, widget-demo.html 4.4k,
pets.json 28.7k, model.json 318k (excluded from budget). Heaviest page (give.html + assets + pets.json) is about 112 KB raw / 34 KB gzip. Run `tools/weigh.py` for the live numbers.

## Notes
- No photos anywhere; avatars are generated SVG. An optional photo on the Add page stays in the tab (only decorates the share card), is never uploaded and is not read by the model.
- Language selector: English plus short Malay strings for key labels (nice-to-have).
- Nothing here contacts, copies or imitates petfinder.my.
