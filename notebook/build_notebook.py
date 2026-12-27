"""Generate pawfund_model.ipynb (plain JSON, no nbformat dependency).
Usage:  python build_notebook.py [out.ipynb]
The notebook itself is self-contained: it reads the competition CSVs from /kaggle/input (or LOCAL_DATA) and never writes them anywhere."""
import json, sys, os, uuid

CELLS = []
def md(s):
    CELLS.append({"cell_type": "markdown", "metadata": {}, "id": uuid.uuid4().hex[:8], "source": s.strip("\n").splitlines(True)})
def code(s):
    CELLS.append({"cell_type": "code", "metadata": {}, "id": uuid.uuid4().hex[:8], "execution_count": None, "outputs": [],
                  "source": s.strip("\n").splitlines(True)})

# =====================================================================================================================
md(r'''
# PawFund need model: validated adoption-speed and long-stay risk for a donation widget

*Working name "PawFund". PetFinder.my "AI Fur Good" hackathon entry. This notebook is the data science and modelling evidence behind our fundraising demo.*

**What this notebook does, in one paragraph.** A donor-facing widget has to decide which pets should be shown first and how many days of care a gift should be framed against.
We predict, from fields a shelter can type in, how quickly a listing is adopted (PetFinder `AdoptionSpeed`, 0 = same day ... 4 = not adopted after 100 days),
convert that into an *expected number of days in care* and a *funding gap*, and check whether ranking pets by that need really finds the pets that wait longest.
Everything is validated with folds **grouped by rescuer** (one rescuer's listings never sit on both sides of a split; near-duplicates from different rescuers may), compared with baselines, with
rescuer-cluster bootstrap confidence intervals, honest error analysis, and a list of what did **not** work.

Every number printed below is computed when the notebook runs (except the static CLIP result in section 7);
the numbers in the "reference" table near the end are values from our earlier runs, kept only to show how closely this run reproduces them.

**Contents**
1. Setup and data (what is read, what is not redistributed)
2. Baselines: constant mean, linear, LightGBM tabular, LightGBM + text
3. Grouped vs random folds, metrics (QWK with nested thresholds, AUC for "not adopted in 100 days", RMSE)
4. Rescuer-cluster bootstrap confidence intervals
5. Error analysis: species, rescuer size, age, calibration
6. What did not work
7. Image features (CLIP): static result from our offline run
8. The model that ships in the product: compact LightGBM, calibration, JSON export, parity check
9. From need to expected care days to funding gap, and an allocation replay
10. Reproduction check against our reference numbers
11. Licence, credits, and sources

**Runtime.** About 15 minutes measured on 2 CPU threads with the default settings (3 seeds x 5 folds, 1,000 bootstrap draws); slower machines take longer. No GPU, no internet. Set the environment variable
`PAWFUND_FAST=1` for a quick smoke run (one seed, a subsample of rescuers, fewer trees): that run checks the code, its numbers are *not* the reported ones.
''')

md(r'''
## 1. Setup and data

**Data source.** Only the official competition files, read from `/kaggle/input/` (if you run it outside Kaggle, set `LOCAL_DATA` / the environment variable `PAWFUND_LOCAL_DATA` to a folder
holding the same CSVs). Files used: the Adoption Prediction `train.csv` (14,993 listings) and `test.csv` (used only to count how many listings each rescuer has; no labels),
and the Pawpularity `train.csv` (photo-metadata flags and score; used only for the negative result in section 6).

**What is NOT redistributed.** The competition data is licensed for competition and non-commercial use and may not be redistributed. This notebook does not copy, save or publish any
listing row, description, photo or identifier. What it writes to its output folder is: model parameters (tree splits and leaf values) and aggregate metric tables as Parquet/JSON.
Row-level predictions stay in memory.
''')

code(r"""
import os, glob, json, time, warnings, platform
import numpy as np, pandas as pd
import lightgbm as lgb, sklearn
import matplotlib.pyplot as plt
from IPython.display import display
from sklearn.model_selection import StratifiedGroupKFold, KFold
from sklearn.metrics import cohen_kappa_score, roc_auc_score
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.decomposition import TruncatedSVD
from sklearn.linear_model import Ridge, LogisticRegression
from sklearn.isotonic import IsotonicRegression
warnings.filterwarnings('ignore')
T0 = time.time()

# ---- settings ----------------------------------------------------------------------------------------------
LOCAL_DATA = os.environ.get('PAWFUND_LOCAL_DATA', 'job/data')     # fallback folder with the competition CSVs for runs outside Kaggle
FAST = os.environ.get('PAWFUND_FAST', '0') == '1'                  # smoke mode: 1 seed, rescuer subsample, fewer trees (numbers NOT the reported ones)
NJ = int(os.environ.get('PAWFUND_NJ', min(4, os.cpu_count() or 1)))
SEEDS = [0] if FAST else [0, 1, 2]
K = 5                                                              # folds
BOOT = 100 if FAST else 1000                                       # cluster-bootstrap draws
NEST = 150 if FAST else 600                                        # trees in the rich LightGBM baselines
OUT = '/kaggle/working' if os.path.isdir('/kaggle/working') else os.environ.get('PAWFUND_OUT', 'pawfund_out')
os.makedirs(OUT, exist_ok=True)

print('python', platform.python_version(), '| numpy', np.__version__, '| pandas', pd.__version__, '| lightgbm', lgb.__version__, '| sklearn', sklearn.__version__)
print('FAST smoke mode' if FAST else 'FULL mode', '| seeds', SEEDS, '| folds', K, '| bootstrap draws', BOOT, '| threads', NJ, '| output folder', OUT)

# ---- locate the competition files by column names (robust to Kaggle folder layout) ----------------------------
def find_csvs(root):
    found = {}
    for dp, dn, fn in os.walk(root):
        dn[:] = [d for d in dn if not any(w in d.lower() for w in ('image', 'sentiment', 'metadata'))]   # never descend into photo/json folders
        for f in fn:
            if not f.lower().endswith('.csv'): continue
            p = os.path.join(dp, f)
            try: cols = list(pd.read_csv(p, nrows=0).columns)
            except Exception: continue
            if 'AdoptionSpeed' in cols: found['adopt_train'] = p
            elif 'RescuerID' in cols and 'Description' in cols and 'test' in f.lower(): found['adopt_test'] = p
            elif 'Pawpularity' in cols: found['paw_train'] = p
    return found
ROOT = '/kaggle/input' if os.path.isdir('/kaggle/input') and os.listdir('/kaggle/input') else LOCAL_DATA
FILES = find_csvs(ROOT)
print('data root:', ROOT, '| files found:', {k: os.path.relpath(v, ROOT) for k, v in FILES.items()})
assert 'adopt_train' in FILES, 'competition Adoption Prediction train.csv not found; add the competition data or set LOCAL_DATA'
""")

code(r"""
tr_full = pd.read_csv(FILES['adopt_train'])
te = pd.read_csv(FILES['adopt_test']) if 'adopt_test' in FILES else tr_full.iloc[:0]
for d in (tr_full, te): d['Description'] = d['Description'].fillna('')
# listings per rescuer from train+test files (uses no labels); computed BEFORE any smoke-mode subsampling
RESCUER_COUNT = pd.concat([tr_full.RescuerID, te.RescuerID]).value_counts()
tr = tr_full
if FAST:   # smoke mode: keep ~1/3 of rescuers
    rs = np.random.default_rng(0).permutation(tr_full.RescuerID.unique()); keep = set(rs[: len(rs) // 3])
    tr = tr_full[tr_full.RescuerID.isin(keep)].reset_index(drop=True)
y = tr.AdoptionSpeed.values; groups = tr.RescuerID.values
sizes = pd.Series(groups).value_counts()
print(f'listings: {len(tr):,} | rescuers: {len(sizes):,} | largest rescuer: {sizes.max()} listings | median rescuer: {sizes.median():.0f}')
print(f'share of listings from rescuers with >= 20 listings: {sizes[sizes >= 20].sum() / len(tr):.1%}')
print('AdoptionSpeed distribution (0 = same day ... 4 = not adopted after 100 days):')
print((pd.Series(y).value_counts(normalize=True).sort_index() * 100).round(1).astype(str).add('%').to_string())
print(f'base rate of class 4 ("not adopted in 100 days"): {(y == 4).mean():.3f}')
""")

