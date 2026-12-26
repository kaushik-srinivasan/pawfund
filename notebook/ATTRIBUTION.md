# Attribution (notebook)

**The notebook's code is written from scratch; no code was copied from any other notebook or repository.** It reuses our own project code (`demo/model/`: feature builder, tree export, numpy evaluator, validation harness).
We studied public Kaggle notebooks for the PetFinder.my AI Fur Good competition and credit the IDEAS below. All credited notebooks showed an Apache 2.0 licence panel when we checked (2026-12-25);
the linked GitHub repo we looked at is MIT. Authors can change a panel later. Ideas are not copyrightable, but we credit them anyway. If any code is ever copied, keep the source's licence notice and list it here.

| Idea / pattern we adopted | Credited notebook(s) | Licence panel |
|---|---|---|
| Grouped-vs-random CV harness (RescuerID-grouped folds; random folds inflate AUC) | adrianmcmahon, "AI Fur Good: Who Needs Funding Most? Starter EDA" (https://www.kaggle.com/code/adrianmcmahon/ai-fur-good-who-needs-funding-most-starter-eda) | Apache 2.0 |
| Rescuer-cluster bootstrap confidence intervals | parajulitilaks, "HomeSooner" (https://www.kaggle.com/code/parajulitilaks/homesooner-in-browser-adoption-model; repo github.com/parajulitilak/homesooner, MIT); yassineelkhattam, "SecondChance Match" (https://www.kaggle.com/code/yassineelkhattam/secondchance-match-rehoming-urgency-grouped-cv) | Apache 2.0 (+ MIT repo for HomeSooner) |
| Python-vs-browser parity tests | ravibatchu, "PawPledge: Zero-Cost Browser ML Widget" (https://www.kaggle.com/code/ravibatchu/pawpledge-zero-cost-browser-ml-widget-petfinder); khamalputra, "StayFund" (https://www.kaggle.com/code/khamalputra/stayfund); parajulitilaks, "HomeSooner" | Apache 2.0 |
| Expected days in care from speed-class probabilities | monya1, "How Much Will This Pet Cost?" (https://www.kaggle.com/code/monya1/ai-fur-good-how-much-will-this-pet-cost) | Apache 2.0 |
| Tree-ensemble to JSON export for in-browser inference | ravibatchu; khamalputra | Apache 2.0 |

## Notebook-specific notes
* **Data:** PetFinder.my Adoption Prediction and Pawpularity files from the competition, used under the Competition Rules (competition / non-commercial use). They are read from `/kaggle/input/` only and are not redistributed; the notebook saves only model parameters and aggregates.
* **Libraries (own licences):** LightGBM (MIT), scikit-learn (BSD-3), pandas (BSD-3), numpy (BSD-3), matplotlib (matplotlib licence, BSD-style), pyarrow (Apache 2.0).
* **Metrics and methods** (QWK, AUC, isotonic regression, GroupKFold-style splitting, bootstrap) are standard techniques, not credited to a single source. No literature is cited in the notebook because none has been opened and read for it; the cost-sheet inputs that are only assumptions are listed in its last section.
* **Our own licence:** code MIT, written text CC BY 4.0 (see `LICENSE`).
