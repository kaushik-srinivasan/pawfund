# PawFund

Need-aware giving for pet shelters, built for the PetFinder.my "AI Fur Good" Kaggle hackathon. A donor page ranks pets by a modelled funding gap
and routes part of each gift to high-need, low-attention pets. The model is a compact tree ensemble that runs in the browser: no server, no account, no database.

**Live demo:** https://kaushik-srinivasan.github.io/pawfund/app/ - fictional pets; card checkout, receipts and the ledger are SIMULATED (nothing is charged);
sponsor matching and payout are not built.

**Kaggle notebook:** https://www.kaggle.com/code/kaushikkaushik/pawfund-need-model

**Walkthrough video (3 min or less):** https://youtu.be/gwPmBv46FIk

## What is here
| Folder | Contents |
|---|---|
| `app/` | The static demo: add-a-pet (need score, funding gap, profile fixes, share card), give (ranked pets, simulated checkout, ledger, abuse-test panel) and an embeddable widget. `app/tests/` holds the node tests and a headless-Chrome end-to-end test. |
| `model/` | Training and export scripts for the browser model, the Python-vs-JavaScript parity test, the synthetic-pet generator. |
| `notebook/` | The Kaggle notebook (rescuer-grouped validation, baselines, calibration, allocation replay) and its generator. |
| `docs/` | Validation tables and impact notes. |
| `cost_sheet.md`, `costsheet.py` | Hosting and inference cost per 1,000 monthly users, with sensitivity. |

## Run it locally
```
cd app
python -m http.server 8000      # then open http://127.0.0.1:8000/
node tests/engine.test.js       # unit tests (no dependencies)
node tests/e2e_headless.mjs     # end-to-end test (needs Chrome and Python)
```

## Donation planning
[Try the monthly calculator](https://kaushik-srinivasan.github.io/pawfund/app/planner.html) to vary donor response, gift size and fees. All scenarios are illustrative. See notebook section 12 for grouped sensitivity tests.

## Data
The competition data is NOT included in this repository and must not be added. The app ships tree parameters, aggregates and 24 invented pets.
Nothing here queries the live PetFinder.my site.

## Licences
Code: MIT (`LICENSE`). Written documentation: CC BY 4.0. Credits: `ATTRIBUTION.md`.
