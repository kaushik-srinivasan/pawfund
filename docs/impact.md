# PawFund: impact case and honest limits

License: CC BY 4.0. The demo uses fictional pets; nothing here is live.

## Who pays, and where the money goes (design only)
Donors give small gifts (a day, a week or a month of care) through an embeddable widget on a PetFinder.my listing page. Optional sponsors could pledge to match. Gifts go through a standard processor into a pooled fund held by PetFinder.my or a fiscal sponsor, which pays shelters and rescuers against care it can verify. By default 70% of each gift is named for the pet the donor chose (adjustable); the other 30% goes to a shared pool split among high-need, low-attention pets in proportion to remaining need. No platform cut is modelled (a policy choice for PetFinder.my); processor fees are in `cost_sheet.md`.

## What is simulated
- **Payments:** the checkout accepts only a test card number. No processor is called and no money moves.
- **Sponsor matching:** not implemented; described only.
- **Payout to shelters or rescuers:** not implemented. The ledger lives in the browser.
- **Donor behaviour and funds raised:** conversion and gift sizes in the cost sheet are labelled assumptions with ranges and a sensitivity table, not observations (table below).

## Funds model (MODELLED ASSUMPTIONS, not results)

The 2.9% + $0.30 fee is Stripe's published domestic-card list price; conversion, gift size and gifts per donor are labelled assumptions with ranges (0.5-3%, $1-10) and a sensitivity table in `cost_sheet.md`. Only loose anchor: ~1.6% of US nonprofit-site visitors donate (secondary summary of M+R Benchmarks); M+R's average online gift ($88 mobile) has no micro-gift equivalent.
Per 1,000 monthly active users per month, from `cost_sheet_inputs.parquet` and `cost_sheet.parquet` (card fee 2.9% + $0.30 per transaction):

| Scenario | Donors | Gifts per donor | Gift | Gross | Net of fees |
|---|---|---|---|---|---|
| Pessimistic | 0.5% | 1.0 | $3 | $15 | $13.07 |
| Base | 1.5% | 1.3 | $4 | $78 | $69.89 |
| Optimistic | 3.0% | 1.5 | $5 | $225 | $204.98 |

Per-transaction fees take $8.11 of the $78 base gross. Batching three gifts per charge (a wallet top-up, a design hypothesis) lifts base net to $73.79. These are modest sums per user. The viability argument is near-zero running cost ($0 variable; about $1 a month for an optional domain) plus targeting, not large revenue. The LLM-API comparison design would cost about $6 per 1,000 users per month, which is 8.7% of base net at 10,000 MAU.

## Need model, with numbers from `validation.md`
The model predicts PetFinder `AdoptionSpeed` from 18 fields a shelter can type, in the browser. Data: PetFinder.my Adoption Prediction (14,993 listings, 5,595 rescuers). Folds are grouped by rescuer so one rescuer's listings never span train and test (near-duplicates across rescuers may); random folds overstate AUC by about 0.027 for this compact model (0.051 for the richer notebook baseline).
- Not adopted within 100 days: grouped AUC 0.761 (logistic baseline 0.737; majority class 0.500).
- Quadratic weighted kappa 0.365 (nested thresholds); logistic 0.317.
- Richer notebook baseline (text + tabular LightGBM, `results/nb_run/`, the notebook's own run): grouped nested QWK 0.382, long-stay AUC 0.769. The browser model gives up 0.008 AUC. `rescuer_listings` is counted over train+test files (no labels).
- Calibration: expected calibration error 0.0048 after cross-fitted isotonic (0.0102 raw). Base rate of class 4 is 28.0%.

## Allocation replay: the viability argument
If a fund can cover the top k% of pets ranked by predicted long-stay risk, how many of them truly were not adopted within 100 days? Out-of-fold predictions, with 95% intervals from a bootstrap over whole rescuers:

| Top k% | Model precision | Random | Oldest-first | Model minus random (pp) | Model minus oldest-first (pp) |
|---|---|---|---|---|---|
| 10% | 62.8% (60.2-65.9) | 26.5% | 36.8% | +36.3 (32.7-40.2) | +25.9 (22.1-29.6) |
| 20% | 56.8% (54.4-59.3) | 27.1% | 39.6% | +29.5 (26.8-32.1) | +16.9 (14.2-19.5) |

Need-ranking beats random and an age rule, with intervals that exclude zero, so a limited fund is better targeted. This shows targeting only, not that funding changes adoption.

## Safeguards against bots and abuse
**In the demo now (client-side only; the `?demo=abuse` panel fires 7 simulated attacks at an isolated sandbox and all 7 are blocked, e.g. an 8-gift burst gives 5 accepted and 3 refused; there is no bot classifier, so no precision or recall exists):** a hidden honeypot field; a 16-bit proof-of-work token bound to pet and amount, with expiry and replay burn; a per-session rate limit (5 gifts per 10 minutes); a per-pet velocity cap (8 gifts per 10 minutes). Their state sits in browser storage, so a determined attacker can bypass them. They demonstrate the design; they are not security.
**A real Worker would add:** server-held replay and velocity counters keyed by hashed IP; signed server-issued challenges; Cloudflare Turnstile; processor fraud tools (3-D Secure, card-testing detection); verified shelter identity before any payout; a refund and chargeback reserve.

## Limits and honesty
- Long stay is a proxy for need, not a measure of real care cost.
- What-if levers (more photos, longer text) are associations, not causal effects. Vaccinated and Sterilized are excluded from the UI because the model scores them as worse, likely an age confound.
- The Pawpularity metadata flags carry essentially no signal beyond the mean (LightGBM RMSE 20.584 vs 20.588 for the mean), so there is no appeal score.
- CLIP image features (notebook experiment only; the shipped app uses no photos or CLIP) improved grouped CV over the text + tabular baseline: QWK 0.3822 to 0.4377 (ViT-B/32) / 0.4537 (ViT-L/14); long-stay AUC 0.7693 to 0.7996 / 0.8093; Pawpularity RMSE 20.59 to 17.97 / 17.45; CIs exclude zero. Bootstrap CIs are seed 0 only; the baseline is the notebook's own run (earlier quoted 0.3834 / 0.7669 from the first Kaggle run). None of this changes the allocation replay or any app figure, which rest on the 18-field model.
- Survivorship: only shelters that listed on the platform are in the data.
- Data is Malaysia, 2018-19, from one platform. Rates, species mix and donor behaviour may have shifted.
- Donor inputs in the cost sheet are assumptions; `cost_sheet.md` marks measured vs assumed.

## Pilot and A/B design for PetFinder.my
1. **Shadow phase (no donors):** score new listings, record later outcomes, and check calibration on current data.
2. **Randomised pilot:** randomise at rescuer level (a rescuer's listings share a style), showing the widget on half. Outcomes: days to adoption, adoption within 100 days, gifts, funds per pet. Guardrail: unfunded pets in treated rescuers must not wait longer.
3. **Allocation test:** for pooled money, compare need-ranked allocation against oldest-first, with outcome and a fairness check across species and age.
4. **Pre-register** metrics and stopping rule, size the sample from pilot variance, publish aggregates.