code(r"""
# Why grouped folds? Under plain random folds a rescuer's listings sit on both sides of the split.
def leak_share(splitter):
    shares = []
    for a, b in splitter:
        seen = set(groups[a]); shares.append(np.mean([g in seen for g in groups[b]]))
    return float(np.mean(shares))
leak_random = leak_share(KFold(K, shuffle=True, random_state=0).split(tr))
leak_grouped = leak_share(StratifiedGroupKFold(K, shuffle=True, random_state=0).split(tr, y, groups))
print(f'share of validation listings whose rescuer ALSO appears in the training folds: random KFold {leak_random:.1%} | grouped {leak_grouped:.1%}')
""")

md(r'''
## 2. Baselines

All models predict `AdoptionSpeed`. The tabular features are the listing fields (type, age, breeds, colours, health flags, fee, photo and video counts, state), simple text statistics
(description length, exclamation marks, upper-case share, name quirks) and `rescuer_listings` (how many listings the rescuer has, counted over the train and test files together; no labels used).

| Name | Model |
|---|---|
| `const_mean` | always predict the training-fold mean of `AdoptionSpeed` |
| `linear_ridge` | ridge regression on one-hot categories + log-scaled numbers |
| `lgb_tab` | LightGBM regressor, tabular features |
| `lgb_tab_text` | the same plus 48 TF-IDF/SVD text components (vectoriser and SVD are fitted **inside each training fold**, so no text statistic leaks) |
| `lgb_bin_tab_text` | LightGBM classifier for "not adopted in 100 days" (class 4), used for the AUC |

(In our earlier scripts the linear baseline was labelled "logit"; it is a ridge *regression*. The compact product model in section 8 is compared with a true multinomial logistic regression.)
''')

code(r"""
def feats(df):
    X = df[['Type','Age','Breed1','Breed2','Gender','Color1','Color2','Color3','MaturitySize','FurLength','Vaccinated',
            'Dewormed','Sterilized','Health','Quantity','Fee','State','VideoAmt','PhotoAmt']].copy()
    d = df.Description
    X['desc_len'] = d.str.len(); X['desc_words'] = d.str.split().str.len().fillna(0)
    X['desc_excl'] = d.str.count('!'); X['desc_upper'] = d.apply(lambda s: sum(c.isupper() for c in s) / max(len(s), 1))
    X['name_missing'] = df.Name.isna().astype(int); X['name_len'] = df.Name.fillna('').str.len()
    X['name_junk'] = df.Name.fillna('').str.contains(r'\d|^no name', case=False, regex=True).astype(int)
    X['pure_breed'] = ((df.Breed2 == 0) & (df.Breed1 != 307)).astype(int)
    X['fee_pos'] = (df.Fee > 0).astype(int)
    X['rescuer_listings'] = df.RescuerID.map(RESCUER_COUNT).values
    return X
Xt = feats(tr).reset_index(drop=True)
print('rich feature matrix:', Xt.shape)

def qwk(yy, p): return cohen_kappa_score(yy, p, weights='quadratic')
def qwk_fast(yy, p, n=5):    # same quantity as cohen_kappa_score(weights='quadratic'), vectorised for the bootstrap
    O = np.bincount(yy * n + p, minlength=n * n).reshape(n, n).astype(float)
    E = np.outer(O.sum(1), O.sum(0)) / O.sum(); W = (np.arange(n)[:, None] - np.arange(n)[None, :]) ** 2
    return 1 - (W * O).sum() / (W * E).sum()
assert abs(qwk_fast(y, np.clip(np.rint(y + np.random.default_rng(0).normal(0, 1, len(y))), 0, 4).astype(int)) -
           qwk(y, np.clip(np.rint(y + np.random.default_rng(0).normal(0, 1, len(y))), 0, 4).astype(int))) < 1e-12

# QWK needs integer classes, but the models output a real-valued expected speed. We turn it into classes with 4 cut points.
# 'Nested' = the cut points for a held-out fold are fitted ONLY on the other folds' out-of-fold predictions. (Fitting cut points on
# the same predictions you score, 'optimistic', inflates QWK slightly.)
def opt_thresholds(p, yy, init=(0.5, 1.5, 2.5, 3.5)):
    th = list(init)
    for _ in range(3):
        for i in range(4):
            best, bs = th[i], -1
            for c in np.linspace(th[i] - 0.6, th[i] + 0.6, 49):
                t2 = th.copy(); t2[i] = c; t2 = sorted(t2)
                s = qwk(yy, np.digitize(p, t2))
                if s > bs: bs, best = s, c
            th[i] = best; th = sorted(th)
    return th
def cut(p, th): return np.digitize(p, th)
def nested_predict(p, yy, fold):
    pred = np.zeros(len(yy), int)
    for f in range(K):
        th = opt_thresholds(p[fold != f], yy[fold != f]); pred[fold == f] = cut(p[fold == f], th)
    return pred

def text_block(txt_tr, txt_va, ncomp=48):
    v = TfidfVectorizer(ngram_range=(1, 2), min_df=5, max_features=30000, sublinear_tf=True)
    A = v.fit_transform(txt_tr); B = v.transform(txt_va)
    s = TruncatedSVD(ncomp, random_state=0).fit(A)
    return s.transform(A), s.transform(B)
P_REG = dict(objective='regression', learning_rate=0.03, num_leaves=15, min_child_samples=40, subsample=0.8, subsample_freq=1,
             colsample_bytree=0.7, reg_lambda=5.0, n_estimators=NEST, n_jobs=NJ, verbose=-1)
P_BIN = dict(P_REG, objective='binary')
CATS = ['Type','Breed1','Breed2','Gender','Color1','Color2','Color3','State','MaturitySize','FurLength','Vaccinated','Dewormed','Sterilized','Health']
MODELS = ['const_mean', 'linear_ridge', 'lgb_tab', 'lgb_tab_text', 'lgb_bin_tab_text']

def run_cv(seed, kind):
    n = len(tr); fold = np.zeros(n, int)
    sp = (StratifiedGroupKFold(K, shuffle=True, random_state=seed).split(Xt, y, groups) if kind == 'grouped'
          else KFold(K, shuffle=True, random_state=seed).split(Xt))
    oof = {k: np.zeros(n) for k in MODELS}
    for f, (a, b) in enumerate(sp):
        fold[b] = f
        oof['const_mean'][b] = y[a].mean()
        Xa, Xb = Xt.iloc[a].reset_index(drop=True), Xt.iloc[b].reset_index(drop=True)
        num = [c for c in Xt.columns if c not in CATS]
        Z = pd.concat([Xa, Xb]); Zc = pd.get_dummies(Z[CATS].astype(str)); Zn = np.log1p(Z[num].clip(lower=0))
        Zn = (Zn - Zn.iloc[:len(Xa)].mean()) / (Zn.iloc[:len(Xa)].std() + 1e-9)
        ZZ = pd.concat([Zc.reset_index(drop=True).astype(float), Zn.reset_index(drop=True)], axis=1).values
        oof['linear_ridge'][b] = Ridge(alpha=30.0).fit(ZZ[:len(Xa)], y[a]).predict(ZZ[len(Xa):])
        oof['lgb_tab'][b] = lgb.LGBMRegressor(**P_REG, random_state=seed).fit(Xa, y[a]).predict(Xb)
        sa, sb = text_block(tr.Description.values[a], tr.Description.values[b])
        Xa2 = pd.concat([Xa, pd.DataFrame(sa, columns=[f'svd{i}' for i in range(sa.shape[1])])], axis=1)
        Xb2 = pd.concat([Xb, pd.DataFrame(sb, columns=[f'svd{i}' for i in range(sb.shape[1])])], axis=1)
        oof['lgb_tab_text'][b] = lgb.LGBMRegressor(**P_REG, random_state=seed).fit(Xa2, y[a]).predict(Xb2)
        oof['lgb_bin_tab_text'][b] = lgb.LGBMClassifier(**P_BIN, random_state=seed).fit(Xa2, (y[a] == 4).astype(int)).predict_proba(Xb2)[:, 1]
    return fold, oof

REC = []; KEEP = {}
def rec(model, metric, cv, seed, value): REC.append(dict(model=model, metric=metric, cv=cv, seed=seed, value=float(value)))
for kind in ['grouped', 'random']:
    for seed in SEEDS:
        fold, oof = run_cv(seed, kind)
        nested = {}
        for name in ['const_mean', 'linear_ridge', 'lgb_tab', 'lgb_tab_text']:
            p = oof[name]; nested[name] = nested_predict(p, y, fold)
            rec(name, 'qwk_nested_thr', kind, seed, qwk(y, nested[name]))
            rec(name, 'qwk_fixed_thr', kind, seed, qwk(y, cut(p, [0.5, 1.5, 2.5, 3.5])))
            rec(name, 'qwk_optimistic_thr', kind, seed, qwk(y, cut(p, opt_thresholds(p, y))))
            rec(name, 'rmse', kind, seed, np.sqrt(np.mean((p - y) ** 2)))
            rec(name, 'auc_not_adopted_100d', kind, seed, roc_auc_score(y == 4, p))
        rec('lgb_bin_tab_text', 'auc_not_adopted_100d', kind, seed, roc_auc_score(y == 4, oof['lgb_bin_tab_text']))
        KEEP[(kind, seed)] = dict(fold=fold, oof=oof, nested=nested)
        q_now = [r['value'] for r in REC if r['model'] == 'lgb_tab_text' and r['metric'] == 'qwk_nested_thr' and r['cv'] == kind and r['seed'] == seed][0]
        print(kind, 'seed', seed, '| nested QWK lgb_tab_text %.4f | long-stay AUC %.4f' % (q_now, roc_auc_score(y == 4, oof['lgb_bin_tab_text'])), f'| {time.time() - T0:.0f}s elapsed', flush=True)
M1 = pd.DataFrame(REC)
""")

