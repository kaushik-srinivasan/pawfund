# Need-model validation (client-side compact LightGBM)

Task: predict PetFinder `AdoptionSpeed` (0 = same day ... 4 = not adopted after 100 days) from 18 listing features a shelter can type in
(no breed-ID table, no state, no photos, no text beyond length). Data: PetFinder.my Adoption Prediction train.csv (14,993 listings, 5,595
rescuers). Only model parameters and aggregates are published; the data is not redistributed.
Numbers: mean over 3 seeds x 5 folds. **grouped** = StratifiedGroupKFold by RescuerID (the honest estimate: a rescuer's listings never span
train and test); **random** = plain KFold (optimistic, because one rescuer's near-duplicate listings leak). Raw tables:
`validation_metrics.parquet`, `validation_summary.parquet`, `validation_allocation.parquet`, `validation_whatif.parquet`.

Model config (fixed up front, not tuned on these folds): 100 rounds x 5 classes, lr 0.06, max_depth 4, num_leaves 15, min_child_samples 40,
subsample 0.8, colsample 0.8, lambda 5. Export: 500 trees, `model.json` about 310 KB.

## 1. Accuracy and baselines
| Model | CV | QWK, nested thresholds on expected speed | QWK, plain argmax | AUC, "not adopted in 100 days" (class 4) |
|---|---|---|---|---|
| Compact LightGBM | **grouped** | **0.365** | 0.318 | **0.761** |
| Compact LightGBM | random | 0.391 | 0.339 | 0.788 |
| Logistic (same 18 features) | grouped | 0.317 | 0.269 | 0.737 |
| Logistic | random | 0.320 | 0.269 | 0.741 |
| Majority class | both | 0.000 | 0.000 | 0.500 |

Nested thresholds = cut points for QWK are fit on the other folds' out-of-fold predictions and applied to the held-out fold (no leakage).
Honest reading: the grouped long-stay AUC is **0.761**, a little below the richer model in `results/summary.txt` (0.767; includes breed IDs, state,
text SVD). Random KFold overstates AUC by about 0.027 and QWK by about 0.026, which is the rescuer leakage the grouped split removes.

## 2. Calibration of P(class 4), "100+ days"
| | grouped | random |
|---|---|---|
| ECE raw softmax (10 equal-width bins) | 0.0102 | 0.0213 |
| ECE after isotonic, cross-fitted (fit on other folds) | 0.0048 | 0.0045 |
| Brier raw (majority baseline 0.2016) | 0.1670 | 0.1602 |

Logistic baseline raw ECE: 0.0175 grouped. The softmax is already close to calibrated on rescuer-disjoint data; the shipped isotonic
knots (`calibration.p_long_stay`, 40 knots, fit on grouped out-of-fold predictions) tidy small bias. The displayed `p_long_stay` is that
calibrated value; `expected_days` uses the uncalibrated softmax. Base rate of class 4 is 28.0%.

## 3. Allocation replay (Impact evidence; grouped out-of-fold predictions, seed 0)
Question: if a fund can cover the top-k% of pets ranked by predicted long-stay risk, what share of covered pets truly were not adopted
within 100 days? Compared with a random pick and with age rules. 95% CI = 1,000 bootstrap resamples of whole rescuers (cluster bootstrap).
Base rate 28.0%. Recall = share of all class-4 pets that end up covered.

| Top k% covered | Model precision (95% CI) | Random | Oldest-first | Youngest-first | Model recall | Model minus random (95% CI), pp | Model minus oldest-first (95% CI), pp |
|---|---|---|---|---|---|---|---|
| 5% | 69.1% (65.3-73.0) | 24.7% | 32.9% | 15.6% | 12.3% | +44.5 (39.8-49.3) | +36.3 (30.7-42.0) |
| 10% | 62.8% (60.2-65.9) | 26.5% | 36.8% | 15.6% | 22.4% | +36.3 (32.7-40.2) | +25.9 (22.1-29.6) |
| 20% | 56.8% (54.4-59.3) | 27.1% | 39.6% | 15.6% | 40.6% | +29.5 (26.8-32.1) | +16.9 (14.2-19.5) |
| 30% | 51.6% (49.1-54.2) | 27.8% | 41.1% | 16.5% | 55.3% | +23.9 (21.7-26.0) | +10.7 (8.3-13.0) |
| 50% | 43.7% (40.9-46.2) | 27.9% | 38.0% | 18.0% | 78.0% | +15.8 (14.3-17.1) | +5.7 (4.3-7.0) |

"Youngest-first" (as requested) is a weak straw man: young animals are adopted fastest, so it does worse than random. The fairer rule of thumb is
**oldest-first**, and the model still beats it by 6-36 points of precision depending on k. Random precision wobbles around the 28% base rate
(sampling noise of one random draw). Caveats: (a) one historical dataset from one platform (Malaysia, 2018-19); (b) "truly class 4" is the
platform's outcome label, not a measure of real care cost; (c) a fund that covers these pets does not by itself change adoption; this shows
targeting quality only; (d) it is out-of-fold, never in-sample.

## 4. What-if levers (model associations, NOT causal)
The UI can re-score a profile with one lever changed (`model.json` meta `whatif`). Average modelled change in P(100+ days) over training rows
where the lever is applicable, with the share of those rows where the score improves:
| Lever (target) | Rows applicable | Mean change in p_long_stay | Share improved |
|---|---|---|---|
| PhotoAmt up to at least 5 | 69% | -3.4 pp | 91% |
| Description to about 400+ characters | 72% | -4.0 pp | 84% |
| Add one video | 96% | -0.6 pp | 94% |
| Dewormed = Yes | 44% | -0.2 pp | 67% |
| Vaccinated = Yes (EXCLUDED from the UI) | 61% | +0.5 pp | 25% |
| Sterilized = Yes (EXCLUDED from the UI) | 79% | +7.1 pp | 6% |

These are statistical associations in historical listings. Listings with more photos and fuller text may differ in unobserved ways (more
engaged rescuers, better animals), so adding a photo does not necessarily cut a pet's stay by the shown amount. Vaccinated and Sterilized
are excluded because the model scores them as slightly worse / much worse (sterilised pets in the data are older: median 12 vs 2 months, and
the confound is not fully removed by the other features); presenting "spay your pet to lower risk" from this model would be misleading, even
though both are good welfare practice. They remain model inputs. The listed vs excluded split is in `model.json` meta (`whatif`, `whatif_excluded`).

## 5. Parity (JS evaluator vs original LightGBM)
`node demo/model/parity_test.js` on 200 synthetic rows: max abs diff in probabilities 1.8e-9, in calibrated p_long_stay 3.5e-9, in expected days
(scaled /150) 1.5e-9 (threshold 1e-5: PASS). Run locally once on 400 real rows (fixture kept outside demo/): 1.8e-9 / 6.8e-9 / 1.5e-9, also PASS.

## 6. Feature notes
`mixed_breed` = 1 if Breed1 is 307 (Mixed Breed), or Breed2 is set and differs from Breed1, or the cat is Domestic Short/Medium/Long Hair
(IDs 264-266, non-pedigree). `n_colors` = number of non-empty Color1-3 (min 1). `rescuer_listings` = number of listings by that rescuer in the competition
train+test files (label-free; in the UI "listings by this rescuer/shelter"). `desc_len`/`desc_words` from the description text. Photos/videos
counts are numbers only. All 18 requested features were kept; nothing dropped. Missing: breed identity, state, colour identity, name, text
content (these need lookup tables or NLP; the richer baseline that includes breed IDs, state and text SVD reaches grouped AUC 0.767 vs 0.761 here, per `results/summary.txt`).
