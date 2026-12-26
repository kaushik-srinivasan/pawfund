"""Train the compact LightGBM need model, export demo/app/model.json (+ parity fixture), optional grouped-CV validation.
Usage (scratch venv has lightgbm):
  python train_export.py --data <dir with train/train.csv, test/test.csv> [--cv] [--out-app ../app] [--out-docs ../docs] [--scratch DIR]
Competition data is read from --data only; nothing derived row-wise is written into demo/ (only model params, aggregates, synthetic fixture)."""
import argparse, json, os, time, warnings, datetime
import numpy as np, pandas as pd, lightgbm as lgb
from sklearn.model_selection import StratifiedGroupKFold, KFold
from sklearn.metrics import cohen_kappa_score, roc_auc_score
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression
import pfmodel as pm, synth
warnings.filterwarnings('ignore')
ap = argparse.ArgumentParser()
ap.add_argument('--data', default=r'data/petfinder-adoption-prediction')
ap.add_argument('--out-app', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'app'))
ap.add_argument('--out-docs', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'docs'))
ap.add_argument('--scratch', default=r'scratch')
ap.add_argument('--cv', action='store_true'); ap.add_argument('--seeds', type=int, default=3); ap.add_argument('--boot', type=int, default=1000)
a = ap.parse_args()
os.makedirs(a.out_app, exist_ok=True); os.makedirs(a.out_docs, exist_ok=True); os.makedirs(a.scratch, exist_ok=True)
t0 = time.time()
tr = pd.read_csv(f'{a.data}/train/train.csv'); te = pd.read_csv(f'{a.data}/test/test.csv')
counts = pd.concat([tr.RescuerID, te.RescuerID]).value_counts()   # listings per rescuer (label-free; train+test)
X = pm.build_features(tr, counts); y = tr.AdoptionSpeed.values; groups = tr.RescuerID.values; K = 5
PARAMS = dict(objective='multiclass', num_class=5, learning_rate=0.06, n_estimators=100, max_depth=4, num_leaves=15,
              min_child_samples=40, subsample=0.8, subsample_freq=1, colsample_bytree=0.8, reg_lambda=5.0, n_jobs=2, verbose=-1)
def fit(Xa, ya, seed=0): return lgb.LGBMClassifier(**PARAMS, random_state=seed).fit(Xa.values, ya)

# ---------- final model on all rows + calibration from grouped OOF ----------
def grouped_oof(seed):
    oof = np.zeros((len(y), 5)); fold = np.zeros(len(y), int)
    for f, (i, j) in enumerate(StratifiedGroupKFold(K, shuffle=True, random_state=seed).split(X, y, groups)):
        oof[j] = fit(X.iloc[i], y[i], seed).predict_proba(X.iloc[j].values); fold[j] = f
    return oof, fold
oof0, fold0 = grouped_oof(0)
iso = IsotonicRegression(out_of_bounds='clip', y_min=0, y_max=1).fit(oof0[:, 4], (y == 4).astype(float))
# thin isotonic knots (unique x, <=40 knots by quantile of x)
kx, ky = iso.X_thresholds_, iso.y_thresholds_
if len(kx) > 40:
    idx = np.unique(np.linspace(0, len(kx) - 1, 40).round().astype(int)); kx, ky = kx[idx], ky[idx]
cal = dict(x=[round(float(v), 6) for v in kx], y=[round(float(v), 6) for v in ky])

final = fit(X, y, 0); booster = final.booster_
trees = pm.export_trees(booster)
inits = [0.0] * 5   # LightGBM folds boost_from_average into the first iteration's leaves
# ---------- fresh-input defaults for UI from data (documented ranges kept) ----------
meta_cv = {}
model = dict(
    meta=dict(version='1.0', created=datetime.date.today().isoformat(), trained_on='PetFinder Adoption Prediction (model parameters only)',
              licence_note='Contains only fitted model parameters (tree splits and leaf values) and aggregate statistics derived from the PetFinder.my Adoption Prediction competition data, which is licensed for non-commercial/competition use and is not redistributed here. No rows, descriptions, images or identifiers from the data are included.',
              n_train=int(len(tr)), split_rule='Go to child l if x[f] <= t, else child r. Inputs are never NaN (UI validates). A node with f == -1 is a leaf and returns v. Score of class k = init[k] + sum of leaf values of trees with cls == k; probabilities = softmax over the 5 scores.',
              probability_output='probs = softmax(scores). p_long_stay = isotonic(probs[4]) using calibration.p_long_stay knots (np.interp: linear between knots, clipped at the ends). expected_days = sum(probs[k] * classes[k].days) (uncalibrated softmax).',
              model_config=dict({k: v for k, v in PARAMS.items() if k not in ('n_jobs', 'verbose')}, library='lightgbm ' + lgb.__version__),
              cv={}, whatif=pm.WHATIF, whatif_excluded=pm.WHATIF_EXCLUDED, whatif_note='Model associations in historical listings, NOT causal effects. Re-scoring with a lever changed shows how the model score moves; it does not prove that the change will speed up adoption.',
              chars_per_word=float(round((X.desc_len / X.desc_words.clip(lower=1)).median(), 3))),
    features=pm.FEATURES, ui=pm.UI, num_class=5, init=inits, trees=trees, classes=pm.CLASSES, calibration=dict(p_long_stay=cal))