md(r'''
## 3. Grouped vs random folds, and the metrics

Each model is scored out-of-fold with 5-fold splits, repeated over seeds, twice: **grouped** (`StratifiedGroupKFold` by `RescuerID`, the honest estimate) and **random** (`KFold`, optimistic).
''')

code(r"""
S1 = M1.groupby(['model', 'metric', 'cv']).value.agg(['mean', 'std']).round(4)
view = S1['mean'].unstack('cv').loc[:, ['grouped', 'random']]
view['random - grouped'] = (view['random'] - view['grouped']).round(4)
for metric, title in [('qwk_nested_thr', 'Quadratic weighted kappa, nested thresholds (higher is better)'),
                      ('auc_not_adopted_100d', 'AUC for "not adopted in 100 days" (class 4)'),
                      ('rmse', 'RMSE of expected speed (lower is better)')]:
    print(title); display(view.xs(metric, level='metric').dropna(how='all'))
print('std over seeds (grouped; NaN if only one seed):'); display(S1['std'].unstack('cv')['grouped'].unstack('metric')[['qwk_nested_thr', 'auc_not_adopted_100d', 'rmse']].round(4))
""")

md(r'''
### How to read the metrics

* **QWK (quadratic weighted kappa)** is the competition's ordinal metric: it penalises being off by two speed classes four times as much as being off by one. 0 = no better than chance, 1 = perfect.
  Our class cut points are *nested* (fit on other folds only), so it is not tuned on the fold it scores.
* **AUC for "not adopted in 100 days"** is how well the score ranks pets that really waited 100+ days above pets that were adopted sooner. 0.5 = coin flip. This is the number that matters for a funding queue.
* **RMSE** is reported for the regression models; the constant-mean RMSE is the bar to beat.
* **Grouped vs random.** The "random - grouped" column is the optimism you would report if you split at random. That gap is **leakage from rescuers**: their listings share style, photos and outcome.
  The grouped numbers are the honest ones, and they are the ones we quote.
''')

# =====================================================================================================================
md(r'''
## 4. Rescuer-cluster bootstrap confidence intervals

A listing is not an independent draw: a rescuer's listings are correlated. We therefore resample **whole rescuers** (with replacement) from the out-of-fold predictions of the first grouped
run (seed 0) and recompute each metric, 1,000 times. This is a bootstrap over the held-out predictions; it quantifies evaluation noise for this data, not the variance from retraining.
''')

code(r"""
kp = KEEP[('grouped', SEEDS[0])]
rows_by_group = pd.Series(np.arange(len(y))).groupby(groups).apply(lambda s: s.values).values
age_arr = tr.Age.values.astype(float)
brng = np.random.default_rng(2026)
metrics_def = {
    'QWK nested, lgb_tab_text': lambda i: qwk_fast(y[i], kp['nested']['lgb_tab_text'][i]),
    'QWK nested, linear_ridge': lambda i: qwk_fast(y[i], kp['nested']['linear_ridge'][i]),
    'AUC 100d, lgb_bin_tab_text': lambda i: roc_auc_score(y[i] == 4, kp['oof']['lgb_bin_tab_text'][i]),
    'AUC 100d, age only (no model)': lambda i: roc_auc_score(y[i] == 4, age_arr[i]),
    'RMSE lgb_tab_text': lambda i: np.sqrt(np.mean((kp['oof']['lgb_tab_text'][i] - y[i]) ** 2)),
    'RMSE const_mean': lambda i: np.sqrt(np.mean((kp['oof']['const_mean'][i] - y[i]) ** 2)),
}
point = {k: f(np.arange(len(y))) for k, f in metrics_def.items()}
draws = {k: [] for k in metrics_def}
for b in range(BOOT):
    idx = np.concatenate(rows_by_group[brng.integers(0, len(rows_by_group), len(rows_by_group))])
    for k, f in metrics_def.items(): draws[k].append(f(idx))
D = {k: np.array(v) for k, v in draws.items()}
D['QWK diff: lgb_tab_text - linear_ridge'] = D['QWK nested, lgb_tab_text'] - D['QWK nested, linear_ridge']
D['AUC diff: lgb_bin_tab_text - age only'] = D['AUC 100d, lgb_bin_tab_text'] - D['AUC 100d, age only (no model)']
D['RMSE diff: lgb_tab_text - const_mean'] = D['RMSE lgb_tab_text'] - D['RMSE const_mean']
point['QWK diff: lgb_tab_text - linear_ridge'] = point['QWK nested, lgb_tab_text'] - point['QWK nested, linear_ridge']
point['AUC diff: lgb_bin_tab_text - age only'] = point['AUC 100d, lgb_bin_tab_text'] - point['AUC 100d, age only (no model)']
point['RMSE diff: lgb_tab_text - const_mean'] = point['RMSE lgb_tab_text'] - point['RMSE const_mean']
CI = pd.DataFrame([dict(quantity=k, point=point[k], lo95=np.percentile(D[k], 2.5), hi95=np.percentile(D[k], 97.5), n_boot=BOOT) for k in D])
display(CI.round(4))
print(f'(grouped seed {SEEDS[0]}; {len(rows_by_group):,} rescuers resampled as clusters, {BOOT} draws)')
""")

# =====================================================================================================================
md(r'''
## 5. Error analysis

Where does the honest (grouped, out-of-fold) model work and where does it not? We slice the first grouped run's predictions.
''')

code(r"""
oof_bin = kp['oof']['lgb_bin_tab_text']; nest_pred = kp['nested']['lgb_tab_text']
def slice_row(name, mask):
    m = np.asarray(mask); yy = y[m]
    auc = roc_auc_score(yy == 4, oof_bin[m]) if 0 < (yy == 4).sum() < len(yy) else np.nan
    return dict(slice=name, n=int(m.sum()), base_rate_class4=(yy == 4).mean(), mean_pred_class4=oof_bin[m].mean(), auc_100d=auc,
                qwk_nested=qwk(yy, nest_pred[m]) if m.sum() > 30 else np.nan)
typ = tr.Type.values; rl = Xt.rescuer_listings.values; ag = tr.Age.values
sl = [slice_row('all', np.ones(len(y), bool)), slice_row('dogs', typ == 1), slice_row('cats', typ == 2)]
for lo, hi in [(1, 1), (2, 5), (6, 20), (21, 100), (101, 10**6)]:
    sl.append(slice_row(f'rescuer has {lo}' + (f'-{hi}' if hi < 10**6 and hi != lo else ('+' if hi >= 10**6 else '')) + ' listings', (rl >= lo) & (rl <= hi)))
for lo, hi, nm in [(0, 2, 'age < 3 months'), (3, 11, 'age 3-11 months'), (12, 35, 'age 12-35 months'), (36, 10**6, 'age 36+ months')]:
    sl.append(slice_row(nm, (ag >= lo) & (ag <= hi)))
ERR = pd.DataFrame(sl)
display(ERR.round(3))
print('Reading: compare AUC across slices (it is the ranking quality inside the slice, independent of the slice base rate). Note that rescuer_listings is itself a feature,')
print('so part of the lift in the big-rescuer slices may be rescuer style rather than pet characteristics. Small slices have wide uncertainty; see the cluster bootstrap in section 4 for scale.')
""")

