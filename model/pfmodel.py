"""Shared definitions for the PawFund client-side need model.
Feature spec, UI spec, feature builder for the competition CSV (local use only), tree export / numpy evaluator.
Competition data is read from a user-supplied path and is NEVER written into demo/."""
import json, math
import numpy as np, pandas as pd

FEATURES = ['Type', 'Age', 'Gender', 'MaturitySize', 'FurLength', 'Vaccinated', 'Dewormed', 'Sterilized', 'Health',
            'Quantity', 'Fee', 'PhotoAmt', 'VideoAmt', 'desc_len', 'desc_words', 'mixed_breed', 'n_colors', 'rescuer_listings']
CLASSES = [dict(id=0, label='same day', days=0), dict(id=1, label='1-7 days', days=4), dict(id=2, label='8-30 days', days=19),
           dict(id=3, label='31-90 days', days=60), dict(id=4, label='100+ days', days=150)]
YNS = [[1, 'Yes'], [2, 'No'], [3, 'Not sure']]
UI = [
 dict(name='Type', label='Animal', kind='select', options=[[1, 'Dog'], [2, 'Cat']], default=1, help='Dog or cat.'),
 dict(name='Age', label='Age (months)', kind='number', min=0, max=180, default=12, help='Age in months. 12 months = 1 year. Use 0 for under 1 month.'),
 dict(name='Gender', label='Sex', kind='select', options=[[1, 'Male'], [2, 'Female'], [3, 'Mixed group (several animals)']], default=1, help='Choose "Mixed group" if the listing covers several animals of both sexes.'),
 dict(name='MaturitySize', label='Size when fully grown', kind='select', options=[[1, 'Small'], [2, 'Medium'], [3, 'Large'], [4, 'Extra large']], default=2, help='Expected adult size.'),
 dict(name='FurLength', label='Fur length', kind='select', options=[[1, 'Short'], [2, 'Medium'], [3, 'Long']], default=1, help='Length of the coat.'),
 dict(name='Vaccinated', label='Vaccinated', kind='select', options=YNS, default=2, help='Has the pet had its vaccinations?'),
 dict(name='Dewormed', label='Dewormed', kind='select', options=YNS, default=2, help='Has the pet been treated for worms?'),
 dict(name='Sterilized', label='Spayed / neutered', kind='select', options=YNS, default=2, help='Has the pet been spayed or neutered?'),
 dict(name='Health', label='Health', kind='select', options=[[1, 'Healthy'], [2, 'Minor injury or illness'], [3, 'Serious injury or illness']], default=1, help='Current health condition.'),
 dict(name='Quantity', label='Number of pets in this listing', kind='number', min=1, max=20, default=1, help='How many animals are offered in this single listing (litters are often listed together).'),
 dict(name='Fee', label='Adoption fee (RM)', kind='number', min=0, max=2000, default=0, help='Adoption fee in Malaysian ringgit; 0 = free.'),
 dict(name='PhotoAmt', label='Number of photos', kind='number', min=0, max=30, default=3, help='Photos uploaded with the listing.'),
 dict(name='VideoAmt', label='Number of videos', kind='number', min=0, max=5, default=0, help='Videos uploaded with the listing.'),
 dict(name='desc_len', label='Description length (characters)', kind='number', min=0, max=3000, default=300, derive='description_chars', help='Computed automatically from the description text box if the UI has one.'),
 dict(name='desc_words', label='Description length (words)', kind='number', min=0, max=600, default=55, derive='description_words', help='Computed automatically from the description text box if the UI has one.'),
 dict(name='mixed_breed', label='Breed type', kind='select', options=[[0, 'Purebred / specific breed'], [1, 'Mixed or domestic (non-pedigree)']], default=1, help='Mixed-breed dogs and ordinary domestic short/medium/long-hair cats count as "mixed or domestic".'),
 dict(name='n_colors', label='Number of coat colours', kind='select', options=[[1, '1 colour'], [2, '2 colours'], [3, '3 colours']], default=1, help='How many distinct colours the coat has (max 3).'),
 dict(name='rescuer_listings', label='Listings by this rescuer / shelter', kind='number', min=1, max=500, default=10, help='How many pets this rescuer or shelter has listed on the platform (including this one).'),
]
# what-if levers: model associations, NOT causal effects
WHATIF = [
 dict(feature='PhotoAmt', label='Add photos', action='set_min', value=5, text='Listings with at least 5 photos'),
 dict(feature='desc_len', label='Write a fuller description', action='set_min', value=400, also_set=dict(desc_words='desc_len / meta.chars_per_word'), text='A description of about 400+ characters'),
 dict(feature='VideoAmt', label='Add a short video', action='set_min', value=1, text='Add one video'),
 dict(feature='Dewormed', label='Deworm', action='set_value', value=1, text='Deworm and mark Dewormed = Yes'),
]
# Welfare actions the model does NOT reward: shown on average to RAISE modelled long-stay risk (confounded with age / listing style),
# so the UI should not present them as "profile fixes". Kept here for transparency; see docs/validation.md.
WHATIF_EXCLUDED = [
 dict(feature='Vaccinated', action='set_value', value=1, reason='average model effect is slightly adverse (+0.5 pp) and helps only a quarter of rows; confounded'),
 dict(feature='Sterilized', action='set_value', value=1, reason='average model effect is adverse (+7 pp): sterilised pets in the data are older on average; a strong confound, not a reason to avoid sterilising'),
]

