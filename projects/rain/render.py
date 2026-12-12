"""Render an original vertical rain short with stereo ambience."""
import argparse, random, subprocess, tempfile, wave
from math import sin, cos, pi
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageChops
from scipy.signal import butter, sosfilt

p=argparse.ArgumentParser()
p.add_argument('--seconds',type=int,default=45)
p.add_argument('--seed',type=int,default=43)
p.add_argument('--output',default='Afterglow.mp4')
p.add_argument('--palette',choices=['dusk','blue'],default='dusk')
a=p.parse_args()
if a.seconds<1: p.error('Use a positive duration')
r=random.Random(a.seed)
rng=np.random.default_rng(a.seed)
W,H,Y,F=720,1280,850,24
blue=a.palette=='blue'
pink='#67dcff' if blue else '#ff4288'
cyan='#59e7fc'
sky=Image.new('RGB',(W,H))
d=ImageDraw.Draw(sky)
colors=['#07142e','#203474','#4281be','#79daca'] if blue else ['#100f31','#502571','#d44787','#ff975d']
for y in range(Y):
    u=y/Y*3
    i=int(u)
    d.line((0,y,W,y),tuple(int(int(colors[i][j:j+2],16)*(1-u+i)+int(colors[i+1][j:j+2],16)*(u-i)) for j in [1,3,5]))
for j in range(340,672):
    width=int(max(0,166**2-(j-506)**2)**.5)
    if j<510 or j%23>2+(j-510)/14:
        d.line((395-width,j,395+width,j), (164,249,252) if blue else (255,int(236-(j-340)*.48),138))
for layer in range(3):
    x=-10
    while x<W:
        w=r.randint(28,78)
        y=Y-r.randint(65,212)-int(118*abs(x-380)/380)
        if layer==1 and x<260: y-=130
        if layer==2 and x>565: y-=155
        ink=['#463873' if blue else '#923e78','#302157','#101532'][layer]
        d.rectangle((x,y,x+w,Y),ink)
        if r.random()<.55:
            d.rectangle((x+9,y-13,x+w-9,y),ink)
            d.line((x+15,y-12,x+15,y-47),ink,2)
            d.ellipse((x+13,y-49,x+17,y-45),pink)
        if layer:
            light=r.choice([pink,cyan,'#ffbb82','#8285ed'])
            if r.random()<.55:
                d.line((x+1,Y,x+1,y,x+w,y),light,2)
            for yy in range(y+9,Y,12):
                for xx in range(x+6,x+w-5,9):
                    if r.random()<.34: d.rectangle((xx,yy,xx+4,yy+2),light)
        x+=w+r.randint(0,7)
d.rectangle((0,Y-22,W,Y),'#090f27')
for x in range(0,W,16):
    d.ellipse((x,Y-13,x+4,Y-10),r.choice([pink,cyan,'#ffcf93']))
sky=ImageChops.add(sky,sky.filter(ImageFilter.GaussianBlur(13)),1.22)
water=np.asarray(sky)[:Y][::-1].copy()
for i in range(35,430,35):
    water[i:i+35]=np.asarray(Image.fromarray(water[i:i+35]).filter(ImageFilter.GaussianBlur(2)))
water=(water*np.linspace(.89,.29,850)[:,None,None]).astype('uint8')
d=ImageDraw.Draw(sky)
ink='#060b1d'
def palm(x,y,base,size):
    for n in range(101):
        t=n/100
        X=x+(base-x)*t**1.45
        h=y+(H-y)*t
        b=size*(8+17*t)
        d.ellipse((X-b,h-b,X+b,h+b),ink)
    for side in [-1,1]:
        for k in range(6):
            length=size*r.uniform(235,345)*(1-.075*k)
            rise=size*(25+49*k)
            fall=size*r.uniform(110,255)
            for n in range(100):
                t=n/100
                X=x+side*length*t
                h=y-rise*t+fall*t*t
                b=size*(1+5*(1-t))
                d.ellipse((X-b,h-b,X+b,h+b),ink)
                if n%2==0:
                    l=size*r.uniform(41,108)*(1-t)**.52
                    d.polygon([(X,h),(X+side*8,h-4),(X+side*l*(t-.28),h+l)],ink)