code(r"""
# Calibration of P(not adopted in 100 days): 10 equal-count bins of the out-of-fold probability
q = pd.qcut(oof_bin, 10, duplicates='drop')
CAL = pd.DataFrame(dict(p=oof_bin, o=(y == 4), bin=q)).groupby('bin', observed=True).agg(n=('o', 'size'), mean_pred=('p', 'mean'), observed=('o', 'mean')).reset_index(drop=True)
def ece_(p, yb, bins=10):
    b = np.minimum((p * bins).astype(int), bins - 1); e = 0.0
    for k in range(bins):
        m = b == k
        if m.any(): e += m.mean() * abs(p[m].mean() - yb[m].mean())
    return e
print('ECE (10 equal-width bins) of lgb_bin_tab_text, grouped OOF: %.4f | Brier %.4f (constant base-rate Brier %.4f)' % (
    ece_(oof_bin, y == 4), np.mean((oof_bin - (y == 4)) ** 2), np.mean(((y == 4).mean() - (y == 4)) ** 2)))
display(CAL.round(3))
fig, ax = plt.subplots(1, 2, figsize=(9, 3.6))
ax[0].plot([0, 1], [0, 1], 'k--', lw=1); ax[0].plot(CAL.mean_pred, CAL.observed, 'o-')
ax[0].set_xlabel('mean predicted P(not adopted in 100d)'); ax[0].set_ylabel('observed rate'); ax[0].set_title('Reliability (grouped OOF, deciles)')
ax[1].hist(oof_bin, bins=40); ax[1].set_title('Predicted probability'); ax[1].set_xlabel('P(not adopted in 100d)')
plt.tight_layout(); plt.show()
""")

# =====================================================================================================================
md(r'''
## 6. What did NOT work

Negative results, reported plainly because they shaped the product.

1. **The Pawpularity photo-metadata flags carry no usable signal.** The Pawpularity file has 12 yes/no photo flags (eyes, face, near, blur, ...) and a 1-100 score. The cell below compares a LightGBM on the flags with the mean-only baseline (RMSE, with seed noise for scale); in our runs it does not move RMSE meaningfully off that baseline. So the product has **no "appeal score"**: showing one built from these flags would be decoration, not evidence.
   (There is no rescuer ID in that file, so it can only be validated with plain random folds; the number is therefore, if anything, optimistic.)
2. **Text on top of tabular features adds little** (compare `lgb_tab` and `lgb_tab_text` in section 3 and read the gain against the seed-to-seed std and the cluster-bootstrap intervals in section 4); it is small next to the grouped-vs-random gap.
3. **Random folds overstate everything** (section 3); numbers quoted from random-fold notebooks cannot be compared with ours.
4. **Optimistic thresholds** (fitting QWK cut points on the scored predictions) add a little QWK for free; we report the nested value.
5. **What-if "profile fixes" are not causal.** We use the model to re-score a listing with one lever changed (more photos, a fuller description). Two obvious welfare actions, *vaccinated* and *sterilised*,
   score as slightly worse / much worse in the model in our runs, most likely because those pets are older in the data (confound); we therefore do not present them as "fixes" in the product (section 8 prints the same check).
''')

code(r"""
pw = pd.read_csv(FILES['paw_train']) if 'paw_train' in FILES else None
if pw is None:
    print('Pawpularity train.csv not found: skipping')
else:
    F = [c for c in pw.columns if c not in ('Id', 'Pawpularity')]; yp = pw.Pawpularity.values.astype(float)
    PR = []
    for seed in SEEDS:
        e = {'mean': [], 'lgb_flags': []}
        for a, b in KFold(K, shuffle=True, random_state=seed).split(pw):
            e['mean'].append(np.sqrt(np.mean((yp[b] - yp[a].mean()) ** 2)))
            mm = lgb.LGBMRegressor(n_estimators=300, learning_rate=0.03, num_leaves=7, min_child_samples=60, n_jobs=NJ, verbose=-1, random_state=seed).fit(pw.iloc[a][F], yp[a])
            e['lgb_flags'].append(np.sqrt(np.mean((yp[b] - mm.predict(pw.iloc[b][F])) ** 2)))
        for k_, v_ in e.items(): PR.append(dict(model='paw_' + k_, metric='rmse', cv='kfold5', seed=seed, value=float(np.mean(v_))))
    PAW = pd.DataFrame(PR)
    s = PAW.groupby('model').value.agg(['mean', 'std']).round(4); display(s)
    dd = (PAW[PAW.model == 'paw_mean'].set_index('seed').value - PAW[PAW.model == 'paw_lgb_flags'].set_index('seed').value)
    print(f'{len(pw):,} photos | RMSE gain of the flags model over the mean-only baseline, per seed: {dd.round(4).tolist()}')
    print(f'mean-only RMSE {s.loc["paw_mean", "mean"]:.3f} vs flags LightGBM {s.loc["paw_lgb_flags", "mean"]:.3f} (mean gain {dd.mean():.4f}; seed-to-seed std of the flags RMSE {s.loc["paw_lgb_flags", "std"]:.4f}).')
    verdict = ('The gain is smaller than the seed-to-seed noise or on the order of a hundredth of one RMSE point on a 1-100 score: no usable signal.'
               if (len(SEEDS) < 2 or abs(dd.mean()) < 2 * s.loc['paw_lgb_flags', 'std']) and abs(dd.mean()) < 0.05 else 'The gain is larger than we expected: check before relying on the "no signal" statement in this notebook.')
    print(verdict)
""")

# =====================================================================================================================
md(r'''
## 7. Image features (CLIP)

**Result (static, from our offline run; not recomputed in this notebook).** Frozen OpenCLIP embeddings of the listing photos, added to the text + tabular LightGBM above, improve grouped cross-validation on the same rescuer-grouped folds and 3 seeds:

| Task | Baseline (same run) | + CLIP ViT-B/32 | + CLIP ViT-L/14 |
|---|---|---|---|
| Grouped QWK (nested thresholds) | 0.3822 | 0.4377 (+0.0555, 95% CI 0.0455 to 0.0714) | 0.4537 (+0.0715, CI 0.0654 to 0.0920) |
| Long-stay AUC (100+ days) | 0.7693 | 0.7996 (+0.0303, CI 0.0239 to 0.0424) | 0.8093 (+0.0401, CI 0.0315 to 0.0524) |
| Pawpularity RMSE (5-fold, duplicate-grouped; vs mean predictor) | 20.59 | 17.97 (CI on change -2.87 to -2.38) | 17.45 (CI -3.42 to -2.89) |

All CIs exclude zero. Point values are means over 3 seeds; the **bootstrap CIs use seed 0 only** (rescuer-cluster bootstrap for the adoption tasks, duplicate-cluster bootstrap for Pawpularity). The baseline was recomputed inside the same CLIP script (identical splitter, seeds and LightGBM settings), so it differs slightly from the earlier reference figures used in the reproduction table (QWK 0.3834, AUC 0.7669); the CLIP comparison uses the recomputed 0.3822 / 0.7693, which is also what this notebook's own baseline cells print. Pets with no usable photo (341 of 14,993) get no image features.

*Scope.* This is a notebook experiment only. The PawFund app and its exported `model.json` use **no** CLIP features and no photos (18 typed fields); the app numbers in section 8 are unaffected. Source tables: `results/clip_cv/` (`summary.txt`, `headline.parquet`).

*External pretrained models:* OpenCLIP code is MIT; weights `laion2b_s34b_b79k` (ViT-B/32) and `datacomp_xl_s13b_b90k` (ViT-L/14) are MIT per their Hugging Face model cards (checked 2026-12-25); training data is not covered by that licence.
''')

# =====================================================================================================================
md(r'''
## 8. The model that ships in the product: compact LightGBM, calibration, JSON export

The product runs **in the browser**, so the shipped model must be small and use only fields a shelter can type, with no breed table, no state, no photo, no text beyond length.
We use **18 features**, a 100-round x 5-class LightGBM (500 trees, a few hundred KB of JSON), and a calibrated probability of "100+ days". Hyper-parameters were fixed up front, not tuned on these folds.
The JSON is evaluated by a tiny dependency-free evaluator (`engine.js` in the demo repo); here we check a numpy re-implementation of the same logic against LightGBM.
''')

