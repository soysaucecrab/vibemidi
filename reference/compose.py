"""Toccata and Fugue in C minor (boss battle). Time unit: one 16th note. Bar = 16."""
import json, sys
import mido

BAR, BPM = 16, 152
N = []            # (track, start, dur, pitch, vel)
VO = {v: [] for v in 'SATB'}   # fugue voices, for the counterpoint check
MARK = []         # (bar, name)
REG = []          # (start, registration 0..1) for the renderer and CC11

def add(tr, t, d, p, v=100, gate=.92):
    N.append((tr, t, max(.25, d*gate), p, v))

# ------------------------------------------------------------ harmony helpers
SC = [0, 2, 3, 5, 7, 8, 10]                      # C natural minor collection
CH = {'Cm': (0, 3, 7), 'Cm7': (0, 3, 7, 10), 'C': (0, 4, 7), 'C7': (0, 4, 7, 10), 'Ab': (8, 0, 3), 'Fm': (5, 8, 0), 'G': (7, 11, 2),
      'G7': (7, 11, 2, 5), 'Eb': (3, 7, 10), 'Bb': (10, 2, 5), 'Bb7': (10, 2, 5, 8), 'D0': (2, 5, 8, 0), 'Db': (1, 5, 8),
      'F#o': (6, 9, 0, 3), 'Bo': (11, 2, 5, 8), 'Gm': (7, 10, 2), 'F': (5, 9, 0), 'F7': (5, 9, 0, 3), 'D7': (2, 6, 9, 0), 'Gb9': (7, 11, 2, 5, 8)}

def scale_for(ch):
    s = set(SC); pcs = CH[ch]
    for p in pcs:
        if p not in s:
            for n in (p-1, p+1):          # replace the clashing neighbour
                n %= 12
                if n in s and n not in pcs: s.discard(n); break
            s.add(p)
    return s

def tones(ch, lo, hi):
    return [p for p in range(lo, hi+1) if p % 12 in CH[ch]]

def near(pc, ref):
    return min((p for p in range(ref-7, ref+8) if p % 12 == pc % 12), key=lambda p: abs(p-ref))

def step(p, k, s):
    d = 1 if k > 0 else -1
    while k:
        p += d
        if p % 12 in s: k -= d
    return p

# ------------------------------------------------------------ figurations (8 sixteenths)
FIG = {'rock': [3, 2, 1, 2, 3, 1, 2, 1], 'arch': [0, 1, 2, 3, 4, 3, 2, 1], 'fall': [4, 3, 2, 3, 2, 1, 2, 0],
       'bari': [4, 0, 4, 1, 4, 2, 4, 1], 'climb': [0, 2, 1, 3, 2, 4, 3, 5]}

def fig(tr, t, ch, kind, base, v=100):
    if kind in ('down', 'up'):
        s = scale_for(ch); p = min(tones(ch, base-6, base+18), key=lambda q: abs(q-(base+(12 if kind == 'down' else 0))))
        for i in range(8):
            add(tr, t+i, 1, p, v+(6 if i % 4 == 0 else -4)); p = step(p, -1 if kind == 'down' else 1, s)
        return
    T = tones(ch, base-2, base+26)
    for i, k in enumerate(FIG[kind]):
        add(tr, t+i, 1, T[k], v+(6 if i % 4 == 0 else -4))

def stabs(tr, t, ch, base, v=96, hits=((0, 3), (3, 3), (6, 2), (8, 3), (11, 3), (14, 2)), n=3):
    T = tones(ch, base, base+16)[:n]
    for o, d in hits:
        for p in T: add(tr, t+o, d, p, v+(8 if o in (0, 8) else 0), .7)

def bell(t, p, v=110, d=32): add('bell', t, d, p, v, 1)
def ped(t, seq, v=108, oct2=False):
    for p, d in seq:
        if p:
            add('ped', t, d, p, v)
            if oct2 and p-12 >= 36: add('ped', t, d, p-12, v)
        t += d
    return t

