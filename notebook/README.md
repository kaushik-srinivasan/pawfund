# PawFund need model: public notebook (draft, NOT published)

`pawfund_model.ipynb` is the data-science notebook behind the PawFund demo for the PetFinder.my "AI Fur Good" hackathon.
It is written to run end to end as a **public Kaggle notebook** attached to the competition, and also locally.
Status: draft; nothing here has been uploaded to Kaggle or GitHub.

## What it does
Baselines (constant mean, ridge, LightGBM tabular, LightGBM + text) with rescuer-grouped vs random folds; QWK with nested thresholds, AUC for "not adopted in 100 days", RMSE;
rescuer-cluster bootstrap CIs; error analysis (species, rescuer size, age, calibration); what did not work (Pawpularity flags, text, random folds); the compact 18-feature in-browser model with
isotonic calibration, JSON tree export and a numpy-vs-LightGBM parity check; need -> expected care days -> funding gap and a top-k% allocation replay; a table comparing this run with our reference numbers.
Section 7 reports a static CLIP image-feature cross-validation result (from `results/clip_cv`, computed offline, not recomputed in the notebook; the app does not use CLIP).

## How to run
**On Kaggle:** add the competition data (the notebook reads only `/kaggle/input/`, finds the CSVs by column names, never descends into image folders), turn Internet off, run all. No GPU needed.

**Locally:**
```
pip install lightgbm scikit-learn pandas pyarrow matplotlib nbconvert ipykernel
set PAWFUND_LOCAL_DATA=<folder with the competition CSVs (adoption train/test, pawpularity train)>
set PAWFUND_OUT=<output folder>            (default ./pawfund_out)
jupyter nbconvert --to notebook --execute pawfund_model.ipynb
```
Environment variables: `PAWFUND_LOCAL_DATA` (data folder, default `job/data`), `PAWFUND_OUT`, `PAWFUND_NJ` (threads, default min(4, cores)), `PAWFUND_FAST=1` (smoke mode: 1 seed, a third of the
rescuers, fewer trees and bootstrap draws; fast, but its numbers are NOT the reported ones).

## Runtime
Full run: 3 seeds x 5 folds x {grouped, random}, 1,000 bootstrap draws. Measured wall-clock is recorded in `RUN_NOTES.md` (full run on 2 threads). Smoke mode: about 1 minute. RAM under 2 GB. No GPU, no internet.

## Outputs (aggregates only)
Parquet tables (baseline metrics and summary, bootstrap CIs, error analysis, calibration deciles, compact-model metrics, what-if, allocation replay, reproduction check, Pawpularity RMSE),
`model.json` (fitted tree parameters + calibration knots), `run_info.json`. Written to `/kaggle/working` on Kaggle.

## What is excluded (on purpose)
* **No competition data is copied or saved**: no listing rows, descriptions, photos or identifiers; predictions stay in memory. The data stays under the competition rules.
* No live PetFinder.my access of any kind; no external downloads; no accounts, keys or credentials.
* CLIP embeddings are not computed here (section 7 quotes the offline result only).
* The browser evaluator (`demo/app/engine.js`) and its node parity test live in the demo repo, not in this notebook.

## Files
`pawfund_model.ipynb` the notebook (generated) · `build_notebook.py` its generator (cell sources are plain text there) · `ATTRIBUTION.md` credited ideas · `LICENSE` MIT for code (text is CC BY 4.0) · `RUN_NOTES.md` how the executed copy was produced.