code(r"""
FEATURES = ['Type', 'Age', 'Gender', 'MaturitySize', 'FurLength', 'Vaccinated', 'Dewormed', 'Sterilized', 'Health',
            'Quantity', 'Fee', 'PhotoAmt', 'VideoAmt', 'desc_len', 'desc_words', 'mixed_breed', 'n_colors', 'rescuer_listings']
CLASSES = [dict(id=0, label='same day', days=0), dict(id=1, label='1-7 days', days=4), dict(id=2, label='8-30 days', days=19),
           dict(id=3, label='31-90 days', days=60), dict(id=4, label='100+ days', days=150)]
DAYS = np.array([c['days'] for c in CLASSES], float)   # ASSUMPTION: class mid-points; class 4 is right-censored at 100 days, 150 is our stand-in

def build_compact(df, rescuer_counts):
    X = pd.DataFrame(index=df.index)
    for c in ['Type', 'Age', 'Gender', 'MaturitySize', 'FurLength', 'Vaccinated', 'Dewormed', 'Sterilized', 'Health', 'Quantity', 'Fee', 'PhotoAmt', 'VideoAmt']:
        X[c] = df[c].astype(float)
    d = df.Description.fillna('')
    X['desc_len'] = d.str.len().astype(float); X['desc_words'] = d.str.split().str.len().fillna(0).astype(float)
    # mixed_breed: Breed1 == 307 (Mixed Breed), or a second, different breed is listed, or an ordinary domestic-hair cat (BreedID 264-266)
    X['mixed_breed'] = (((df.Breed1 == 307) | ((df.Breed2 != 0) & (df.Breed2 != df.Breed1))) | df.Breed1.isin([264, 265, 266])).astype(float)
    X['n_colors'] = (df[['Color1', 'Color2', 'Color3']] > 0).sum(axis=1).clip(lower=1).astype(float)
    X['rescuer_listings'] = df.RescuerID.map(rescuer_counts).astype(float)
    return X[FEATURES]
Xc = build_compact(tr, RESCUER_COUNT).reset_index(drop=True)
PARAMS = dict(objective='multiclass', num_class=5, learning_rate=0.06, n_estimators=100, max_depth=4, num_leaves=15,
              min_child_samples=40, subsample=0.8, subsample_freq=1, colsample_bytree=0.8, reg_lambda=5.0, n_jobs=NJ, verbose=-1)
def fit_c(Xa, ya, seed=0): return lgb.LGBMClassifier(**PARAMS, random_state=seed).fit(Xa.values, ya)

def lr_feats(Xa, Xb):
    cat = ['Type', 'Gender', 'MaturitySize', 'FurLength', 'Vaccinated', 'Dewormed', 'Sterilized', 'Health', 'n_colors']
    Z = pd.concat([Xa, Xb]); C = pd.get_dummies(Z[cat].astype(int).astype(str)).astype(float)
    N = np.log1p(Z[[c for c in Z.columns if c not in cat]].clip(lower=0)); mu, sd = N.iloc[:len(Xa)].mean(), N.iloc[:len(Xa)].std() + 1e-9
    A = np.hstack([C.values, ((N - mu) / sd).values]); return A[:len(Xa)], A[len(Xa):]

REC2 = []; OOFC = {}
def rec2(model, metric, cv, seed, value): REC2.append(dict(model=model, metric=metric, cv=cv, seed=seed, value=float(value)))
for kind in ['grouped', 'random']:
    for seed in SEEDS:
        sp = (StratifiedGroupKFold(K, shuffle=True, random_state=seed).split(Xc, y, groups) if kind == 'grouped' else KFold(K, shuffle=True, random_state=seed).split(Xc))
        P = np.zeros((len(y), 5)); PL = np.zeros((len(y), 5)); fold = np.zeros(len(y), int)
        for f, (i, j) in enumerate(sp):
            P[j] = fit_c(Xc.iloc[i], y[i], seed).predict_proba(Xc.iloc[j].values)
            A, B = lr_feats(Xc.iloc[i], Xc.iloc[j]); PL[j] = LogisticRegression(C=0.5, max_iter=500).fit(A, y[i]).predict_proba(B); fold[j] = f
        OOFC[(kind, seed)] = (P, fold)
        for name, Q in [('lgbm_compact', P), ('logistic', PL)]:
            ev = Q @ np.arange(5)
            rec2(name, 'qwk_nested_thr', kind, seed, qwk(y, nested_predict(ev, y, fold)))
            rec2(name, 'qwk_argmax', kind, seed, qwk(y, Q.argmax(1)))
            rec2(name, 'auc_class4', kind, seed, roc_auc_score(y == 4, Q[:, 4]))
            rec2(name, 'ece_class4_raw', kind, seed, ece_(Q[:, 4], y == 4))
            pc = np.zeros(len(y))   # isotonic calibration fitted on the OTHER folds' out-of-fold predictions (cross-fitted)
            for f in range(K):
                m = fold != f; pc[fold == f] = IsotonicRegression(out_of_bounds='clip', y_min=0, y_max=1).fit(Q[m, 4], (y[m] == 4).astype(float)).predict(Q[fold == f, 4])
            rec2(name, 'ece_class4_isotonic_crossfit', kind, seed, ece_(pc, y == 4))
            rec2(name, 'brier_class4_raw', kind, seed, np.mean((Q[:, 4] - (y == 4)) ** 2))
        rec2('majority', 'qwk_argmax', kind, seed, 0.0); rec2('majority', 'auc_class4', kind, seed, 0.5)
        rec2('majority', 'brier_class4_raw', kind, seed, np.mean(((y == 4).mean() - (y == 4)) ** 2))
        print(kind, 'seed', seed, 'done', f'| {time.time() - T0:.0f}s elapsed', flush=True)
M2 = pd.DataFrame(REC2)
S2 = M2.groupby(['model', 'metric', 'cv']).value.agg(['mean', 'std']).round(4)
display(S2['mean'].unstack('cv'))
""")