def chord(tr, t, d, ps, v=118, gate=.95):
    for p in ps: add(tr, t, d, p, v, gate)

t0 = 0
def sec(name, reg):
    MARK.append((t0//BAR, name)); REG.append((t0, reg))

# ============================================================ 1. opening, 12 bars
sec('Intro', 1.0)
def blow(t, ch, lh, rh, pd, run_top, updown, bl):
    chord('rh', t, 4, rh); chord('lh', t, 4, lh); ped(t, [(pd, 4)], 122, True); bell(t, bl, 122)
    s = scale_for(ch); p = near(run_top % 12, run_top)       # 32nds in octaves, 28 notes, 14 sixteenths
    x = t+5
    for i in range(38):
        if x >= t+24: break
        add('rh', x, .5, p, 104); add('lh', x, .5, p-12, 100)
        if not 62 <= step(p, updown, s) <= 98: updown = -updown
        p = step(p, updown, s); x += .5
    chord('rh', t+24, 2, rh, 120, .8); chord('lh', t+24, 2, lh, 120, .8); ped(t+24, [(pd, 2)], 120, True)
    chord('rh', t+27, 2, rh, 120, .8); chord('lh', t+27, 2, lh, 120, .8); ped(t+27, [(pd, 2)], 120, True)
    chord('rh', t+30, 2, rh, 124, .8); chord('lh', t+30, 2, lh, 124, .8); ped(t+30, [(pd, 2)], 124, True)
blow(0, 'Cm', [48, 55, 60, 63], [67, 72, 75, 79, 84], 48, 96, -1, 60)
blow(32, 'Ab', [48, 56, 60, 63], [68, 72, 75, 80, 84], 48, 60, 1, 63)
blow(64, 'F#o', [48, 54, 60, 63], [69, 72, 78, 81, 84], 48, 93, -1, 60)
blow(96, 'Gb9', [47, 53, 55, 62], [65, 71, 74, 79, 83], 43, 65, 1, 55)
# alternating-hands climb over a G pedal
dim = ['Bo', 'Bo', 'Cm', 'F#o', 'G7', 'Bo', 'F#o', 'Gb9']
for h, ch in enumerate(dim):
    t = 128+h*8; T = tones(ch, 52+h*2, 96)
    for i in range(8):
        k = i//2
        if i % 2 == 0: add('lh', t+i, 1, T[k], 104); add('lh', t+i, 1, T[k]-12 if T[k]-12 >= 40 else T[k+2], 100)
        else: add('rh', t+i, 1, T[k+3], 106); add('rh', t+i, 1, T[min(k+5, len(T)-1)], 104)
    bell(t, 55 if h % 2 == 0 else 67, 92+h*4, 8)
for b in range(4): ped(128+b*16, [(43, 6), (43, 2), (43, 4), (43, 2), (43, 2)], 110+b*4, False)
t0 = 192

# ============================================================ 2. toccata, 32 bars
sec('Toccata', .92); LOOP_A = t0
TH = [[(48, 6), (48, 2), (51, 4), (50, 4)], [(48, 8), (44, 8)], [(41, 6), (43, 2), (44, 4), (41, 4)], [(43, 8), (47, 4), (50, 4)],
      [(51, 6), (50, 2), (48, 4), (43, 4)], [(46, 6), (44, 2), (43, 4), (39, 4)], [(44, 6), (43, 2), (41, 4), (38, 4)], [(43, 4), (41, 4), (39, 4), (38, 4)]]
THC = ['Cm', 'Ab', 'Fm', 'G', 'Cm', 'Eb', 'D0', 'G7']
K = [('rock', 'fall'), ('rock', 'arch'), ('bari', 'fall'), ('bari', 'climb'), ('rock', 'fall'), ('arch', 'fall'), ('bari', 'down'), ('climb', 'up')]
for b in range(8):
    t = t0+b*16; c = THC[b]
    fig('rh', t, c, K[b][0], 67); fig('rh', t+8, c, K[b][1], 67); stabs('lh', t, c, 52); ped(t, TH[b], 116)
bell(t0, 60, 118); bell(t0+64, 55, 100); bell(t0+112, 67, 100)
t0 += 128
# theme on top in full chords, 16ths in the left hand, pedal in leaping eighths
for b in range(8):
    t = t0+b*16; c = THC[b]; x = t
    for p, d in TH[b]:
        top = p+36; T = [q for q in tones(c, top-12, top-1)]
        chord('rh', x, d, sorted(set([top, top-12]+T[-2:])), 112); x += d
    fig('lh', t, c, 'arch', 48, 96); fig('lh', t+8, c, K[b][1] if K[b][1] not in ('up', 'climb') else 'rock', 48, 96)
    r = near(CH[c][0], 43); f = near(CH[c][2], r+7) if near(CH[c][2], r+7) > r else r+7
    ped(t, [(r, 2), (r+12, 2), (r, 2), (f, 2), (r, 2), (r+12, 2), (f, 2), (r, 2)], 106)
bell(t0, 72, 112); bell(t0+32, 65, 96); bell(t0+64, 63, 104); bell(t0+96, 62, 96)
t0 += 128
# falling fifths to the Neapolitan, both hands running in contrary motion
SQ = ['Fm', 'Bb7', 'Eb', 'Ab', 'Db', 'D0', 'G', 'Gb9']
for b, c in enumerate(SQ):
    t = t0+b*16; r = near(CH[c][0], 43)
    fig('rh', t, c, 'down', 74-b); fig('rh', t+8, c, 'climb', 68)
    if b % 2: stabs('lh', t, c, 52, 100)
    else: fig('lh', t, c, 'up', 48, 98); fig('lh', t+8, c, 'fall', 50, 98)
    ped(t, [(r, 6), (r, 2), (near(CH[c][1], r+4), 4), (near(CH[c][2], r+5), 4)], 112); bell(t, 60+(CH[c][0] % 12) if CH[c][0] < 8 else 48+CH[c][0], 100, 16)
t0 += 128
CL = ['Cm', 'Cm7', 'Ab', 'G', 'Fm', 'F#o', 'G', 'G7']; BL = [48, 46, 44, 43, 41, 42, 43, 43]
for b, c in enumerate(CL[:7]):
    t = t0+b*16
    fig('rh', t, c, 'bari', 67+b, 104); fig('rh', t+8, c, 'bari' if b % 2 else 'climb', 67+b, 104)
    stabs('lh', t, c, 53, 104, n=4); r = BL[b]; ped(t, [(r, 3), (r, 3), (r, 2), (r+12 if r+12 < 60 else r, 3), (r, 3), (r, 2)], 116)
    if b % 2 == 0: bell(t, [60, 63, 65, 67][b//2], 106)
t = t0+112                                   # everything stops, one unison run falls into the fugue
chord('rh', t, 2, [71, 74, 77, 79, 83], 124, .8); chord('lh', t, 2, [47, 53, 55, 59], 124, .8); ped(t, [(43, 2)], 124); bell(t, 55, 116)
p = 91; s = scale_for('G7')
for i in range(12):
    add('rh', t+4+i, 1, p, 100); p = step(p, -1, s)
t0 += 128

# ============================================================ 3. fugue, 44 bars
S0 = [(72, 4), (75, 2), (74, 2), (72, 2), (71, 2), (72, 2), (67, 2),
      (80, 2), (77, 1), (79, 1), (80, 1), (79, 1), (77, 1), (75, 1), (74, 2), (77, 2), (82, 2), (80, 2),
      (79, 2), (75, 1), (77, 1), (79, 1), (77, 1), (75, 1), (74, 1), (72, 2), (75, 2), (80, 2), (79, 2),
      (77, 2), (74, 1), (75, 1), (77, 1), (75, 1), (74, 1), (72, 1), (71, 2), (74, 2), (79, 2), (77, 2)]
C1 = [(p, 2) for p in [60, 63, 67, 65, 63, 62, 60, 64, 65, 68, 65, 69, 70, 68, 65, 62, 63, 67, 63, 67, 68, 67, 63, 60, 62, 65, 62, 66, 67, 65, 62, 59]]
C2 = [(None, 2), (67, 6), (67, 4), (67, 2), (67, 2)]
for a, b_ in ((72, 70), (70, 68), (68, 67)): C2 += [(a, 6), (a, 2), (b_, 4), (b_, 4)]
C4 = [(63, 4), (60, 2), (59, 2), (60, 2), (62, 2), (63, 2), (67, 2), (65, 16), (63, 16), (62, 16)]
TR = {'S': 'rh', 'A': 'rh', 'T': 'lh', 'B': 'ped'}
def voice(v, t, seq, sh=0, vel=100, m=None):
    for p, d in seq:
        if p is not None:
            q = m(p)+sh if m else p+sh
            add(TR[v], t, d, q, vel, .9 if d < 4 else .96); VO[v].append((t, d, q))
        t += d
def to_major(p):                               # C minor -> Eb major, by scale degree
    DEG = {0: (0, 0), 2: (1, 0), 3: (2, 0), 4: (2, 0), 5: (3, 0), 6: (3, 1), 7: (4, 0), 8: (5, 0), 9: (5, 0), 10: (6, 0), 11: (6, 0)}
    d, a = DEG[p % 12]; o = p//12; d += 2
    return (o+d//7)*12+SC[d % 7]+a
# sequence cells on a chord: P = 3 1 2 3 2 1 7, Q = 3 5 1 7
def cell(ch, kind, ref):
    r, th = CH[ch][0], CH[ch][1]; s = scale_for(ch); x = near(th, ref)
    root = x-((th-r) % 12); sec_ = step(root, 1, s)
    sv = CH[ch][3] if len(CH[ch]) > 3 else [q for q in range(root-1, root-3, -1) if q % 12 in s][0] % 12
    if kind == 'P': return [(x, 2), (root, 1), (sec_, 1), (x, 1), (sec_, 1), (root, 1), (near(sv, root-2), 1)]
    fi = x+((CH[ch][2]-th) % 12); up = root+12
    if kind == 'P2':
        z = near(r, ref); a = step(z, 1, s); b = near(th, z+3); f = b+((CH[ch][2]-th) % 12)
        return [(z, 1), (a, 1), (b, 1), (f, 1), (b, 1), (a, 1), (z, 2)]
    if kind == 'Q2':
        z = near(CH[ch][2], ref); return [(z, 4), (z-((CH[ch][2]-th) % 12), 2), (z, 2)]
    return [(x, 2), (fi, 2), (up, 2), (near(sv, up-2), 2)]
def walk(chs, ref, lo=36, hi=60):
    out = []; r = near(CH[chs[0]][0], ref)
    for i, c in enumerate(chs):
        nx = CH[chs[(i+1) % len(chs)]][0]; up = r+((nx-r) % 12); dn = up-12
        g = up if (up <= hi and (up-r <= 6 or dn < lo)) else dn
        a = near(CH[c][1], r+3) if r+4 <= hi else near(CH[c][1], r-8); b_ = near(CH[c][2], r+7) if r+7 <= hi else near(CH[c][2], r-5); e = r
        out += [(r, 2), (a, 2), (b_, 2), (e, 2)]; r = g
    return out, r
def link(t, lead, ref, chs, others, vel):
    voice(lead, t, cell(chs[0], 'P', ref)+cell(chs[1], 'Q', ref-6), 0, vel)
    for v, seq in others.items(): voice(v, t, seq, 0, vel)

sec('Fugue', .72)
voice('A', t0, S0, 0, 96); link(t0+64, 'A', 75, ('Cm', 'D7'), {}, 96); t0 += 80
REG.append((t0, .84))
voice('S', t0, S0, 7, 98); voice('A', t0, C1, 7, 92)
link(t0+64, 'S', 82, ('Gm', 'G7'), {'A': [(67, 4), (70, 4), (67, 4), (65, 4)]}, 98); t0 += 80
REG.append((t0, .84)); bell(t0, 60, 74)
voice('T', t0, S0, -12, 104); voice('S', t0, C1, 12, 92); voice('A', t0, C2, 0, 90)
link(t0+64, 'T', 63, ('Cm', 'D7'), {'S': [(84, 4), (87, 4), (86, 4), (84, 4)], 'A': [(67, 8), (69, 8)]}, 100); t0 += 80
REG.append((t0, .86)); bell(t0, 55, 88)
voice('B', t0, S0, -29, 116); voice('T', t0, C1, -5, 94); voice('S', t0, C2, 7, 94); voice('A', t0, C4, 7, 90)
t0 += 64
# episode 1: canon in falling fifths, 7 bars with the resolution of the answer
def episode(t, chs, hi, mid, inner, bass, vel):
    a, b_ = hi, mid
    for i, c in enumerate(chs):
        k1, k2 = ('P', 'Q2') if i % 2 == 0 else ('Q', 'P2')
        x = cell(c, k1, a); y = cell(c, k2, b_)
        voice('S', t+i*8, x, 0, vel); voice('A', t+i*8, y, 0, vel-4)
        a = x[-1][0]-1 if k1 == 'Q' else x[-1][0]-1; b_ = y[-1][0]
        T = [q for q in tones(c, inner-6, inner+6) if q % 12 == CH[c][0 if i % 2 == 0 else 2]]; q = min(T, key=lambda z: abs(z-inner)); voice('T', t+i*8, [(q, 6), (q, 2)], 0, vel-10); inner = q
    w, r = walk(chs, bass); voice('B', t, w, 0, vel+6)
episode(t0, ['Gm', 'Cm', 'F7', 'Bb', 'Eb', 'Ab', 'D0', 'G7', 'Cm', 'F7', 'Bb', 'Bb7'], 82, 74, 62, 43, 100); t0 += 96
REG.append((t0, .86)); bell(t0, 63, 92)
# entry in E flat major, subject on top
voice('S', t0, S0, 0, 106, to_major); voice('B', t0, C1, -12, 100, to_major); voice('T', t0, C2, -12, 90, to_major); voice('A', t0, C4, 0, 88, to_major)
link(t0+64, 'S', 79, ('Eb', 'C7'), {'A': [(70, 8), (67, 8)], 'T': [(55, 8), (58, 8)], 'B': [(51, 4), (50, 4), (48, 4), (52, 4)]}, 102); t0 += 80
REG.append((t0, .9)); bell(t0, 65, 100)
# entry in F minor, subject in the pedal
voice('B', t0, S0, -19, 120); voice('S', t0, C1, 17, 98); voice('A', t0, C2, 5, 94); voice('T', t0, C4, -7, 94)
link(t0+64, 'B', 56, ('Fm', 'G7'), {'S': [(77, 4), (80, 4), (79, 4), (83, 4)], 'A': [(72, 8), (71, 8)], 'T': [(60, 8), (62, 8)]}, 106); t0 += 80
REG.append((t0, .9)); bell(t0, 60, 108)
# stretto
episode(t0, ['Cm', 'Fm', 'Bb', 'Eb', 'Ab', 'D0', 'G7', 'C7'], 88, 82, 60, 48, 108); t0 += 64
# heads pile up over the dominant
HD = [(72, 4), (75, 2), (74, 2), (72, 2), (71, 2), (72, 2), (67, 2)]
for i, (v, sh) in enumerate([('T', -12), ('A', 0), ('S', 7), ('S', 12)]):
    voice(v, t0+i*16, HD, sh, 112)
    if i == 1: voice('T', t0+16, [(p, 2) for p in [63, 60, 55, 53, 55, 53, 55, 53]], 0, 100)
    if i == 2: voice('T', t0+32, [(p, 2) for p in [58, 62, 58, 54, 55, 57, 58, 57]], 0, 100); voice('A', t0+32, [(p, 2) for p in [74, 70, 74, 72, 70, 72, 70, 66]], 0, 100)
    if i == 3: voice('T', t0+48, [(p, 2) for p in [60, 63, 60, 59, 60, 62, 63, 59]], 0, 100); voice('A', t0+48, [(p, 2) for p in [67, 72, 67, 65, 67, 65, 67, 65]], 0, 100)
    ped(t0+i*16, [(43, 3), (43, 3), (43, 2), (43, 3), (43, 3), (43, 2)], 112+i*3); bell(t0+i*16, 55 if i % 2 == 0 else 67, 100+i*6, 16)
t0 += 64

# ============================================================ 4. all together, 24 bars
sec('Assault', 1.0)
AC = ['Cm', 'Cm', 'Fm', 'Bb', 'Eb', 'Ab', 'D0', 'G7']
BP = {'Cm': 60, 'Fm': 65, 'Bb': 58, 'Bb7': 58, 'Eb': 63, 'Ab': 56, 'D0': 62, 'G7': 55, 'G': 55, 'Db': 61, 'F#o': 60}
A8 = [(p, d*2) for p, d in S0]
ped(t0, [(p-24, d) for p, d in A8], 122, True)
for b, c in enumerate(AC):
    t = t0+b*16
    fig('rh', t, c, ['bari', 'climb', 'rock', 'fall'][b % 4], 70, 108); fig('rh', t+8, c, ['fall', 'arch', 'bari', 'down'][b % 4], 70, 108)
    stabs('lh', t, c, 53, 106, n=4); bell(t, BP[c], 116, 16)
t0 += 128
x = t0
for p, d in A8:
    c = AC[(x-t0)//16]; T = [q for q in tones(c, p+2, p+11)]
    chord('rh', x, d, sorted(set([p, p+12]+(T[-2:] if d >= 4 else T[-1:]))), 118); x += d
x = t0
for p, _ in C1:                                   # the counter-subject as driving pedal eighths
    q = p-12-(12 if p-12 > 57 else 0); ped(x, [(q, 2), (q-12 if q-12 >= 36 else q, 2)], 114); x += 4
for b, c in enumerate(AC):
    t = t0+b*16; fig('lh', t, c, 'arch', 48, 102); fig('lh', t+8, c, ['fall', 'rock'][b % 2], 48, 102)
    bell(t, BP[c]+(12 if b % 2 else 0), 114, 16)
t0 += 128
X = ['Cm', 'Db', 'Fm', 'G', 'Ab', 'F#o', 'G', 'G7']; XB = [48, 41, 44, 43, 44, 42, 43, 43]
for b, c in enumerate(X):
    t = t0+b*16
    for h in range(2):
        up = (b+h) % 2 == 0
        fig('rh', t+h*8, c, 'up' if up else 'down', 72+b, 110); fig('lh', t+h*8, c, 'down' if up else 'up', 48, 106)
    if b >= 6: stabs('lh', t, c, 53, 100, n=3)
    r = XB[b]; ped(t, [(r, 3), (r, 3), (r, 2), (r, 3), (r, 3), (r, 2)], 118, r-12 >= 36); bell(t, BP[c], 118, 16)
    if b >= 4: bell(t+8, BP[c]+12, 108, 8)
t0 += 128
LOOP_B = t0

# ============================================================ 5. coda, 10 bars
sec('Coda', 1.0)
for b, (c, r) in enumerate([('Cm', 48), ('Fm', 48), ('D0', 48), ('Cm', 48)]):
    t = t0+b*16
    fig('rh', t, c, 'bari', 72, 112); fig('rh', t+8, c, 'climb', 72, 112); stabs('lh', t, c, 53, 108, n=4)
    ped(t, [(r, 3), (r, 3), (r, 2), (r-12, 3), (r-12, 3), (r-12, 2)], 120); bell(t, [60, 65, 62, 67][b], 118, 16)
t0 += 64
for i, (c, rh, lh, pd) in enumerate([('Ab', [68, 72, 75, 80, 84], [51, 56, 60, 63], 44), ('Db', [68, 73, 77, 80, 85], [53, 56, 61, 65], 41), ('F#o', [69, 72, 78, 81, 87], [51, 57, 60, 66], 42), ('Gb9', [68, 71, 77, 80, 83], [50, 55, 59, 65], 43)]):
    t = t0+i*8; chord('rh', t, 4, rh, 122, .85); chord('lh', t, 4, lh, 122, .85); ped(t, [(pd, 4)], 122); bell(t, BP.get(c, 67), 118, 8)
    s = scale_for(c); p = rh[-1]
    for k in range(8): add('rh', t+4+k*.5, .5, p, 108); add('lh', t+4+k*.5, .5, p-24, 104); p = step(p, -1, s)
t0 += 32
RIT = t0
chord('rh', t0, 16, [74, 79, 80, 83, 86], 122); chord('lh', t0, 16, [53, 55, 59, 62], 122); ped(t0, [(43, 8), (43, 4), (43, 4)], 122)
for i in range(4): bell(t0+i*4, [67, 62, 59, 55][i], 118, 16)
t0 += 16
chord('rh', t0, 48, [72, 76, 79, 84, 88], 127, 1); chord('lh', t0, 48, [48, 55, 60, 64], 127, 1); ped(t0, [(48, 48)], 127, True)
for i, p in enumerate([72, 67, 64, 60, 72, 67, 64, 60, 48]): bell(t0+i*4, p, 122-i, 48)
END = t0+48

# ------------------------------------------------------------ tidy: same pitch on one manual never overlaps
def tidy(notes):
    best = {}
    for n in notes:
        k = (n[0], round(n[1]*4), n[3])
        if k not in best or n[2] > best[k][2]: best[k] = n
    out = []; last = {}
    for n in sorted(best.values(), key=lambda n: n[1]):
        k = (n[0], n[3])
        if k in last:
            q = out[last[k]]
            if n[0] != 'bell' and q[1]+q[2] > n[1]-.12: out[last[k]] = (q[0], q[1], max(.12, n[1]-.12-q[1]), q[3], q[4])
        last[k] = len(out); out.append(n)
    return out
N = tidy(N)
# great bell: an octave below every stroke that opens a bar, all bells ring until the same bell is struck again
B_ = [n for n in N if n[0] == 'bell']; N = [n for n in N if n[0] != 'bell']
B_ = [(k, t, d, p, 124 if t % 16 == 0 else min(127, v+6)) for k, t, d, p, v in B_]
B_ += [('bell', t, d, p-12, 127) for k, t, d, p, v in B_ if t % 16 == 0 and d >= 16 and (t < END-48 or t == END-48)]
B_ += [('bell', END-48+x, 48, 36, 127) for x in (0, 16, 32)]
B_ = list({(n[1], n[3]): n for n in B_}.values())
for n in B_:
    nx = min([m[1] for m in B_ if m[3] == n[3] and m[1] > n[1]], default=END+32); N.append((n[0], n[1], min(96, nx-n[1]-.1), n[3], n[4]))
N.sort(key=lambda n: n[1])

# ------------------------------------------------------------ checks
def check():
    rng = {'rh': (48, 100), 'lh': (36, 96), 'ped': (36, 67), 'bell': (36, 84)}
    bad = [(n[0], n[1]/16+1, n[3]) for n in N if not rng[n[0]][0] <= n[3] <= rng[n[0]][1]]
    print('out of range', len(bad), bad[:8])
    at = lambda v, t: next((q for s, d, q in VO[v] if s <= t < s+d), None)
    P, D = [], []
    vs = 'SATB'; ts = sorted({s for v in vs for s, _, _ in VO[v]})
    for a in range(4):
        for b in range(a+1, 4):
            for t1, t2 in zip(ts, ts[1:]):
                w, x, y, z = at(vs[a], t1), at(vs[b], t1), at(vs[a], t2), at(vs[b], t2)
                if None in (w, x, y, z) or w == y or x == z: continue
                i, j = abs(w-x) % 12, abs(y-z) % 12
                if i == j and i in (0, 7) and (y-w)*(z-x) > 0: P.append((vs[a]+vs[b], t2//16+1, (t2 % 16)/4+1, i))
    for t in ts:                                 # semitone clashes on the beat
        if t % 4: continue
        c = {v: at(v, t) for v in vs}; k = [v for v in vs if c[v] is not None]
        for i in range(len(k)):
            for j in range(i+1, len(k)):
                if abs(c[k[i]]-c[k[j]]) % 12 in (1, 11): D.append((k[i]+k[j], t//16+1, t % 16//4+1, c[k[i]], c[k[j]]))
    print('parallels', len(P), P); print('on-beat semitones', len(D), D)
    for k in rng: print(k, sum(n[0] == k for n in N), end='  ')
    print('\nbars', END/16, 'marks', [(b+1, m) for b, m in MARK], 'loop', LOOP_A//16+1, LOOP_B//16+1, 'sec', round(END*60/BPM/4, 1))

TEMPO = [(0, BPM), (RIT, 120), (RIT+8, 96), (RIT+16, 76)]
def write(path):
    m = mido.MidiFile(type=1, ticks_per_beat=480); q = lambda x: round(x*120)
    def put(tr, ev):
        last = 0
        for t, _, msg in sorted(ev, key=lambda e: (e[0], e[1])): tr.append(msg.copy(time=t-last)); last = t
        m.tracks.append(tr)
    ev = [(0, 0, mido.MetaMessage('track_name', name='Toccata and Fugue in C minor')), (0, 0, mido.MetaMessage('time_signature', numerator=4, denominator=4)), (0, 0, mido.MetaMessage('key_signature', key='Cm'))]
    ev += [(q(t), 0, mido.MetaMessage('set_tempo', tempo=mido.bpm2tempo(b))) for t, b in TEMPO]
    ev += [(q(b*16), 1, mido.MetaMessage('marker', text=n)) for b, n in MARK]+[(q(LOOP_A), 2, mido.MetaMessage('marker', text='loopStart')), (q(LOOP_B), 0, mido.MetaMessage('marker', text='loopEnd'))]
    put(mido.MidiTrack(), ev)
    for i, (k, nm, prog, vol) in enumerate([('rh', 'Organ right hand', 19, 84), ('lh', 'Organ left hand', 19, 77), ('ped', 'Organ pedal', 19, 92), ('bell', 'Church bells', 14, 127)]):
        ev = [(0, 0, mido.MetaMessage('track_name', name=nm)), (0, 1, mido.Message('program_change', channel=i, program=prog)), (0, 1, mido.Message('control_change', channel=i, control=7, value=vol)), (0, 1, mido.Message('control_change', channel=i, control=91, value=120))]
        if k != 'bell': ev += [(q(t), 1, mido.Message('control_change', channel=i, control=11, value=round(60+67*r))) for t, r in REG]
        for tr, t, d, p, v in N:
            if tr == k: ev += [(q(t), 3, mido.Message('note_on', channel=i, note=p, velocity=min(127, v))), (max(q(t)+1, q(t+d)), 2, mido.Message('note_off', channel=i, note=p, velocity=0))]
        put(mido.MidiTrack(), ev)
    m.save(path); print('midi length', round(m.length, 1))

if __name__ == '__main__':
    check(); write(sys.argv[1])
    json.dump({'notes': N, 'reg': REG, 'tempo': TEMPO, 'loop': [LOOP_A, LOOP_B], 'end': END, 'marks': MARK}, open('score.json', 'w'))