def build_features(df, rescuer_counts):
    """df = competition-style frame (Type..Description, RescuerID). rescuer_counts = Series RescuerID->listings."""
    X = pd.DataFrame(index=df.index)
    for c in ['Type', 'Age', 'Gender', 'MaturitySize', 'FurLength', 'Vaccinated', 'Dewormed', 'Sterilized', 'Health', 'Quantity', 'Fee', 'PhotoAmt', 'VideoAmt']:
        X[c] = df[c].astype(float)
    d = df.Description.fillna('')
    X['desc_len'] = d.str.len().astype(float)
    X['desc_words'] = d.str.split().str.len().fillna(0).astype(float)
    # mixed_breed: Breed1==307 ("Mixed Breed"), or a second breed is listed that differs from the first,
    # or the cat is an ordinary domestic hair cat (BreedID 264/265/266 = non-pedigree)
    dom = df.Breed1.isin([264, 265, 266])
    X['mixed_breed'] = (((df.Breed1 == 307) | ((df.Breed2 != 0) & (df.Breed2 != df.Breed1))) | dom).astype(float)
    X['n_colors'] = (df[['Color1', 'Color2', 'Color3']] > 0).sum(axis=1).clip(lower=1).astype(float)
    X['rescuer_listings'] = df.RescuerID.map(rescuer_counts).astype(float)
    return X[FEATURES]

# ---------------- tree export / evaluation ----------------
def _flatten(node, nodes):
    i = len(nodes); nodes.append(None)
    if 'leaf_value' in node:
        nodes[i] = (-1, 0.0, -1, -1, node['leaf_value']); return i
    assert node['decision_type'] == '<=' and node.get('missing_type', 'None') == 'None', node
    l = _flatten(node['left_child'], nodes); r = _flatten(node['right_child'], nodes)
    nodes[i] = (node['split_feature'], node['threshold'], l, r, 0.0); return i

def export_trees(booster, num_class=5, tsig=10, vsig=9):
    def rnd(x, s): return float(f'{x:.{s}g}')
    out = []
    for t in booster.dump_model()['tree_info']:
        nodes = []; _flatten(t['tree_structure'], nodes)
        out.append(dict(cls=t['tree_index'] % num_class, f=[n[0] for n in nodes], t=[rnd(n[1], tsig) for n in nodes],
                        l=[n[2] for n in nodes], r=[n[3] for n in nodes], v=[rnd(n[4], vsig) for n in nodes]))
    return out

def raw_scores(model, X):
    """numpy evaluator of model.json trees: go left if x<=t. X: (n, n_features) float."""
    X = np.asarray(X, float); n = len(X); K = model['num_class']
    S = np.tile(np.array(model['init'], float), (n, 1))
    for tr in model['trees']:
        f = np.array(tr['f']); t = np.array(tr['t']); l = np.array(tr['l']); r = np.array(tr['r']); v = np.array(tr['v'])
        node = np.zeros(n, int)
        while True:
            internal = f[node] >= 0
            if not internal.any(): break
            fi = f[node]; xi = X[np.arange(n), np.where(internal, fi, 0)]
            nxt = np.where(xi <= t[node], l[node], r[node])
            node = np.where(internal, nxt, node)
        S[:, tr['cls']] += v[node]
    return S

def softmax(S):
    S = S - S.max(axis=1, keepdims=True); E = np.exp(S); return E / E.sum(axis=1, keepdims=True)

def iso_apply(x, kx, ky):
    return np.interp(x, kx, ky)

def predict(model, X):
    P = softmax(raw_scores(model, X))
    cal = model.get('calibration', {}).get('p_long_stay')
    p4 = iso_apply(P[:, 4], cal['x'], cal['y']) if cal else P[:, 4]
    days = np.array([c['days'] for c in model['classes']], float)
    return P, p4, P @ days
