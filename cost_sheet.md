# Cost per 1,000 monthly active users vs funds (built by costsheet.py)

Currency USD (the demo UI shows RM for fictional pets). **MEASURED** = computed from `app/` or by running `app/tools/bench_infer.js`. **ASSUMED** = modelling choice. Donor conversion, gift sizes, gifts per donor and session counts are labelled ASSUMPTIONS with a range and a sensitivity table; the card fee and host limits are SOURCED (links below). Nothing here is observed revenue: no live payments exist.

## Measured inputs

- Page weight (gzip, files actually fetched; headers excluded): index.html (add a pet): 101.6 KiB in 7 requests; give.html (donor): 101.7 KiB in 7 requests; widget-demo.html (3 widgets): 93.8 KiB in 6 requests.
- model.json: 310.8 KiB raw / 68.9 KiB gzip (500 trees). pets.json: 5.1 KiB gzip. Both fetched once per page load by common.js and browser-cached after.
- Session bytes (ASSUMED flow add-a-pet -> give, plus 800 B/request headers ASSUMED): 118.3 KiB with browser cache (9 requests), 214.2 KiB without (14 requests).
- Client inference: 26.8 ms per 1,000 pets (full predict path), 21.5 ms trees only; model.json parse 3.6 ms (v24.18.0, 11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz, CPU only; browser speed not measured).

### Page table (MEASURED)

| page                         |   requests |   code_raw |   code_gz |   data_gz |   total_gz |   total_gz_with_headers |
|:-----------------------------|-----------:|-----------:|----------:|----------:|-----------:|------------------------:|
| index.html (add a pet)       |          7 |      81812 |     28183 |     75808 |     103991 |                  109591 |
| give.html (donor)            |          7 |      83828 |     28308 |     75808 |     104116 |                  109716 |
| widget-demo.html (3 widgets) |          6 |      55194 |     20198 |     75808 |      96006 |                  100806 |

## Assumed inputs

