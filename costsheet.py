# SPDX-License-Identifier: MIT
"""Cost per 1,000 monthly-active users vs expected funds raised (AI Fur Good / PawFund demo).

Provenance is explicit: every input is tagged MEASURED (computed here from the files in app/ or by running
app/tools/bench_infer.js) or ASSUMED (a modelling choice; replace with a cited source before relying on it).
Donor conversion, gift sizes, session counts and the LLM price are ASSUMPTIONS (ranges + sensitivity below), not measurements.
The card fee and free-tier limits are SOURCED (links in SRC below, fetched 2026-12-25).

Re-run:  python costsheet.py
Writes:  cost_sheet.md, cost_sheet.parquet (scenario table), cost_sheet_inputs.parquet (provenance),
         cost_sheet_hosting.parquet (bandwidth math per host).   Needs: pandas, pyarrow, tabulate (optional), node (for inference timing).
"""
import gzip, importlib.util, json, re, subprocess, shutil
from pathlib import Path
import pandas as pd

HERE = Path(__file__).parent
APP = HERE / "app"

# ------------------------------------------------------------------ MEASURED: page weights, requests
spec = importlib.util.spec_from_file_location("weigh", APP / "tools" / "weigh.py")
weigh = importlib.util.module_from_spec(spec); spec.loader.exec_module(weigh)   # reuse its size() (raw, gzip-9)
def sz(name):
    return weigh.size(str(APP / name))          # (raw_bytes, gzip9_bytes)

def html_assets(page):
    """Files a page fetches on load: itself + <link rel=stylesheet href> + <script src>; <a href> (LICENSE) is not fetched."""
    t = (APP / page).read_text(encoding="utf-8")
    files = [page] + re.findall(r'<link[^>]+rel="stylesheet"[^>]+href="([^"#?:]+)"', t) \
                   + re.findall(r'<script[^>]+src="([^"#?:]+)"', t)
    return list(dict.fromkeys(files))           # dedupe (widget.js is referenced three times, fetched once)

# data fetched by common.js loadData() (model.json + pets.json); widget.js additionally loads engine.js + common.js dynamically
DATA_FETCH = ["model.json", "pets.json"]
PAGES = {
    "index.html (add a pet)": html_assets("index.html"),
    "give.html (donor)": html_assets("give.html"),
    "widget-demo.html (3 widgets)": html_assets("widget-demo.html") + ["engine.js", "common.js"],
}
HDR = 800        # ASSUMED bytes of HTTP request+response headers per request (HTTP/2-compressed order of magnitude)

def bundle(files):
    return dict(requests=len(files), raw=sum(sz(f)[0] for f in files), gz=sum(sz(f)[1] for f in files))

page_rows = []
for p, code in PAGES.items():
    b_code, b_data = bundle(code), bundle(DATA_FETCH)
    page_rows.append(dict(page=p, code_files=", ".join(code), requests=b_code["requests"] + b_data["requests"],
                          code_raw=b_code["raw"], code_gz=b_code["gz"], data_gz=b_data["gz"],
                          total_gz=b_code["gz"] + b_data["gz"], total_gz_with_headers=b_code["gz"] + b_data["gz"] + HDR * (b_code["requests"] + b_data["requests"])))
pages = pd.DataFrame(page_rows)
MODEL_RAW, MODEL_GZ = sz("model.json"); PETS_RAW, PETS_GZ = sz("pets.json")

# session = add-a-pet page then give page (ASSUMED flow). Cached = shared assets (css, engine, common, model, pets) reused.
idx, giv = PAGES["index.html (add a pet)"], PAGES["give.html (donor)"]
give_delta = [f for f in giv if f not in idx]
S_CACHED = (bundle(idx)["gz"] + bundle(DATA_FETCH)["gz"] + bundle(give_delta)["gz"]
            + HDR * (len(idx) + len(DATA_FETCH) + len(give_delta)))
S_NOCACHE = (bundle(idx)["gz"] + bundle(giv)["gz"] + 2 * bundle(DATA_FETCH)["gz"]
             + HDR * (len(idx) + len(giv) + 2 * len(DATA_FETCH)))
REQ_CACHED = len(idx) + len(DATA_FETCH) + len(give_delta)
REQ_NOCACHE = len(idx) + len(giv) + 2 * len(DATA_FETCH)

