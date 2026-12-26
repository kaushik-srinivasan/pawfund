"""Generate demo/app/pets.json: 24 clearly FICTIONAL pets (invented names, shelters and descriptions; no photos, no real data).
Model outputs are computed from demo/app/model.json with the numpy evaluator in pfmodel.py (no lightgbm needed)."""
import json, os, sys, hashlib
import numpy as np
import pfmodel as pm
HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.join(HERE, '..', 'app')
SHELTERS = {  # fictional; listings = value of the 'rescuer_listings' feature
 'S1': ('Rumah Harapan Sentosa (fictional)', 45), 'S2': ('Taman Kasih Paws Haven (fictional)', 12),
 'S3': ('Kampung Ekor Panjang Rescue (fictional)', 120), 'S4': ('Lorong Bulan Cat Corner (fictional)', 8),
 'S5': ('Sungai Biru Animal Aid (fictional)', 30), 'S6': ('Auntie Mei, independent rescuer (fictional)', 2)}
# name, species, shelter, age_mo, sex(1M 2F 3mixed), size, fur, vacc, deworm, steril, health, qty, fee_rm, photos, videos, mixed, colours, hue, description
P = [
 ('Biskut', 1, 'S1', 4, 1, 2, 1, 1, 1, 2, 1, 1, 150, 6, 1, 1, 2, 32, 'Biskut is a bouncy brown puppy who loves chasing leaves. Sudah divaksin dan sangat manja! He is learning to sit and walks nicely on a lead. Best with a family that has a small garden and lots of patience. Biskut sleeps through the night and gets along with children and other puppies.'),
 ('Mochi', 2, 'S4', 2, 2, 1, 1, 2, 2, 2, 1, 1, 0, 2, 0, 1, 1, 40, 'Tiny white kitten, very sleepy.'),
 ('Pak Belang', 2, 'S3', 84, 1, 2, 1, 1, 1, 1, 1, 1, 0, 7, 1, 1, 2, 25, 'Pak Belang is a calm, striped senior gentleman of seven years. Dia suka duduk di tepi tingkap dan memerhati burung. Neutered, vaccinated and dewormed, he is happy to be the only cat in a quiet home. He is not fussy about food and purrs the moment you sit beside him. A lap-warmer looking for a retirement home of his own.'),
 ('Comot', 1, 'S3', 30, 1, 3, 1, 3, 2, 2, 1, 1, 0, 1, 0, 1, 1, 28, 'Big friendly dog. Needs space.'),
 ('Kiko & Kaka', 2, 'S2', 3, 3, 1, 2, 1, 1, 2, 1, 2, 80, 8, 1, 0, 2, 200, 'Two fluffy kitten brothers, about three months old, who must be adopted together because they are inseparable. Mereka suka bermain bola kecil dan tidur bertindih. Both are litter-trained, vaccinated and dewormed. They have a long soft coat that needs gentle brushing, and they are curious about everything. Perfect for a home with another playful pet or someone working from home.'),
 ('Sambal', 1, 'S5', 18, 2, 2, 1, 1, 1, 1, 1, 1, 0, 4, 0, 1, 2, 12, 'Sambal is a spicy little girl full of energy. She was rescued from the roadside near a market and has bloomed since. Spayed and fully vaccinated. She needs daily walks and enjoys fetch. Sesuai untuk keluarga yang aktif.'),
 ('Tuan Puteri', 2, 'S4', 14, 2, 2, 3, 2, 1, 2, 1, 1, 200, 5, 0, 0, 2, 330, 'A pedigree-type long-haired princess with a grumpy face and a soft heart. Rehomed because her owner moved overseas. Healthy, indoor only.'),
 ('Gajah', 1, 'S3', 96, 1, 4, 1, 3, 3, 2, 2, 1, 0, 2, 0, 1, 1, 20, 'Gajah is an eight-year-old gentle giant with a limp from an old injury. Dia tidak suka kucing. He just wants a warm porch and slow walks, and he deserves it.'),
 ('Pelangi', 2, 'S6', 6, 2, 1, 1, 2, 2, 2, 1, 3, 0, 1, 0, 1, 3, 280, 'Three calico sisters found under a car. Free to good home.'),
 ('Roti', 1, 'S1', 8, 2, 2, 2, 1, 2, 2, 1, 1, 100, 5, 0, 1, 2, 38, 'Roti is a golden, fluffy eight-month-old who is a little shy at first but warms up in minutes with a treat. Sudah divaksin. She loves other dogs and playing with the hose in the garden. Not yet spayed; the shelter will help with the voucher after adoption.'),
 ('Si Hitam', 2, 'S2', 36, 1, 2, 1, 1, 1, 1, 1, 1, 0, 3, 0, 1, 1, 250, 'Black cats are lucky. Come and meet him.'),
 ('Nasi Lemak', 1, 'S5', 2, 3, 1, 1, 2, 2, 2, 1, 5, 0, 9, 1, 1, 3, 45, 'A litter of five very small puppies, around two months old, born to a stray mother who is also looking for a home. They are weaned and eating puppy food. Masih belum divaksin tapi doktor haiwan akan tolong. Each pup has a different personality: the bold one, the shy one, the howler, the cuddler and the thief of socks. Adopters will be visited at home before approval.'),
 ('Ratu', 2, 'S1', 48, 2, 2, 2, 1, 1, 1, 1, 1, 120, 4, 0, 0, 2, 310, 'Ratu is a four-year-old Persian mix with a calm, queenly attitude. Spayed and vaccinated. She tolerates brushing and enjoys sitting on high shelves. Sesuai untuk rumah apartment yang tenang.'),
 ('Lucky', 1, 'S3', 60, 1, 2, 1, 2, 2, 2, 3, 1, 0, 1, 0, 1, 1, 22, 'Lucky survived an accident and is recovering. Needs surgery money.'),
 ('Cik Manja', 2, 'S4', 10, 2, 1, 1, 1, 1, 1, 1, 1, 0, 6, 1, 1, 2, 35, 'Cik Manja lives up to her name: she follows you from room to room and demands attention. Spayed, vaccinated, dewormed and litter-trained. She plays well with cats and is curious about dogs. A true companion cat who talks back when you speak to her.'),
 ('Abang Garang', 1, 'S5', 24, 1, 3, 1, 2, 2, 2, 1, 1, 0, 3, 0, 1, 2, 8, 'Abang Garang sounds fierce but is a softie. He barks at the postman, then rolls over for belly rubs. Looking for an experienced owner with a fenced yard. Baik dengan kanak-kanak yang lebih besar.'),
 ('Kuning', 2, 'S6', 1, 3, 1, 1, 2, 2, 2, 1, 4, 0, 3, 0, 1, 1, 48, 'Four tiny kittens, just opened eyes. Need bottle feeding.'),
 ('Bijan', 1, 'S2', 12, 1, 2, 1, 1, 1, 1, 1, 1, 250, 5, 0, 0, 2, 15, 'Bijan is a one-year-old pedigree-type with a handsome dark saddle and a quick mind. Fully vaccinated, dewormed and neutered. He knows sit, down and paw, and is eager to learn more. Because he is clever he needs mental games and regular exercise. We ask a small adoption fee that goes straight to vet care.'),
 ('Puteh', 2, 'S3', 120, 2, 2, 1, 2, 2, 2, 2, 1, 0, 2, 0, 1, 1, 220, 'Old lady with kidney problems. Quiet. Needs medicine each day. Sayang dia.'),
 ('Tompok', 2, 'S1', 5, 1, 1, 1, 1, 1, 2, 1, 1, 60, 7, 0, 1, 3, 30, 'Tompok is a five-month-old tabby-and-white boy with a patch over one eye. He rides on shoulders, loves feather toys and eats everything. Dewormed and vaccinated, ready to be neutered next month. Boleh tinggal dengan anjing yang peramah. He will be a joy to a family with kids.'),
 ('Ketupat', 1, 'S5', 15, 2, 1, 1, 1, 1, 1, 1, 1, 0, 2, 0, 1, 1, 52, 'Small, quiet girl. Vaccinated, spayed. Likes laps.'),
 ('Kopi O', 1, 'S3', 72, 1, 2, 1, 3, 3, 3, 1, 1, 0, 1, 0, 1, 1, 24, 'Kopi O is a six-year-old coffee-coloured dog who spent most of his life on a chain. He is wary of loud noises but loves slow, quiet company. He does best with one calm person and a routine. Vaccination status unknown; our vet will check him in the first week. Tolong beri dia peluang kedua untuk hidup dengan tenang dan selamat di rumah yang penuh kasih sayang.'),
 ('Gebu', 2, 'S4', 9, 3, 1, 3, 1, 1, 1, 1, 2, 150, 10, 2, 0, 2, 320, 'Gebu and Gebo are nine-month-old fluffy siblings with plush cream coats, listed together as a pair. Both are neutered, vaccinated and dewormed, and have been raised among children and a gentle dog. They love window perches, chasing laser dots and sleeping in a heap. Their previous family could not keep them because of allergies. Photos and videos show their sweet, sleepy habits and how well they groom each other. A good home would be one with a secure balcony or catio and someone around in the evenings.'),
 ('Awan', 2, 'S6', 20, 1, 2, 1, 3, 3, 3, 1, 1, 0, 1, 0, 1, 1, 210, 'Grey cat, shy. Found near a mamak stall.'),
]
model = json.load(open(os.path.join(APP, 'model.json')))
rows, pets = [], []
for i, p in enumerate(P):
    (name, typ, sh, age, sex, size, fur, vac, dew, ste, hea, qty, fee, ph, vid, mix, ncol, hue, desc) = p
    sname, listings = SHELTERS[sh]
    f = dict(Type=typ, Age=age, Gender=sex, MaturitySize=size, FurLength=fur, Vaccinated=vac, Dewormed=dew, Sterilized=ste, Health=hea,
             Quantity=qty, Fee=fee, PhotoAmt=ph, VideoAmt=vid, desc_len=len(desc), desc_words=len(desc.split()), mixed_breed=mix, n_colors=ncol, rescuer_listings=listings)
    rows.append([f[k] for k in pm.FEATURES])
    pets.append(dict(id=f'fic-{i+1:02d}', name=name, species='dog' if typ == 1 else 'cat', description=desc, shelter=sname,
                     fee_rm=fee, features=f,
                     avatar=dict(species='dog' if typ == 1 else 'cat', hue=hue, saturation=45 + (i * 7) % 30, size=size, fur=fur,
                                 ears=('floppy' if i % 3 else 'pointy') if typ == 1 else 'pointy', tail='long' if i % 2 else 'short', spots=bool(ncol >= 2), muzzle_light=bool(i % 4 == 0), age_months=age),
                     fictional=True))
P_, p4, ed = pm.predict(model, np.array(rows, float))
for pet, pr, a, e in zip(pets, P_, p4, ed):
    pet['model'] = dict(p_long_stay=round(float(a), 4), expected_days=round(float(e), 1), probs=[round(float(x), 4) for x in pr])
out = dict(note='ALL pets, names, shelters and descriptions in this file are FICTIONAL, invented for the demo. No photos; avatars are simple generated shapes. No data from the PetFinder competition is included. Model outputs come from model.json (association-based, not causal).',
           currency='RM', model_version=model['meta']['version'], pets=pets)
json.dump(out, open(os.path.join(APP, 'pets.json'), 'w'), ensure_ascii=False, indent=1)
print(len(pets), 'pets; p_long_stay range', round(float(p4.min()), 3), round(float(p4.max()), 3), 'expected_days', round(float(ed.min()), 1), round(float(ed.max()), 1))
