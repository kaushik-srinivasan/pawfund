"""Synthetic feature rows from hand-specified marginals (reads NO real data). Used for the parity fixture."""
import numpy as np, pandas as pd
from pfmodel import FEATURES

def sample_rows(n, seed=0):
    r = np.random.default_rng(seed)
    d = pd.DataFrame(index=range(n))
    d['Type'] = r.choice([1, 2], n, p=[.55, .45])
    d['Age'] = np.minimum(np.round(r.lognormal(2.0, 1.1, n)), 180)
    d['Gender'] = r.choice([1, 2, 3], n, p=[.38, .5, .12])
    d['MaturitySize'] = r.choice([1, 2, 3, 4], n, p=[.2, .6, .17, .03])
    d['FurLength'] = r.choice([1, 2, 3], n, p=[.6, .3, .1])
    for c in ['Vaccinated', 'Dewormed', 'Sterilized']: d[c] = r.choice([1, 2, 3], n, p=[.4, .45, .15])
    d['Health'] = r.choice([1, 2, 3], n, p=[.95, .04, .01])
    d['Quantity'] = np.minimum(1 + r.poisson(0.5, n), 20)
    d['Fee'] = np.where(r.random(n) < .75, 0, np.round(r.lognormal(4.5, .8, n), -1))
    d['PhotoAmt'] = np.minimum(r.poisson(3, n) + (r.random(n) < .05) * r.integers(5, 20, n), 30)
    d['VideoAmt'] = r.choice([0, 1, 2], n, p=[.9, .08, .02])
    d['desc_len'] = np.round(r.lognormal(5.5, .9, n)).clip(0, 3000)
    d['desc_words'] = np.round(d.desc_len / r.uniform(4.6, 6.2, n))
    d['mixed_breed'] = r.choice([0, 1], n, p=[.3, .7])
    d['n_colors'] = r.choice([1, 2, 3], n, p=[.4, .4, .2])
    d['rescuer_listings'] = np.minimum(np.round(r.lognormal(1.8, 1.4, n)) + 1, 500)
    return d[FEATURES].astype(float)