# ------------------------------------------------------------------ MEASURED: client inference time (node, CPU only)
BENCH_FILE = HERE / "docs" / "bench_infer.json"
def run_bench():
    node = shutil.which("node")
    if node:
        try:
            out = subprocess.run([node, str(APP / "tools" / "bench_infer.js"), "1000", "--json"], capture_output=True, text=True, timeout=120, check=True).stdout
            d = json.loads(out); BENCH_FILE.write_text(json.dumps(d, indent=1), encoding="utf-8"); return d, "measured now"
        except Exception as e:  # noqa: BLE001
            print("bench failed:", e)
    if BENCH_FILE.exists():
        return json.loads(BENCH_FILE.read_text(encoding="utf-8")), "last saved measurement (node unavailable)"
    return None, "not measured"
BENCH, BENCH_SRC = run_bench()

# ------------------------------------------------------------------ ASSUMED: demand and money
# scenario: donor conversion of MAU per month, avg gift USD, gifts per donor per month, gifts per processor txn
SCEN = {
    "pessimistic": dict(conv=0.005, gift=3.0, per_donor=1.0, batch=1),
    "base":        dict(conv=0.015, gift=4.0, per_donor=1.3, batch=1),
    "optimistic":  dict(conv=0.030, gift=5.0, per_donor=1.5, batch=1),
    "base+wallet": dict(conv=0.015, gift=4.0, per_donor=1.3, batch=3),  # donors top up a wallet, 3 gifts per card txn
}
FEE_PCT, FEE_FIXED = 0.029, 0.30      # SOURCED: Stripe list price for domestic cards (SRC['stripe']); nonprofit discounts exist, other rails/countries differ. Demo payments are simulated
SRC = dict(
 stripe="https://stripe.com/pricing",
 ghp="https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits",
 cfw="https://developers.cloudflare.com/workers/platform/limits/",
 cfp="https://developers.cloudflare.com/pages/functions/pricing/",
 cfplim="https://developers.cloudflare.com/pages/platform/limits/",
 mr="https://mrbenchmarks.com/website-performance",
 idonate="https://www.idonate.com/blog/how-is-your-donation-experience-stacking-up-to-benchmarks")
SESSIONS_PER_MAU = 2                  # ASSUMED sessions per monthly active user per month
SESSIONS_STRESS = 6                   # ASSUMED heavy-use stress case
# 'LLM chain' comparison: ILLUSTRATIVE, price-agnostic
LLM = dict(calls=5, tok_in=1500, tok_out=500, usd_per_m_in=0.30, usd_per_m_out=1.50)

def llm_per_user():
    return LLM["calls"] * (LLM["tok_in"] * LLM["usd_per_m_in"] + LLM["tok_out"] * LLM["usd_per_m_out"]) / 1e6

# Architectures. fixed $/mo (ASSUMED ~$12/yr domain, optional), $ per active user/mo
ARCH = {
    "A static + client-side ML (proposed)": dict(fixed=1.0, per_user=0.0),
    "B static + free Worker API":           dict(fixed=1.0, per_user=0.0),
    "C hosted LLM API chain (comparison)":  dict(fixed=1.0, per_user=None),
}
WORKER_REQ_PER_USER = 20              # ASSUMED Worker requests per MAU per month for arch B

def funds(sc, mau):
    donors = mau * sc["conv"]; gifts = donors * sc["per_donor"]; gross = gifts * sc["gift"]
    fees = (gifts / sc["batch"]) * FEE_FIXED + gross * FEE_PCT
    return gross, fees, gross - fees

rows = []
for mau in (1_000, 10_000, 100_000):
    for sname, sc in SCEN.items():
        gross, fees, net = funds(sc, mau)
        for aname, a in ARCH.items():
            pu = llm_per_user() if a["per_user"] is None else a["per_user"]
            cost = a["fixed"] + pu * mau; k = 1000 / mau
            rows.append(dict(mau=mau, scenario=sname, arch=aname, cost_per_1k=round(cost * k, 2),
                             gross_funds_per_1k=round(gross * k, 2), processor_fees_per_1k=round(fees * k, 2),
                             net_funds_per_1k=round(net * k, 2), margin_per_1k=round((net - cost) * k, 2),
                             cost_pct_of_net=round(100 * cost / net, 2) if net > 0 else None))
df = pd.DataFrame(rows)
df.to_parquet(HERE / "cost_sheet.parquet", index=False)

# ------------------------------------------------------------------ hosting / bandwidth math per 1,000 MAU
GB = 1e9
bw = {}
for label, spm, per_s in [("2 sessions/MAU, browser cache", SESSIONS_PER_MAU, S_CACHED),
                          ("2 sessions/MAU, no cache (worst)", SESSIONS_PER_MAU, S_NOCACHE),
                          (f"{SESSIONS_STRESS} sessions/MAU, no cache (stress)", SESSIONS_STRESS, S_NOCACHE)]:
    bw[label] = 1000 * spm * per_s          # bytes per 1,000 MAU per month