# ---------- parity fixture (synthetic rows, truth = LightGBM booster itself) ----------
S = synth.sample_rows(200, seed=123)
Pl = final.predict_proba(S.values)
_, p4json, ed = pm.predict(model, S.values)
Pj, _, _ = pm.predict(model, S.values)
fix = dict(note='SYNTHETIC rows (hand-specified distributions, no real data). Expected values computed with the original LightGBM booster before JSON rounding.',
           features=pm.FEATURES, rows=S.values.tolist(), probs=Pl.tolist(),
           p_long_stay=np.interp(Pl[:, 4], cal['x'], cal['y']).tolist(),
           expected_days=(Pl @ np.array([c['days'] for c in pm.CLASSES], float)).tolist())
json.dump(fix, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'parity_fixture.json'), 'w'), separators=(',', ':'))
py_parity = float(np.abs(Pj - Pl).max()); print('python-json vs lightgbm max abs diff (synthetic):', py_parity)
Rr = X.sample(500, random_state=1); real_diff = float(np.abs(pm.predict(model, Rr.values)[0] - final.predict_proba(Rr.values)).max())
print('python-json vs lightgbm max abs diff (500 real rows, local only):', real_diff)
model['meta']['parity_python_max_abs_diff'] = max(py_parity, real_diff)

def save_model():
    p = os.path.join(a.out_app, 'model.json'); json.dump(model, open(p, 'w'), separators=(',', ':'))
    print('model.json KB', os.path.getsize(p) / 1024, 'trees', len(trees), f'{time.time()-t0:.0f}s')
save_model()
if not a.cv: raise SystemExit

# ---------- validation ----------
M = []
def rec(model_, metric, cv, seed, value): M.append(dict(model=model_, metric=metric, cv=cv, seed=seed, value=float(value)))
def qwk(yy, p): return cohen_kappa_score(yy, p, weights='quadratic')
def opt_thr(p, yy, init=(0.5, 1.5, 2.5, 3.5)):
    th = list(init)
    for _ in range(3):
        for i in range(4):
            best, bs = th[i], -1
            for c in np.linspace(th[i] - 0.6, th[i] + 0.6, 49):
                t2 = sorted(th[:i] + [c] + th[i + 1:]); s = qwk(yy, np.digitize(p, t2))
                if s > bs: bs, best = s, c
            th[i] = best; th = sorted(th)
    return th
def ece(p, yb, bins=10):
    b = np.minimum((p * bins).astype(int), bins - 1); e = 0.0
    for k in range(bins):
        m = b == k
        if m.any(): e += m.mean() * abs(p[m].mean() - yb[m].mean())
    return e
def lr_feats(Xa, Xb):
    cat = ['Type', 'Gender', 'MaturitySize', 'FurLength', 'Vaccinated', 'Dewormed', 'Sterilized', 'Health', 'n_colors']
    Z = pd.concat([Xa, Xb]); C = pd.get_dummies(Z[cat].astype(int).astype(str)).astype(float)
    N = np.log1p(Z[[c for c in Z.columns if c not in cat]].clip(lower=0)); mu, sd = N.iloc[:len(Xa)].mean(), N.iloc[:len(Xa)].std() + 1e-9
    A = np.hstack([C.values, ((N - mu) / sd).values]); return A[:len(Xa)], A[len(Xa):]
