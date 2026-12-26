"""Average model response to each what-if lever over the training rows (ASSOCIATION, not causal). Local data only.
Usage: python whatif_check.py [--data DIR]; writes demo/docs/validation_whatif.parquet and patches meta.whatif_avg_effect_pp into app/model.json."""
import sys, os, json, argparse, numpy as np, pandas as pd
import pfmodel as pm
H = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser(); ap.add_argument('--data', default=r'data/petfinder-adoption-prediction'); a = ap.parse_args()
tr = pd.read_csv(f'{a.data}/train/train.csv'); te = pd.read_csv(f'{a.data}/test/test.csv')
cnt = pd.concat([tr.RescuerID, te.RescuerID]).value_counts(); X = pm.build_features(tr, cnt)
mp = os.path.join(H, '..', 'app', 'model.json'); model = json.load(open(mp)); cpw = model['meta']['chars_per_word']
base = pm.predict(model, X.values)[1]; rows = []
for w in pm.WHATIF + [dict(w, label='(excluded)') for w in pm.WHATIF_EXCLUDED]:
    f = w['feature']; X2 = X.copy(); cur = X2[f]
    m = (cur < w['value']) if w['action'] == 'set_min' else (cur != w['value'])
    X2.loc[m, f] = w['value']
    if f == 'desc_len': X2.loc[m, 'desc_words'] = np.round(w['value'] / cpw)
    d = pm.predict(model, X2.values)[1] - base
    rows.append(dict(lever=f, target=w['value'], excluded=w.get('label') == '(excluded)', n_applicable=int(m.sum()), frac_applicable=round(float(m.mean()), 3),
                     mean_delta_p_long_stay_pp=round(float(100 * d[m].mean()), 2), share_improved=round(float((d[m] < -1e-9).mean()), 3)))
r = pd.DataFrame(rows); print(r.to_string()); r.to_parquet(os.path.join(H, '..', 'docs', 'validation_whatif.parquet'), index=False)
model['meta']['whatif_avg_effect_pp'] = {x['lever']: x['mean_delta_p_long_stay_pp'] for x in rows if not x['excluded']}
json.dump(model, open(mp, 'w'), separators=(',', ':'))