HOSTS = [  # limits taken from the provider docs on 2026-12-25 (see SRC); limits change, re-check at deploy time
    dict(host="GitHub Pages (public repo)", limit_gb=100, limit_text="100 GB/month soft bandwidth, 1 GB recommended repo size (GitHub docs, checked 2026-12-25)"),
    dict(host="Hugging Face static Space", limit_gb=None, limit_text="UNVERIFIED: no figure found in the docs fetched; check at deploy time"),
    dict(host="Cloudflare Pages (free)", limit_gb=None, limit_text="static asset requests free and unlimited (Cloudflare Pages docs, checked 2026-12-25); 20,000 files, 25 MiB/file on Free"),
    dict(host="Cloudflare Worker free (arch B API only)", limit_gb=None, limit_text="Workers Free: 100,000 requests/day (Cloudflare docs, checked 2026-12-25); modelled as requests, not bytes"),
]
hrows = []
for h in HOSTS:
    worker = h["host"].startswith("Cloudflare Worker")
    for label, b in (list(bw.items())[:1] if worker else bw.items()):
        r = dict(host=h["host"], scenario=("API requests, %d per MAU/month (ASSUMED)" % WORKER_REQ_PER_USER) if worker else label,
                 gb_per_1k_mau_month=None if worker else round(b / GB, 4), limit=h["limit_text"])
        if h["limit_gb"]:
            r["max_mau_within_limit"] = int(h["limit_gb"] * GB / b * 1000)
        elif worker:
            r["max_mau_within_limit"] = int(100_000 * 30 / WORKER_REQ_PER_USER)   # requests/month / requests per MAU
        else:
            r["max_mau_within_limit"] = None
        hrows.append(r)
hosting = pd.DataFrame(hrows)
hosting["max_mau_within_limit"] = hosting["max_mau_within_limit"].astype("Int64")
hosting.to_parquet(HERE / "cost_sheet_hosting.parquet", index=False)

# ------------------------------------------------------------------ provenance table
M, A = "MEASURED", "ASSUMED"
inp = [
 ("model.json size, raw (bytes)", MODEL_RAW, M, "app/tools/weigh.py size()"),
 ("model.json size, gzip-9 (bytes)", MODEL_GZ, M, "app/tools/weigh.py size()"),
 ("pets.json size, gzip-9 (bytes)", PETS_GZ, M, "app/tools/weigh.py size()"),
 ("index.html requests per cold page load", PAGES and bundle(idx)["requests"] + len(DATA_FETCH), M, "parsed from index.html + common.js fetches"),
 ("give.html requests per cold page load", bundle(giv)["requests"] + len(DATA_FETCH), M, "parsed from give.html + common.js fetches"),
 ("bytes per session, cached (gzip + headers)", S_CACHED, M + "+ASSUMED headers/flow", f"index cold, then give delta; {HDR} B header allowance ASSUMED"),
 ("bytes per session, no cache (gzip + headers)", S_NOCACHE, M + "+ASSUMED headers/flow", "index and give both cold"),
 ("requests per session, cached / no cache", f"{REQ_CACHED} / {REQ_NOCACHE}", M, "count of fetched files"),
]
if BENCH:
    inp += [("client scoring time per 1,000 pets (full predict path, ms)", BENCH["predict_full_ms_per_1000"], M, f"node {BENCH['node']}, {BENCH['cpu']}, no GPU; {BENCH_SRC}"),
            ("client scoring time per 1,000 pets (trees only, ms)", BENCH["evalModel_ms_per_1000"], M, "same run"),
            ("model.json parse time (ms, node)", BENCH["model_json_parse_ms"], M, "same run")]