days = np.array([c['days'] for c in pm.CLASSES], float)
oofs = {}
for kind in ['grouped', 'random']:
    for seed in range(a.seeds):
        sp = (StratifiedGroupKFold(K, shuffle=True, random_state=seed).split(X, y, groups) if kind == 'grouped' else KFold(K, shuffle=True, random_state=seed).split(X))
        P = np.zeros((len(y), 5)); PL = np.zeros((len(y), 5)); fold = np.zeros(len(y), int)
        for f, (i, j) in enumerate(sp):
            P[j] = fit(X.iloc[i], y[i], seed).predict_proba(X.iloc[j].values)
            A, B = lr_feats(X.iloc[i], X.iloc[j]); PL[j] = LogisticRegression(C=0.5, max_iter=500).fit(A, y[i]).predict_proba(B); fold[j] = f
        oofs[(kind, seed)] = (P, fold)
        for name, Q in [('lgbm_compact', P), ('logistic', PL)]:
            ev = Q @ np.arange(5)
            pred = np.zeros(len(y), int)
            for f in range(K):
                th = opt_thr(ev[fold != f], y[fold != f]); pred[fold == f] = np.digitize(ev[fold == f], th)
            rec(name, 'qwk_nested_thr_expected_speed', kind, seed, qwk(y, pred))
            rec(name, 'qwk_argmax', kind, seed, qwk(y, Q.argmax(1)))
            rec(name, 'auc_class4', kind, seed, roc_auc_score(y == 4, Q[:, 4]))
            rec(name, 'ece_class4_raw', kind, seed, ece(Q[:, 4], y == 4))
            # cross-fitted isotonic calibration (fit on other folds' OOF)
            pc = np.zeros(len(y))
            for f in range(K):
                m = fold != f; pc[fold == f] = IsotonicRegression(out_of_bounds='clip', y_min=0, y_max=1).fit(Q[m, 4], (y[m] == 4).astype(float)).predict(Q[fold == f, 4])
            rec(name, 'ece_class4_isotonic_crossfit', kind, seed, ece(pc, y == 4))
            rec(name, 'brier_class4_raw', kind, seed, np.mean((Q[:, 4] - (y == 4)) ** 2))
        # majority baseline (majority class from training folds) + constant prob
        rec('majority', 'qwk_argmax', kind, seed, 0.0); rec('majority', 'auc_class4', kind, seed, 0.5)
        rec('majority', 'ece_class4_raw', kind, seed, abs((y == 4).mean() - np.mean([(y[fold != f] == 4).mean() for f in range(K)])))
        rec('majority', 'brier_class4_raw', kind, seed, np.mean(((y == 4).mean() - (y == 4)) ** 2))
        print(kind, seed, {m['metric']: round(m['value'], 3) for m in M if m['model'] == 'lgbm_compact' and m['cv'] == kind and m['seed'] == seed and m['metric'] in ('qwk_nested_thr_expected_speed', 'auc_class4')}, f'{time.time()-t0:.0f}s', flush=True)

# ---------- allocation replay (grouped OOF seed 0) ----------
P0, fold0 = oofs[('grouped', 0)]; s_model = P0[:, 4]; yb = (y == 4)
rng = np.random.default_rng(7); age = tr.Age.values.astype(float)
tie = rng.random(len(y))
scores = dict(model=s_model, youngest_first=-(age + tie * 0.5), oldest_first=age + tie * 0.5, random=rng.random(len(y)))
def top_share(sc, idx, k):
    n = len(idx); m = max(1, int(round(k * n))); o = idx[np.argsort(-sc[idx], kind='stable')[:m]]
    return yb[o].mean(), yb[o].sum() / yb[idx].sum()
KS = [0.05, 0.10, 0.20, 0.30, 0.50]
byr = pd.Series(np.arange(len(y))).groupby(groups).apply(lambda s: s.values).values
bootres = {(st, k): [] for st in scores for k in KS}
brng = np.random.default_rng(11)
for b in range(a.boot):
    idx = np.concatenate(byr[brng.integers(0, len(byr), len(byr))])
    for st in scores:
        for k in KS:
            bootres[(st, k)].append(top_share(scores[st], idx, k))
allidx = np.arange(len(y)); AR = []
for st in scores:
    for k in KS:
        pt = top_share(scores[st], allidx, k); arr = np.array(bootres[(st, k)])
        AR.append(dict(strategy=st, top_frac=k, precision_class4=pt[0], precision_lo=np.percentile(arr[:, 0], 2.5), precision_hi=np.percentile(arr[:, 0], 97.5),
                       recall_class4=pt[1], recall_lo=np.percentile(arr[:, 1], 2.5), recall_hi=np.percentile(arr[:, 1], 97.5), base_rate=yb.mean(), n_boot=a.boot, cv='grouped'))
for k in KS:   # paired difference vs baselines
    for base in ['random', 'youngest_first', 'oldest_first']:
        d = np.array(bootres[('model', k)])[:, 0] - np.array(bootres[(base, k)])[:, 0]
        AR.append(dict(strategy=f'model_minus_{base}', top_frac=k, precision_class4=d.mean(), precision_lo=np.percentile(d, 2.5), precision_hi=np.percentile(d, 97.5), n_boot=a.boot, cv='grouped'))
ar = pd.DataFrame(AR); ar.to_parquet(os.path.join(a.out_docs, 'validation_allocation.parquet'), index=False)
met = pd.DataFrame(M); met.to_parquet(os.path.join(a.out_docs, 'validation_metrics.parquet'), index=False)
summ = met.groupby(['model', 'metric', 'cv']).value.agg(['mean', 'std']).round(4); summ.to_parquet(os.path.join(a.out_docs, 'validation_summary.parquet'))
print(summ.to_string()); print(ar.round(3).to_string())
# store cv numbers in model.json
g = lambda m, k, c: float(met[(met.model == m) & (met.metric == k) & (met.cv == c)].value.mean())
model['meta']['cv'] = {c: dict(qwk_nested_thr=g('lgbm_compact', 'qwk_nested_thr_expected_speed', c), qwk_argmax=g('lgbm_compact', 'qwk_argmax', c),
                              auc_class4=g('lgbm_compact', 'auc_class4', c), ece_class4_raw=g('lgbm_compact', 'ece_class4_raw', c)) for c in ['grouped', 'random']}
model['meta']['cv']['note'] = f'mean of {a.seeds} seeds x 5 folds; grouped = StratifiedGroupKFold by RescuerID (the honest estimate), random = plain KFold (optimistic)'
save_model()