- Processor fee: 2.9% + $0.30 per transaction = Stripe's published domestic-card list price ([source](https://stripe.com/pricing), fetched 2026-12-25). Nonprofit or Malaysian rates may differ. The app simulates payment and shows no fee.
- Sessions per MAU per month: 2 (stress 6): ASSUMPTION, no source.
- Donor conversion 0.5% / 1.5% / 3.0% of MAU per month and gift $3 / $4 / $5: ASSUMPTIONS (ranges 0.5-3% and $1-10), not measurements. Only loose anchor: a secondary summary of M+R Benchmarks reports ~1.6% of US nonprofit-site visitors donate ([iDonate](https://www.idonate.com/blog/how-is-your-donation-experience-stacking-up-to-benchmarks); the M+R PDF was not read). M+R's average online gift is $88 on mobile and $168 on desktop ([M+R](https://mrbenchmarks.com/website-performance)), so a $3-5 micro-gift has no benchmark at all. Treat every funds figure as a scenario, not a forecast.
- LLM comparison: 5 calls/user/mo, 1500 in / 500 out tokens, $0.3/M in, $1.5/M out (illustrative) = $0.0060 per user/mo.

Full provenance table: `cost_sheet_inputs.parquet`.

## Hosting: bandwidth per 1,000 MAU per month vs free limits

Bandwidth = 1,000 MAU x sessions x bytes per session. Free-tier limits come from the provider docs fetched 2026-12-25 (links: [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits), [Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/), [Cloudflare Pages](https://developers.cloudflare.com/pages/functions/pricing/)); Hugging Face is unverified. Limits change; re-check at deploy time.

| host                                     | scenario                                 | gb_per_1k_mau_month   | limit                                                                                                                   | max_mau_within_limit   |
|:-----------------------------------------|:-----------------------------------------|:----------------------|:------------------------------------------------------------------------------------------------------------------------|:-----------------------|
| GitHub Pages (public repo)               | 2 sessions/MAU, browser cache            | 0.2423                | 100 GB/month soft bandwidth, 1 GB recommended repo size (GitHub docs, checked 2026-12-25)                               | 412680                 |
| GitHub Pages (public repo)               | 2 sessions/MAU, no cache (worst)         | 0.4386                | 100 GB/month soft bandwidth, 1 GB recommended repo size (GitHub docs, checked 2026-12-25)                               | 227990                 |
| GitHub Pages (public repo)               | 6 sessions/MAU, no cache (stress)        | 1.3158                | 100 GB/month soft bandwidth, 1 GB recommended repo size (GitHub docs, checked 2026-12-25)                               | 75996                  |
| Hugging Face static Space                | 2 sessions/MAU, browser cache            | 0.2423                | UNVERIFIED: no figure found in the docs fetched; check at deploy time                                                   | n/a                    |
| Hugging Face static Space                | 2 sessions/MAU, no cache (worst)         | 0.4386                | UNVERIFIED: no figure found in the docs fetched; check at deploy time                                                   | n/a                    |
| Hugging Face static Space                | 6 sessions/MAU, no cache (stress)        | 1.3158                | UNVERIFIED: no figure found in the docs fetched; check at deploy time                                                   | n/a                    |
| Cloudflare Pages (free)                  | 2 sessions/MAU, browser cache            | 0.2423                | static asset requests free and unlimited (Cloudflare Pages docs, checked 2026-12-25); 20,000 files, 25 MiB/file on Free | n/a                    |
| Cloudflare Pages (free)                  | 2 sessions/MAU, no cache (worst)         | 0.4386                | static asset requests free and unlimited (Cloudflare Pages docs, checked 2026-12-25); 20,000 files, 25 MiB/file on Free | n/a                    |
| Cloudflare Pages (free)                  | 6 sessions/MAU, no cache (stress)        | 1.3158                | static asset requests free and unlimited (Cloudflare Pages docs, checked 2026-12-25); 20,000 files, 25 MiB/file on Free | n/a                    |
| Cloudflare Worker free (arch B API only) | API requests, 20 per MAU/month (ASSUMED) | n/a                   | Workers Free: 100,000 requests/day (Cloudflare docs, checked 2026-12-25); modelled as requests, not bytes               | 150000                 |

## Sensitivity: net funds per 1,000 MAU per month (USD, 1.3 gifts/donor, no batching)

Conversion and gift size are the two least-known inputs; net funds move roughly proportionally to both, so a 10x error in either is a 10x error in funds (hosting cost is unaffected).

| conversion of MAU   |   gift $1 |   gift $3 |   gift $4 |   gift $5 |   gift $10 |
|:--------------------|----------:|----------:|----------:|----------:|-----------:|
| 0.1%                |      0.87 |      3.4  |      4.66 |      5.92 |      12.23 |
| 0.5%                |      4.36 |     16.98 |     23.3  |     29.61 |      61.16 |
| 1.5%                |     13.08 |     50.95 |     69.89 |     88.82 |     183.5  |
| 3.0%                |     26.17 |    101.91 |    139.78 |    177.65 |     366.99 |

## At 10,000 MAU (per 1,000 users)

|   mau | scenario    | arch                                 |   cost_per_1k |   gross_funds_per_1k |   processor_fees_per_1k |   net_funds_per_1k |   margin_per_1k |   cost_pct_of_net |
|------:|:------------|:-------------------------------------|--------------:|---------------------:|------------------------:|-------------------:|----------------:|------------------:|
| 10000 | pessimistic | A static + client-side ML (proposed) |           0.1 |                   15 |                    1.94 |              13.07 |           12.97 |              0.77 |
| 10000 | pessimistic | B static + free Worker API           |           0.1 |                   15 |                    1.94 |              13.07 |           12.97 |              0.77 |
| 10000 | pessimistic | C hosted LLM API chain (comparison)  |           6.1 |                   15 |                    1.94 |              13.07 |            6.97 |             46.69 |
| 10000 | base        | A static + client-side ML (proposed) |           0.1 |                   78 |                    8.11 |              69.89 |           69.79 |              0.14 |
| 10000 | base        | B static + free Worker API           |           0.1 |                   78 |                    8.11 |              69.89 |           69.79 |              0.14 |
| 10000 | base        | C hosted LLM API chain (comparison)  |           6.1 |                   78 |                    8.11 |              69.89 |           63.79 |              8.73 |
| 10000 | optimistic  | A static + client-side ML (proposed) |           0.1 |                  225 |                   20.03 |             204.98 |          204.88 |              0.05 |
| 10000 | optimistic  | B static + free Worker API           |           0.1 |                  225 |                   20.03 |             204.98 |          204.88 |              0.05 |
| 10000 | optimistic  | C hosted LLM API chain (comparison)  |           6.1 |                  225 |                   20.03 |             204.98 |          198.88 |              2.98 |
| 10000 | base+wallet | A static + client-side ML (proposed) |           0.1 |                   78 |                    4.21 |              73.79 |           73.69 |              0.14 |
| 10000 | base+wallet | B static + free Worker API           |           0.1 |                   78 |                    4.21 |              73.79 |           73.69 |              0.14 |
| 10000 | base+wallet | C hosted LLM API chain (comparison)  |           6.1 |                   78 |                    4.21 |              73.79 |           67.69 |              8.27 |

## Scale check (arch A, base): cost stays ~fixed; per-1k cost falls with scale

|    mau | scenario   | arch                                 |   cost_per_1k |   gross_funds_per_1k |   processor_fees_per_1k |   net_funds_per_1k |   margin_per_1k |   cost_pct_of_net |
|-------:|:-----------|:-------------------------------------|--------------:|---------------------:|------------------------:|-------------------:|----------------:|------------------:|
|   1000 | base       | A static + client-side ML (proposed) |          1    |                   78 |                    8.11 |              69.89 |           68.89 |              1.43 |
|  10000 | base       | A static + client-side ML (proposed) |          0.1  |                   78 |                    8.11 |              69.89 |           69.79 |              0.14 |
| 100000 | base       | A static + client-side ML (proposed) |          0.01 |                   78 |                    8.11 |              69.89 |           69.88 |              0.01 |

## Reading it

- Hosting + inference for the proposed design is ~$0 variable. At 2 sessions/MAU a cached 1,000-MAU month moves about 242 MB; the worst no-cache stress case 1.32 GB, i.e. the GitHub Pages 100 GB/month soft cap would allow roughly 75,996 MAU even then.
- The dominant loss is payment processing: small gifts pay a fixed ~$0.30 fee. Wallet top-ups / batched gifts (scenario base+wallet) cut it; this is a design lever, not a rounding error.
- Client-side scoring costs the donor's device milliseconds (26.8 ms per 1,000 pets) and the operator nothing; the LLM chain row scales linearly with users and is the reason client-side inference scores higher on Operating Cost.
- Funds are modelled, not observed: no live payments exist. Conversion, gift size and gifts per donor are assumptions (see the sensitivity table); only the fee and host limits are sourced.
- Writeup mapping (`writeup.md` section 5): the cost table there is arch A base at 1,000 / 10,000 / 100,000 MAU and arch C at 10,000 MAU (cost_per_1k and cost_pct_of_net columns); the funds table is the gross/net columns for the pessimistic, base and optimistic scenarios. 'Active users' = MAU here. Re-running this script re-measures the Node benchmark, so the ms figure can drift by a little; `docs/bench_infer.json` holds the figure the writeup quotes.