inp += [
 ("sessions per MAU per month", SESSIONS_PER_MAU, A, "modelling choice; stress case uses %d" % SESSIONS_STRESS),
 ("session flow", "add-a-pet then give page", A, "modelling choice"),
 ("HTTP header bytes per request", HDR, A, "order of magnitude"),
 ("donor conversion of MAU per month (pess/base/opt)", "0.5% / 1.5% / 3.0%", A, f"ASSUMPTION, range 0.5-3.0%. Loose anchor: M+R Benchmarks via iDonate summary, ~1.6% of nonprofit-site visitors donate ({SRC['idonate']}; secondary source, M+R PDF not read). A different population (US nonprofit sites) and visitors, not MAU; see sensitivity table"),
 ("average gift USD (pess/base/opt)", "3 / 4 / 5", A, f"ASSUMPTION, range $1-10 (micro-gifts matching the RM3/5/10 UI presets). NOT comparable to M+R average online gift of $88 mobile / $168 desktop ({SRC['mr']}), which is for conventional US nonprofit gifts; micro-gifts are untested. See sensitivity table"),
 ("gifts per donor per month", "1.0 / 1.3 / 1.5", A, "ASSUMPTION, range 1-2; no source"),
 ("processor fee", f"{FEE_PCT:.1%} + ${FEE_FIXED:.2f}/txn", "SOURCED (list price)", f"Stripe pricing page, domestic cards, {SRC['stripe']}, fetched 2026-12-25; nonprofit/Malaysia rates may differ; demo moves no money and shows no fee"),
 ("gifts per card txn with wallet top-up", 3, A, "design lever, not measured"),
 ("fixed cost $/month (optional domain)", 1.0, A, "~$12/yr"),
 ("LLM chain tokens/price", f"{LLM['calls']} calls, {LLM['tok_in']} in/{LLM['tok_out']} out, ${LLM['usd_per_m_in']}/${LLM['usd_per_m_out']} per M", A, "illustrative; check current price list"),
 ("Worker requests per MAU per month (arch B)", WORKER_REQ_PER_USER, A, "modelling choice"),
 ("host free-tier limits", "see hosting table", "SOURCED", f"GitHub Pages {SRC['ghp']}; Cloudflare Workers {SRC['cfw']}; Cloudflare Pages {SRC['cfp']}; Hugging Face static Spaces: not verified"),
]
inputs = pd.DataFrame(inp, columns=["input", "value", "status", "source_or_note"])
inputs["value"] = inputs["value"].astype(str)
inputs.to_parquet(HERE / "cost_sheet_inputs.parquet", index=False)

# ------------------------------------------------------------------ sensitivity: net funds per 1,000 MAU vs conversion x gift (1.3 gifts/donor, no batching)
sens = pd.DataFrame({f"gift ${g}": {f"{c:.1%}": round(funds(dict(conv=c, gift=g, per_donor=1.3, batch=1), 1000)[2], 2) for c in (0.001, 0.005, 0.015, 0.03)} for g in (1, 3, 4, 5, 10)})
sens.index.name = "conversion of MAU"
sens.reset_index().to_parquet(HERE / "cost_sheet_sensitivity.parquet", index=False)
# $1 gifts at 0.1% conversion: the fixed $0.30 fee eats ~30%+ of gross
# ------------------------------------------------------------------ markdown
def tbl(d):
    try:
        import tabulate  # noqa: F401
        return d.to_markdown(index=False)
    except ImportError:
        return "```\n" + d.to_string(index=False) + "\n```"

kb = lambda b: f"{b/1024:.1f} KiB"
show = df[df.mau == 10_000]
sc = df[(df.arch.str.startswith("A")) & (df.scenario == "base")]
bench_line = (f"{BENCH['predict_full_ms_per_1000']} ms per 1,000 pets (full predict path), {BENCH['evalModel_ms_per_1000']} ms trees only; "
              f"model.json parse {BENCH['model_json_parse_ms']} ms ({BENCH['node']}, {BENCH['cpu']}, CPU only; browser speed not measured)") if BENCH else "not measured"