palm(624,386,770,.72)
palm(105,202,-56,1.17)
d.rectangle((0,1110,W,1128),ink)
d.line((0,1110,W,1110),pink,2)
for x in range(32,W,155): d.rectangle((x,1128,x+12,H),ink)
mask=Image.fromarray((np.asarray(sky)[Y:,:,2]==0).astype('uint8')*255)
drops=[(r.random()*W,r.random()*(H+40),r.uniform(.38,1.3)) for _ in range(500)]
rows=np.arange(H-Y)
phase=rng.uniform(0,2*pi,H-Y)
cols=np.arange(W)
def frame(t):
    im=sky.copy()
    z=rows/430
    dx=((4+17*z)*np.sin(phase+t*3)+8*np.sin(rows*.15-t*2)).astype(int)
    dy=np.clip((rows*.68+(5+39*z)*np.sin(phase+t*1.7)).astype(int),0,849)
    lake=water[dy[:,None],(cols[None,:]+dx[:,None])%W]
    im.paste(Image.fromarray(lake),(0,Y),mask)
    pen=ImageDraw.Draw(im,'RGBA')
    for x,y,s in drops:
        xx=(x-155*t*s+8*sin(t*1.4))%W
        yy=(y+1020*t*s)%(H+40)-20
        pen.line((xx,yy,xx-3*s,yy+21*s),(201,225,255,int(54*s)),1)
    for x,y,s in drops[:120]:
        u=(s+t*1.85)%1
        xx=(x+int(s+t*1.85)*197)%W
        yy=Y+10+y%408
        b=u*16
        pen.ellipse((xx-b,yy-b*.18,xx+b,yy+b*.18),(172,220,255,int(77*(1-u))))
    return im

def sound(path):
    rate=48000
    filters=[butter(2,band,fs=rate,btype='bandpass',output='sos') for band in [(70,650),(900,6800)]]
    states=[np.zeros((len(f),2,2)) for f in filters]
    with wave.open(str(path),'wb') as out:
        out.setparams((2,2,rate,0,'NONE',''))
        for sec in range(a.seconds):
            t=np.arange(rate)/rate+sec
            noise=rng.normal(size=(rate,2))
            noise+=rng.normal(size=(rate,1))*.85
            mix=np.zeros_like(noise)
            for j,f in enumerate(filters):
                v,states[j]=sosfilt(f,noise,axis=0,zi=states[j])
                mix+=v*[.26,.045][j]
            for _ in range(145):
                start=int(rng.integers(rate-1500))
                u=np.arange(1500)/rate
                v=np.exp(-u*r.uniform(120,340))*np.sin(2*pi*r.uniform(440,3300)*u*(1+4*u))
                mix[start:start+1500,r.randrange(2)]+=v*r.uniform(.015,.114)
            env=(.86+.09*np.sin(t*.75)+.05*np.sin(t*1.19))*np.minimum(1,np.minimum(t,a.seconds-t)*3)
            out.writeframes((np.clip(mix*env[:,None],-.96,.96)*32767).astype('<i2').tobytes())

with tempfile.TemporaryDirectory() as folder:
    wav=Path(folder)/'rain.wav'
    sound(wav)
    cmd=['ffmpeg','-loglevel','error','-n','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(F),'-i','-','-i',str(wav),'-c:v','libx264','-preset','veryfast','-crf','19','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart',a.output]
    with subprocess.Popen(cmd,stdin=subprocess.PIPE) as proc:
        for n in range(a.seconds*F):
            proc.stdin.write(frame(n/F).tobytes())
        proc.stdin.close()
        if proc.wait(): raise SystemExit('Encoding failed')