code(r"""
# Final model on all rows; calibration knots from the grouped out-of-fold predictions; export to a compact JSON.
def _flatten(node, nodes):
    i = len(nodes); nodes.append(None)
    if 'leaf_value' in node:
        nodes[i] = (-1, 0.0, -1, -1, node['leaf_value']); return i
    assert node['decision_type'] == '<=' and node.get('missing_type', 'None') == 'None', node
    l = _flatten(node['left_child'], nodes); r = _flatten(node['right_child'], nodes)
    nodes[i] = (node['split_feature'], node['threshold'], l, r, 0.0); return i
def export_trees(booster, num_class=5, tsig=10, vsig=9):
    rnd = lambda x, s: float(f'{x:.{s}g}'); out = []
    for t in booster.dump_model()['tree_info']:
        nodes = []; _flatten(t['tree_structure'], nodes)
        out.append(dict(cls=t['tree_index'] % num_class, f=[n[0] for n in nodes], t=[rnd(n[1], tsig) for n in nodes],
                        l=[n[2] for n in nodes], r=[n[3] for n in nodes], v=[rnd(n[4], vsig) for n in nodes]))
    return out
def raw_scores(model, X):     # numpy evaluator of the JSON trees: go left if x <= t
    X = np.asarray(X, float); n = len(X); S = np.tile(np.array(model['init'], float), (n, 1))
    for t_ in model['trees']:
        f = np.array(t_['f']); t = np.array(t_['t']); l = np.array(t_['l']); r = np.array(t_['r']); v = np.array(t_['v']); node = np.zeros(n, int)
        while True:
            internal = f[node] >= 0
            if not internal.any(): break
            xi = X[np.arange(n), np.where(internal, f[node], 0)]
            node = np.where(internal, np.where(xi <= t[node], l[node], r[node]), node)
        S[:, t_['cls']] += v[node]
    return S
def softmax(S): S = S - S.max(axis=1, keepdims=True); E = np.exp(S); return E / E.sum(axis=1, keepdims=True)
def predict_json(model, X):
    P = softmax(raw_scores(model, X)); c = model['calibration']['p_long_stay']
    return P, np.interp(P[:, 4], c['x'], c['y']), P @ np.array([k['days'] for k in model['classes']], float)

P0, fold0 = OOFC[('grouped', SEEDS[0])]
iso = IsotonicRegression(out_of_bounds='clip', y_min=0, y_max=1).fit(P0[:, 4], (y == 4).astype(float))
kx, ky = iso.X_thresholds_, iso.y_thresholds_
if len(kx) > 40:
    idx = np.unique(np.linspace(0, len(kx) - 1, 40).round().astype(int)); kx, ky = kx[idx], ky[idx]
cal = dict(x=[round(float(v), 6) for v in kx], y=[round(float(v), 6) for v in ky])
final = fit_c(Xc, y, 0)
model = dict(meta=dict(version='notebook-1', trained_on='PetFinder Adoption Prediction (model parameters only; no rows, text or images are included)',
                       model_config={k: v for k, v in PARAMS.items() if k not in ('n_jobs', 'verbose')}, library='lightgbm ' + lgb.__version__,
                       split_rule='go to child l if x[f] <= t else r; f == -1 is a leaf with value v; class score = sum of leaf values of that class; probabilities = softmax',
                       probability_output='p_long_stay = isotonic(prob[4]) via np.interp on calibration.p_long_stay; expected_days = sum(prob[k] * classes[k].days)'),
             features=FEATURES, num_class=5, init=[0.0] * 5, trees=export_trees(final.booster_), classes=CLASSES, calibration=dict(p_long_stay=cal))
path = os.path.join(OUT, 'model.json'); json.dump(model, open(path, 'w'), separators=(',', ':'))
print(f'model.json: {os.path.getsize(path) / 1024:.0f} KB | trees: {len(model["trees"])} | calibration knots: {len(cal["x"])}')

# ---- parity check: numpy evaluator of the (round-tripped) JSON vs LightGBM itself ----
def synth_rows(n, seed=123):    # synthetic rows from hand-specified distributions; reads NO real data
    r = np.random.default_rng(seed); d = pd.DataFrame(index=range(n))
    d['Type'] = r.choice([1, 2], n, p=[.55, .45]); d['Age'] = np.minimum(np.round(r.lognormal(2.0, 1.1, n)), 180)
    d['Gender'] = r.choice([1, 2, 3], n, p=[.38, .5, .12]); d['MaturitySize'] = r.choice([1, 2, 3, 4], n, p=[.2, .6, .17, .03])
    d['FurLength'] = r.choice([1, 2, 3], n, p=[.6, .3, .1])
    for c in ['Vaccinated', 'Dewormed', 'Sterilized']: d[c] = r.choice([1, 2, 3], n, p=[.4, .45, .15])
    d['Health'] = r.choice([1, 2, 3], n, p=[.95, .04, .01]); d['Quantity'] = np.minimum(1 + r.poisson(0.5, n), 20)
    d['Fee'] = np.where(r.random(n) < .75, 0, np.round(r.lognormal(4.5, .8, n), -1))
    d['PhotoAmt'] = np.minimum(r.poisson(3, n) + (r.random(n) < .05) * r.integers(5, 20, n), 30); d['VideoAmt'] = r.choice([0, 1, 2], n, p=[.9, .08, .02])
    d['desc_len'] = np.round(r.lognormal(5.5, .9, n)).clip(0, 3000); d['desc_words'] = np.round(d.desc_len / r.uniform(4.6, 6.2, n))
    d['mixed_breed'] = r.choice([0, 1], n, p=[.3, .7]); d['n_colors'] = r.choice([1, 2, 3], n, p=[.4, .4, .2])
    d['rescuer_listings'] = np.minimum(np.round(r.lognormal(1.8, 1.4, n)) + 1, 500)
    return d[FEATURES].astype(float)
model_rt = json.load(open(path))                      # as the browser would see it
S_ = synth_rows(200); Pl = final.predict_proba(S_.values); Pj, p4j, edj = predict_json(model_rt, S_.values)
R_ = Xc.sample(min(500, len(Xc)), random_state=1); Pl_r = final.predict_proba(R_.values); Pj_r, p4j_r, edj_r = predict_json(model_rt, R_.values)
PARITY = dict(synthetic_200_max_abs_diff_probs=float(np.abs(Pj - Pl).max()), real_500_max_abs_diff_probs=float(np.abs(Pj_r - Pl_r).max()),
              real_500_max_abs_diff_calibrated=float(np.abs(p4j_r - np.interp(Pl_r[:, 4], cal['x'], cal['y'])).max()),
              real_500_max_abs_diff_expected_days_over_150=float(np.abs(edj_r - Pl_r @ DAYS).max() / 150))
print('parity (numpy evaluator of model.json vs LightGBM):'); print(json.dumps(PARITY, indent=1))
print('threshold 1e-5:', 'PASS' if max(PARITY.values()) < 1e-5 else 'FAIL')
print('(The browser evaluator, engine.js, is checked against the same fixtures by node tests in the demo repo (parity_test.js); that run needs node and is not repeated in this notebook.)')
""")

code(r"""
# What-if levers: model associations, NOT causal effects. Re-score rows where the lever applies, with the value moved.
def whatif(feature, setter, applies):
    m = applies(Xc).values; A = Xc[m].copy(); B = A.copy(); B = setter(B)
    pa = predict_json(model_rt, A.values)[1]; pb = predict_json(model_rt, B.values)[1]
    return dict(lever=feature, rows_applicable=f'{m.mean():.0%}', mean_change_p_long_stay_pp=float((pb - pa).mean() * 100), share_improved=float(((pb - pa) < 0).mean()))
cpw = float((Xc.desc_len / Xc.desc_words.clip(lower=1)).median())
rows = [whatif('PhotoAmt up to at least 5', lambda B: B.assign(PhotoAmt=np.maximum(B.PhotoAmt, 5)), lambda X: X.PhotoAmt < 5),
        whatif('Description to about 400+ characters', lambda B: B.assign(desc_len=np.maximum(B.desc_len, 400), desc_words=np.maximum(B.desc_words, np.round(400 / cpw))), lambda X: X.desc_len < 400),
        whatif('Add one video', lambda B: B.assign(VideoAmt=np.maximum(B.VideoAmt, 1)), lambda X: X.VideoAmt < 1),
        whatif('Dewormed = Yes', lambda B: B.assign(Dewormed=1.0), lambda X: X.Dewormed != 1),
        whatif('Vaccinated = Yes (EXCLUDED from the product)', lambda B: B.assign(Vaccinated=1.0), lambda X: X.Vaccinated != 1),
        whatif('Sterilized = Yes (EXCLUDED from the product)', lambda B: B.assign(Sterilized=1.0), lambda X: X.Sterilized != 1)]
WHATIF = pd.DataFrame(rows); display(WHATIF.round(3))
print('Sterilised pets in the data are older: median age (months) sterilised %.0f vs not sterilised %.0f, a confound the other features do not fully remove.' % (
    Xc[Xc.Sterilized == 1].Age.median(), Xc[Xc.Sterilized != 1].Age.median()))
""")

# =====================================================================================================================
md(r'''
## 9. From need to expected care days to funding gap, and an allocation replay

How the model feeds the product:

1. **Need.** The model outputs a probability for each speed class. `p_long_stay` is the calibrated probability of "100+ days".
2. **Expected care days.** `expected_days = sum over classes of P(class) x days(class)`, with class lengths set to 0 / 4 / 19 / 60 / 150 days. These class lengths are **our assumption**
   (mid-points of the label's bins; "100+" is right-censored at 100 days, so 150 is a stand-in, not an observation). The product treats expected days as a ranking aid and an illustrative figure, not a measured care duration.
3. **Funding gap.** `gap = expected_days x care cost per day`. The per-day cost is an editable assumption in the product (the demo default is RM 6/day, an illustrative number; no source is claimed).
   Gifts then reduce the gap, and pets with the largest remaining gap and little attention are surfaced first.

The question for the "does the model matter" argument is: **if a fund can cover only the top k% of pets ranked by predicted need, how many of the covered pets really waited 100+ days**, compared with picking at random or by a simple age rule?
We replay this on the grouped out-of-fold predictions of the compact model (never in-sample), with rescuer-cluster bootstrap intervals.
''')

code(r"""
PER_DAY = 6.0   # ASSUMPTION (illustrative RM per day; editable in the product)
ed_oof = P0 @ DAYS
chk = pd.DataFrame(dict(AdoptionSpeed=y, expected_days=ed_oof, gap_RM=ed_oof * PER_DAY, p_class4=P0[:, 4]))
print('Mean model expected care days, by what actually happened (the score should rise, roughly, from fast to slow adoption):')
display(chk.groupby('AdoptionSpeed').agg(n=('expected_days', 'size'), mean_expected_days=('expected_days', 'mean'), mean_p_class4=('p_class4', 'mean')).round(2))
dec = pd.qcut(chk.expected_days, 10, labels=False, duplicates='drop')
display(chk.groupby(dec).agg(n=('expected_days', 'size'), mean_expected_days=('expected_days', 'mean'), observed_class4_rate=('AdoptionSpeed', lambda s: (s == 4).mean())).round(3).rename_axis('risk decile (0 = lowest)'))
print('Funding gap per pet at an ASSUMED RM %.0f/day: median RM %.0f | 90th percentile RM %.0f | max RM %.0f' % (PER_DAY, chk.gap_RM.median(), chk.gap_RM.quantile(.9), chk.gap_RM.max()))
""")

