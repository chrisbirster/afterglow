"""Original 72 BPM instrumental. One 24-bar arrangement lasts 80 seconds."""
import wave
import numpy as np
from scipy.signal import lfilter

RATE = 44100
BEAT = 60 / 72
CHORDS = [(38, [53,57,60,64]), (43,[53,57,59,64]),
          (36,[52,55,59,62]), (41,[52,55,57,60]),
          (35,[50,53,57,62]), (40,[50,56,60,65]),
          (33,[48,52,55,59]), (45,[49,55,59,64])]
MELODY = [(76,72,69), (71,74,76), (79,76,74), (72,69,67),
          (65,69,74), (76,77,80), (81,76,72), (71,67,64)]


def compose(path, seconds):
    rng = np.random.default_rng(82)
    n = RATE * seconds
    track = np.zeros((n, 2), dtype='f')
    tau = 2*np.pi

    def add(at, signal, pan=0):
        start = round(at*BEAT*RATE)
        count = min(len(signal), n-start)
        if count > 0:
            track[start:start+count] += signal[:count,None]*np.array([1-pan,1+pan])

    def key(at, pitch, duration, gain, pan=0, bass=False):
        t = np.arange(round(duration*RATE))/RATE
        phase = tau*440*2**((pitch-69)/12)*t + .033*np.sin(tau*4*t)
        tone = np.sin(phase+.49*np.exp(-6*t)*np.sin(phase*2))
        tone += .19*np.sin(phase*2.002)+.08*np.sin(phase*3)*np.exp(-4*t)
        env = (1-np.exp(-95*t))*np.exp(-t*(1.65 if bass else 1.25))
        signal = gain*env*np.minimum(1,(duration-t)*9)*tone
        add(at, signal, pan)
        if not bass:
            add(at+.75, signal*.14, -pan)
            add(at+1.5, signal*.05, pan)

    t = np.arange(RATE//3)/RATE
    kick = .32*np.sin(tau*(48*t+2.1*(1-np.exp(-40*t))))*np.exp(-15*t)
    for bar in range((seconds+3)//3):
        b = bar*4
        if b*BEAT >= seconds:
            break
        i = bar%8
        root, notes = CHORDS[i]
        for j,pitch in enumerate(notes):
            key(b+j*.024,pitch,3.5,.071,(j-1.5)*.22)
            if bar%4 in (1,2):
                key(b+2.57+j*.014,pitch,1.1,.033)
        key(b,root,2,.19,bass=True)
        key(b+2.55,root+7 if i%2 else root+12,1,.115,bass=True)
        if bar%24 in range(2,22):
            for offset in ([0,1.58,2.55] if i%2 else [0,2.07]):
                add(b+offset,kick)
            for offset in [1.035,3.04]:
                noise = lfilter([.32],[1,-.68],rng.normal(size=len(t)))
                add(b+offset,(.105*noise+.082*np.sin(tau*185*t))*np.exp(-21*t))
            for j in range(8):
                hiss = np.diff(rng.normal(size=len(t)+1))
                add(b+j/2+.067*(j%2),hiss*np.exp(-65*t)*rng.uniform(.009,.024),.28)
        if bar%24 in range(4,20):
            for j, note in enumerate(MELODY[i]):
                if bar%3==0 and j==1:
                    continue
                key(b+[.56,1.98,2.61][j], note-(12 if bar%24>=12 else 0),
                    1.6,.066,-.23)
    fade = min(n//2, RATE*3)
    track[:fade] *= np.linspace(0,1,fade)[:,None]
    track[-fade:] *= np.linspace(1,0,fade)[:,None]
    with wave.open(str(path),'wb') as f:
        f.setparams((2,2,RATE,0,'NONE',''))
        f.writeframes((np.tanh(track*1.35)*29500).astype('<i2').tobytes())
