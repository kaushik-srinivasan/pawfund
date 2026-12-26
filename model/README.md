# demo/model - client-side need model (reusable scripts)

Needs: Python venv with `lightgbm pandas pyarrow scikit-learn numpy` (scratch venv: `scratch\venv`), node for the parity test.
Competition data is read from a path you pass (`--data`, default the local project copy; must contain `train/train.csv`, `test/test.csv`). It is never copied into `demo/`.

```
PY=scratch\venv\Scripts\python.exe
$PY train_export.py --cv      # trains, writes ../app/model.json + parity_fixture.json, runs grouped/random CV, allocation replay -> ../docs/*.parquet (about 2 min, n_jobs=2)
$PY whatif_check.py           # average what-if effects -> ../docs/validation_whatif.parquet, patches meta.whatif_avg_effect_pp in model.json
$PY make_synthetic_pets.py    # ../app/pets.json (24 fictional pets; numpy only, reads model.json)
node parity_test.js           # JS evaluator vs LightGBM on 200 synthetic rows; exit 1 if diff >= 1e-5
```
Order matters: `train_export.py --cv` first (re-creates model.json), then `whatif_check.py`, then `make_synthetic_pets.py`, then the parity test.
(`train_export.py` without `--cv` is a fast export only: no cv numbers in meta.)

Files: `pfmodel.py` (features, UI spec, what-if spec, tree export + numpy evaluator), `synth.py` (synthetic row generator, no real data),
`parity_fixture.json` (SYNTHETIC rows + LightGBM probabilities).

model.json contract: `go left if x[f] <= t` (inputs never NaN); leaf = node with `f == -1`; scores = `init[k]` + sum of leaf `v` for trees with `cls == k`;
`probs = softmax(scores)`; `p_long_stay = interp(probs[4], calibration.p_long_stay.x, .y)`; `expected_days = sum probs[k] * classes[k].days`.
Predictions are associations from historical listings, not causal estimates.