code(r"""
# Allocation replay: cover the top k% ranked by each rule; precision = share of covered pets that truly waited 100+ days.
rng = np.random.default_rng(7); yb = (y == 4); tie = rng.random(len(y))
scores = dict(model=P0[:, 4], youngest_first=-(age_arr + tie * 0.5), oldest_first=age_arr + tie * 0.5, random=rng.random(len(y)))
def top_share(sc, idx, k):
    n = len(idx); m = max(1, int(round(k * n))); o = idx[np.argsort(-sc[idx], kind='stable')[:m]]
    return yb[o].mean(), yb[o].sum() / yb[idx].sum()
KS = [0.05, 0.10, 0.20, 0.30, 0.50]
byr = rows_by_group; bres = {(st, k): [] for st in scores for k in KS}; brng2 = np.random.default_rng(11)
for b in range(BOOT):
    idx = np.concatenate(byr[brng2.integers(0, len(byr), len(byr))])
    for st in scores:
        for k in KS: bres[(st, k)].append(top_share(scores[st], idx, k))
allidx = np.arange(len(y)); AR = []
for st in scores:
    for k in KS:
        pt = top_share(scores[st], allidx, k); arr = np.array(bres[(st, k)])
        AR.append(dict(strategy=st, top_frac=k, precision=pt[0], precision_lo=np.percentile(arr[:, 0], 2.5), precision_hi=np.percentile(arr[:, 0], 97.5),
                       recall=pt[1], base_rate=yb.mean(), n_boot=BOOT))
for k in KS:
    for base in ['random', 'youngest_first', 'oldest_first']:
        d = np.array(bres[('model', k)])[:, 0] - np.array(bres[(base, k)])[:, 0]
        AR.append(dict(strategy=f'model_minus_{base}', top_frac=k, precision=d.mean(), precision_lo=np.percentile(d, 2.5), precision_hi=np.percentile(d, 97.5), n_boot=BOOT))
ALLOC = pd.DataFrame(AR)
t = ALLOC[ALLOC.strategy.isin(scores)].pivot(index='top_frac', columns='strategy', values='precision')[['model', 'oldest_first', 'youngest_first', 'random']]
t.insert(1, 'model 95% CI', [f'({ALLOC[(ALLOC.strategy == "model") & (ALLOC.top_frac == k)].precision_lo.iloc[0]:.3f}, {ALLOC[(ALLOC.strategy == "model") & (ALLOC.top_frac == k)].precision_hi.iloc[0]:.3f})' for k in t.index])
t['model recall'] = [ALLOC[(ALLOC.strategy == 'model') & (ALLOC.top_frac == k)].recall.iloc[0] for k in t.index]
print(f'Precision of covering the top-k% pets (base rate of class 4 = {yb.mean():.3f}); 95% CI by rescuer-cluster bootstrap ({BOOT} draws):')
display(t.round(3))
dm = ALLOC[ALLOC.strategy.str.startswith('model_minus')].assign(diff_pp=lambda d: d.precision * 100, lo_pp=lambda d: d.precision_lo * 100, hi_pp=lambda d: d.precision_hi * 100)
display(dm[['strategy', 'top_frac', 'diff_pp', 'lo_pp', 'hi_pp']].round({'top_frac': 2, 'diff_pp': 1, 'lo_pp': 1, 'hi_pp': 1}))
plt.figure(figsize=(5.5, 3.6))
for st, c in [('model', 'C0'), ('oldest_first', 'C1'), ('random', 'C2'), ('youngest_first', 'C3')]: plt.plot(KS, [t.loc[k, st] for k in KS], 'o-', color=c, label=st)
plt.axhline(yb.mean(), color='k', ls=':', lw=1); plt.xlabel('share of pets covered'); plt.ylabel('share truly waiting 100+ days'); plt.legend(); plt.title('Allocation replay (grouped OOF)'); plt.tight_layout(); plt.show()
print('Caveats: one platform, Malaysia 2018-19. "Truly class 4" is the platform outcome label, not a measure of care cost. Covering a pet with funds does not by itself change its adoption outcome; this shows targeting quality only.')
print('"Youngest-first" is a weak straw man (young pets are adopted fastest, so it does worse than random); oldest-first is the fairer simple rule.')
""")

# =====================================================================================================================
md(r'''
## 10. Reproduction check against our reference numbers

The reference column holds values from our earlier runs of the same code (`results/summary.txt` for the rich baselines and `validation.md` for the compact model; 3 seeds x 5 folds).
They are pasted in here as constants **only for comparison**; the "computed" column is what this run produced. A difference is reported, not hidden.
''')

code(r"""
def g1(model, metric, cv): v = M1[(M1.model == model) & (M1.metric == metric) & (M1.cv == cv)].value; return float(v.mean())
def g2(model, metric, cv): v = M2[(M2.model == model) & (M2.metric == metric) & (M2.cv == cv)].value; return float(v.mean())
REF = [  # (label, reference, computed, tolerance)
    ('rich: lgb_tab_text grouped nested QWK', 0.3834, g1('lgb_tab_text', 'qwk_nested_thr', 'grouped'), 0.01),
    ('rich: lgb_tab grouped nested QWK', 0.3839, g1('lgb_tab', 'qwk_nested_thr', 'grouped'), 0.01),
    ('rich: linear ridge grouped nested QWK', 0.3637, g1('linear_ridge', 'qwk_nested_thr', 'grouped'), 0.01),
    ('rich: lgb_bin_tab_text grouped AUC not-adopted-100d', 0.7669, g1('lgb_bin_tab_text', 'auc_not_adopted_100d', 'grouped'), 0.01),
    ('rich: lgb_bin_tab_text random AUC not-adopted-100d', 0.8208, g1('lgb_bin_tab_text', 'auc_not_adopted_100d', 'random'), 0.01),
    ('rich: const_mean grouped RMSE', 1.1777, g1('const_mean', 'rmse', 'grouped'), 0.01),
    ('rich: lgb_tab_text grouped RMSE', 1.0758, g1('lgb_tab_text', 'rmse', 'grouped'), 0.01),
    ('compact: lgbm grouped QWK nested', 0.365, g2('lgbm_compact', 'qwk_nested_thr', 'grouped'), 0.01),
    ('compact: lgbm grouped AUC class 4', 0.761, g2('lgbm_compact', 'auc_class4', 'grouped'), 0.01),
    ('compact: lgbm random AUC class 4', 0.788, g2('lgbm_compact', 'auc_class4', 'random'), 0.01),
    ('compact: logistic grouped AUC class 4', 0.737, g2('logistic', 'auc_class4', 'grouped'), 0.01),
    ('compact: logistic grouped QWK nested', 0.317, g2('logistic', 'qwk_nested_thr', 'grouped'), 0.01),
    ('compact: ECE raw grouped', 0.0102, g2('lgbm_compact', 'ece_class4_raw', 'grouped'), 0.005),
]
if pw is not None:
    REF += [('Pawpularity: mean-only RMSE', 20.5879, float(PAW[PAW.model == 'paw_mean'].value.mean()), 0.05),
            ('Pawpularity: flags LightGBM RMSE', 20.5844, float(PAW[PAW.model == 'paw_lgb_flags'].value.mean()), 0.05)]
REFDF = pd.DataFrame([dict(quantity=a, reference=b, computed=c, delta=c - b, tolerance=d, status='OK' if abs(c - b) <= d else 'DIFFERS') for a, b, c, d in REF])
display(REFDF.round(4))
if FAST: print('FAST smoke mode (rescuer subsample, one seed, fewer trees): differences from the reference are EXPECTED and mean nothing about the full run.')
elif (REFDF.status == 'DIFFERS').any(): print('Some quantities differ from the reference by more than the tolerance: see the table. We do not edit either column.')
else: print('All compared quantities reproduce within the stated tolerance.')
""")