out = ["# Cost per 1,000 monthly active users vs funds (generated by costsheet.py)", "",
       "Currency USD (the demo UI shows RM for fictional pets). **MEASURED** = computed from `app/` or by running `app/tools/bench_infer.js`. "
       "**ASSUMED** = modelling choice. Donor conversion, gift sizes, gifts per donor and session counts are labelled ASSUMPTIONS with a range and a sensitivity table; "
       "the card fee and host limits are SOURCED (links below). Nothing here is observed revenue: no live payments exist.", "",
       "## Measured inputs", "",
       f"- Page weight (gzip, files actually fetched; headers excluded): " + "; ".join(f"{r.page}: {kb(r.total_gz)} in {r.requests} requests" for r in pages.itertuples()) + ".",
       f"- model.json: {kb(MODEL_RAW)} raw / {kb(MODEL_GZ)} gzip (500 trees). pets.json: {kb(PETS_GZ)} gzip. Both fetched once per page load by common.js and browser-cached after.",
       f"- Session bytes (ASSUMED flow add-a-pet -> give, plus {HDR} B/request headers ASSUMED): {kb(S_CACHED)} with browser cache ({REQ_CACHED} requests), {kb(S_NOCACHE)} without ({REQ_NOCACHE} requests).",
       f"- Client inference: {bench_line}.", "",
       "### Page table (MEASURED)", "", tbl(pages.drop(columns=["code_files"])), "",
       "## Assumed inputs", "",
       f"- Processor fee: {FEE_PCT:.1%} + ${FEE_FIXED:.2f} per transaction = Stripe's published domestic-card list price ([source]({SRC['stripe']}), fetched 2026-12-25). Nonprofit or Malaysian rates may differ. The app simulates payment and shows no fee.",
       f"- Sessions per MAU per month: {SESSIONS_PER_MAU} (stress {SESSIONS_STRESS}): ASSUMPTION, no source.",
       f"- Donor conversion 0.5% / 1.5% / 3.0% of MAU per month and gift $3 / $4 / $5: ASSUMPTIONS (ranges 0.5-3% and $1-10), not measurements. Only loose anchor: a secondary summary of M+R Benchmarks reports ~1.6% of US nonprofit-site visitors donate ([iDonate]({SRC['idonate']}); the M+R PDF was not read). M+R's average online gift is $88 on mobile and $168 on desktop ([M+R]({SRC['mr']})), so a $3-5 micro-gift has no benchmark at all. Treat every funds figure as a scenario, not a forecast.",
       f"- LLM comparison: {LLM['calls']} calls/user/mo, {LLM['tok_in']} in / {LLM['tok_out']} out tokens, ${LLM['usd_per_m_in']}/M in, ${LLM['usd_per_m_out']}/M out (illustrative) = ${llm_per_user():.4f} per user/mo.", "",
       "Full provenance table: `cost_sheet_inputs.parquet`.", "",
       "## Hosting: bandwidth per 1,000 MAU per month vs free limits", "",
       f"Bandwidth = 1,000 MAU x sessions x bytes per session. Free-tier limits come from the provider docs fetched 2026-12-25 (links: [GitHub Pages]({SRC["ghp"]}), [Cloudflare Workers]({SRC["cfw"]}), [Cloudflare Pages]({SRC["cfp"]})); Hugging Face is unverified. Limits change; re-check at deploy time.", "",
       tbl(hosting.astype(object).where(hosting.notna(), "n/a")), "",
       "## Sensitivity: net funds per 1,000 MAU per month (USD, 1.3 gifts/donor, no batching)", "",
       "Conversion and gift size are the two least-known inputs; net funds move roughly proportionally to both, so a 10x error in either is a 10x error in funds (hosting cost is unaffected).", "", tbl(sens.reset_index()), "",
       "## At 10,000 MAU (per 1,000 users)", "", tbl(show), "",
       "## Scale check (arch A, base): cost stays ~fixed; per-1k cost falls with scale", "", tbl(sc), "",
       "## Reading it", "",
       f"- Hosting + inference for the proposed design is ~$0 variable. At {SESSIONS_PER_MAU} sessions/MAU a cached 1,000-MAU month moves about {bw['2 sessions/MAU, browser cache']/GB*1000:.0f} MB; the worst no-cache stress case {bw[f'{SESSIONS_STRESS} sessions/MAU, no cache (stress)']/GB:.2f} GB, i.e. the GitHub Pages 100 GB/month soft cap would allow roughly {int(100*GB/bw[f'{SESSIONS_STRESS} sessions/MAU, no cache (stress)']*1000):,} MAU even then.",
       "- The dominant loss is payment processing: small gifts pay a fixed ~$0.30 fee. Wallet top-ups / batched gifts (scenario base+wallet) cut it; this is a design lever, not a rounding error.",
       f"- Client-side scoring costs the donor's device milliseconds ({BENCH['predict_full_ms_per_1000'] if BENCH else '?'} ms per 1,000 pets) and the operator nothing; the LLM chain row scales linearly with users and is the reason client-side inference scores higher on Operating Cost.",
       "- Funds are modelled, not observed: no live payments exist. Conversion, gift size and gifts per donor are assumptions (see the sensitivity table); only the fee and host limits are sourced.",
       "- Writeup mapping (`writeup.md` section 5): the cost table there is arch A base at 1,000 / 10,000 / 100,000 MAU and arch C at 10,000 MAU (cost_per_1k and cost_pct_of_net columns); the funds table is the gross/net columns for the pessimistic, base and optimistic scenarios. 'Active users' = MAU here. Re-running this script re-measures the Node benchmark, so the ms figure can drift by a little; `docs/bench_infer.json` holds the figure the writeup quotes.", ""]
(HERE / "cost_sheet.md").write_text("\n".join(out), encoding="utf-8")
print("wrote cost_sheet.md + 3 parquet files;", len(df), "scenario rows;", len(hosting), "hosting rows;", len(inputs), "inputs")