code(r"""
# Headline summary, assembled from the values computed above (no typed-in numbers).
a = lambda m, k, c, s=S1: s.loc[(m, k, c), 'mean']
lo, hi = CI.set_index('quantity').loc['AUC 100d, lgb_bin_tab_text', ['lo95', 'hi95']]
qlo, qhi = CI.set_index('quantity').loc['QWK nested, lgb_tab_text', ['lo95', 'hi95']]
print(f'Rich model (tabular + text), grouped by rescuer, mean of {len(SEEDS)} seed(s) x {K} folds:')
print(f'  nested QWK {a("lgb_tab_text", "qwk_nested_thr", "grouped"):.3f} (95% cluster-bootstrap CI {qlo:.3f}-{qhi:.3f}, seed {SEEDS[0]}) | AUC "not adopted in 100d" {a("lgb_bin_tab_text", "auc_not_adopted_100d", "grouped"):.3f} (CI {lo:.3f}-{hi:.3f})')
print(f'  random folds would report AUC {a("lgb_bin_tab_text", "auc_not_adopted_100d", "random"):.3f}: optimism of {a("lgb_bin_tab_text", "auc_not_adopted_100d", "random") - a("lgb_bin_tab_text", "auc_not_adopted_100d", "grouped"):+.3f} from rescuer leakage')
print(f'  constant-mean baseline QWK {a("const_mean", "qwk_nested_thr", "grouped"):.3f}, ridge {a("linear_ridge", "qwk_nested_thr", "grouped"):.3f}; age alone gives AUC {point["AUC 100d, age only (no model)"]:.3f}')
print(f'Compact in-browser model (18 features), grouped: nested QWK {S2.loc[("lgbm_compact", "qwk_nested_thr", "grouped"), "mean"]:.3f}, AUC {S2.loc[("lgbm_compact", "auc_class4", "grouped"), "mean"]:.3f}; logistic baseline AUC {S2.loc[("logistic", "auc_class4", "grouped"), "mean"]:.3f}')
k10 = ALLOC[(ALLOC.strategy == 'model') & (ALLOC.top_frac == 0.10)].iloc[0]; r10 = ALLOC[(ALLOC.strategy == 'random') & (ALLOC.top_frac == 0.10)].iloc[0]; o10 = ALLOC[(ALLOC.strategy == 'oldest_first') & (ALLOC.top_frac == 0.10)].iloc[0]
print(f'Allocation replay, top 10% of pets: model precision {k10.precision:.3f} ({k10.precision_lo:.3f}-{k10.precision_hi:.3f}) vs random {r10.precision:.3f} vs oldest-first {o10.precision:.3f}; base rate {yb.mean():.3f}')
if pw is not None: print(f'Pawpularity flags: RMSE {PAW[PAW.model == "paw_lgb_flags"].value.mean():.3f} vs mean-only {PAW[PAW.model == "paw_mean"].value.mean():.3f} (see section 6); the product builds no appeal score from them.')

# ---- write aggregate tables as Parquet (no row-level data) ----
tabs = dict(baseline_metrics=M1, baseline_summary=S1.reset_index(), bootstrap_ci=CI, error_analysis=ERR, calibration_deciles=CAL, compact_metrics=M2,
            compact_summary=S2.reset_index(), whatif=WHATIF, allocation_replay=ALLOC, reproduction_check=REFDF)
if pw is not None: tabs['pawpularity_rmse'] = PAW
for nm, df_ in tabs.items(): df_.to_parquet(os.path.join(OUT, nm + '.parquet'), index=False)
json.dump(dict(parity=PARITY, fast_mode=FAST, seeds=SEEDS, boot=BOOT, lightgbm=lgb.__version__, runtime_s=round(time.time() - T0)), open(os.path.join(OUT, 'run_info.json'), 'w'), indent=1)
print('wrote', len(tabs), 'Parquet tables + model.json + run_info.json to', OUT, f'| total runtime {time.time() - T0:.0f}s')
""")

# =====================================================================================================================
md(r'''
## 11. Licence, credits, and sources

**Licence.** Code in this notebook: MIT. Written text (markdown): CC BY 4.0. The competition data is *not* part of this licence and is not redistributed; it stays under the competition rules.
The exported `model.json` contains only fitted model parameters and aggregate statistics. Third-party libraries (LightGBM, scikit-learn, pandas, numpy, matplotlib) keep their own licences.

**Credit for ideas.** This notebook's code was written from scratch; we did not copy code from any public notebook or repository. We studied public notebooks for this competition and credit the *ideas* below
(their Kaggle pages carried an Apache 2.0 licence panel when we checked on 2026-12-25; linked GitHub repos that we looked at are MIT). Panels can be changed by authors after our check.

| Idea / pattern | Credited notebook(s) |
|---|---|
| Grouped-vs-random CV harness (rescuer-grouped folds; random folds inflate AUC) | adrianmcmahon, "AI Fur Good: Who Needs Funding Most? Starter EDA" (kaggle.com/code/adrianmcmahon/ai-fur-good-who-needs-funding-most-starter-eda) |
| Rescuer-cluster bootstrap confidence intervals | parajulitilaks, "HomeSooner" (kaggle.com/code/parajulitilaks/homesooner-in-browser-adoption-model); yassineelkhattam, "SecondChance Match" (kaggle.com/code/yassineelkhattam/secondchance-match-rehoming-urgency-grouped-cv) |
| Python-vs-browser parity tests | ravibatchu, "PawPledge: Zero-Cost Browser ML Widget" (kaggle.com/code/ravibatchu/pawpledge-zero-cost-browser-ml-widget-petfinder); khamalputra, "StayFund" (kaggle.com/code/khamalputra/stayfund); parajulitilaks, "HomeSooner" |
| Expected days in care from speed-class probabilities | monya1, "How Much Will This Pet Cost?" (kaggle.com/code/monya1/ai-fur-good-how-much-will-this-pet-cost) |
| Tree-ensemble to JSON export for in-browser inference | ravibatchu; khamalputra |

See `ATTRIBUTION.md` next to this notebook for the same list in the repository.

**Sources and assumptions.** The notebook itself cites no external figure. The product's cost sheet (not this notebook) rests on inputs that are *assumptions*, labelled as such in the writeup; where we opened a source, the writeup links it:

* donor conversion: assumed 0.5 / 1.5 / 3 percent; the only anchor is a secondary summary of the M+R Benchmarks (iDonate blog, linked in the writeup), not the primary report;
* gift size and gifts per donor per month: assumptions with no benchmark for micro-gifts; wallet top-up batching is a design hypothesis;
* card fee 2.9 percent + $0.30: Stripe's public list price (stripe.com/pricing; nonprofit and Malaysia pricing not checked);
* free-tier limits: GitHub Pages and Cloudflare documentation pages linked in the writeup (limits can change);
* language-model price per million tokens in the comparison row: an illustrative assumption, not a quote;
* care cost per animal-day (RM 6, editable in the app): illustrative only, no shelter source;
* length of stay as a proxy for care cost: an assumption, no literature cited.

**Own data fields.** `rescuer_listings` (how many listings a rescuer has) is counted over the train and test files together (no labels are used). It is a transductive count; in the app a shelter types it in for a new listing.

Limitations in one place: one platform, Malaysia 2018-19; the outcome label is a proxy; class lengths in days are assumed; donor behaviour is not in this data; survivorship (only listed pets); no causal claim for any what-if.
''')

# =====================================================================================================================
md(r'''## 12. How sensitive is targeting to the inputs and the budget?

Repeat the grouped evaluation for each seed. Compare the deployed specification with 60 trees per class, a binary long-stay classifier, and a version excluding the transductive listing count. Each fold holds out whole rescuers. The last two columns give the share of actual long stays among the highest raw risks at two coverage levels. Min and max show seed variation, not confidence bounds. Brier uses raw probabilities. This is a ranking exercise before the app applies costs, views and unmet need.

The compact specification averaged 0.7565 AUC in the audit versus 0.7390 without the count. A newly onboarded shelter may report a different count from the historical snapshot. Validate that field prospectively. The binary variant cannot estimate the five duration probabilities used for care days. For a live pilot, randomize eligible visitors between direct giving and an optional shared pool. Compare net receipts per eligible visitor after refunds and fees, and track how much reaches low-view pets by species. Stop for any unreconciled payout.''')
code(r'''audit_rows=[]
for seed in SEEDS:
 for name,X in [('compact',Xc),('without_counts',Xc.iloc[:,:-1]),('binary',Xc),('small',Xc)]:
    pred=np.zeros(len(y))
    for i,j in StratifiedGroupKFold(K,shuffle=True,random_state=seed).split(X,y,groups):
        assert not set(groups[i]).intersection(groups[j])
        params=PARAMS.copy()
        target=y
        if name=='binary':
            params.update(objective='binary',num_class=1)
            target=(y==4).astype(int)
        if name=='small':params.update(n_estimators=60)
        pred[j]=lgb.LGBMClassifier(**params,random_state=seed).fit(X.values[i],target[i]).predict_proba(X.values[j])[:,-1]
    z=(y==4)
    audit_rows.append(dict(seed=seed,model=name,auc=roc_auc_score(z,pred),brier=np.mean((pred-z)**2),**{'top'+str(k):z[np.argsort(-pred,kind='stable')[:round(len(y)*k/100)]].mean() for k in [10,20]}))
    print(audit_rows[-1],flush=True)
display(pd.DataFrame(audit_rows).groupby('model')[['auc','brier','top10','top20']].agg(['mean','min','max']).round(5))''')
nb = {"cells": CELLS, "metadata": {"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
                                    "language_info": {"name": "python"}}, "nbformat": 4, "nbformat_minor": 5}
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pawfund_model.ipynb')
json.dump(nb, open(out, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
print('wrote', out, len(CELLS), 'cells')
