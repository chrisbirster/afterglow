"""Last Train to Lantern Vale, a pixel-art landscape in three planes."""
import argparse
import random
import subprocess
import tempfile
from math import sin, cos
from pathlib import Path
from PIL import Image, ImageDraw
from music import compose

W, H = 480, 270
ink = '#201c36'
gold = '#ffcc76'
r = random.Random(42)
stars = [(r.randrange(W), r.randrange(145)) for _ in range(125)]


def mix(a,b,f):
    return tuple(round(x+(y-x)*f) for x,y in zip(a,b))


def frame(t):
    im = Image.new('RGB',(W,H))
    d = ImageDraw.Draw(im)
    night = min(1,t/68)
    top = mix((103,99,162),(17,24,62),night)
    low = mix((255,184,117),(114,97,158),night)
    for y in range(210):
        d.line((0,y,W,y),mix(top,low,y/210))
    for i,(x,y) in enumerate(stars):
        if i < night*125:
            d.point((x,y),mix((125,117,168),(255,249,211),.5+.5*sin(t*2+i)))
    y = int(94+2*t)
    d.ellipse((289,y-27,343,y+27),'#fff3b2')
    if t>34:
        y = int(222-3.9*(t-34))
        d.ellipse((110,y-17,144,y+17),'#ffebba')
        d.ellipse((118,y-21,149,y+10),mix(top,low,y/210))
    for i in range(12):
        x = (i*131-int(t*3))%650-110
        y = 40+(i*41)%93
        for j in range(5):
            w = (i*27+j*7)%53+15
            d.rectangle((x+j*6,y+j*2,x+j*6+w,y+j*2+1),
                        mix((255,184,152),(82,75,130),night))
    # The flock crosses the valley, then disappears behind the frame.
    for i in range(7):
        x = int(520-t*22+i*14)
        y = int(83+abs(i-3)*5+sin(t+i)*3)
        h = round(3*sin(t*6+i))
        d.line((x-4,y-h,x,y,x+4,y-h),ink)
    for layer,color in enumerate(['#866088','#584c78','#373a61']):
        for x in range(W):
            u = x+int(t*(4+layer*7))
            y = int(142+layer*23+19*sin(u*.019)+7*sin(u*.072)+2*sin(u*.22))
            d.line((x,y,x,216),color)
        if layer==0:
            for base in (75,1060,1800):
                x = base-int(18*t)
                for dx,h,w in [(0,114,16),(12,86,14),(31,118,24),(55,98,13),(68,125,12)]:
                    a = x+dx
                    d.rectangle((a,h,a+w,203),'#514267')
                    d.rectangle((a,h,a+4,203),'#a76b83')
                    d.polygon([(a-3,h),(a+w//2,h-w*2),(a+w+3,h)],'#373354')
                    for k in range(h+5,168,11):
                        d.rectangle((a+6,k,a+8,k+4),gold)
                d.line((x+19,42,x+19,61),ink)
                d.polygon([(x+19,42),(x+38,45+sin(t*3)*2),(x+19,49)],'#fa815b')
    d.rectangle((0,206,W,238),'#494b79')
    for i in range(130):
        x = (i*53-int(23*t))%500-20
        y = 206+(i*17)%31
        d.line((x,y,x+6+4*sin(i+t*3),y),gold if abs(x-310)<28 and t<50 else '#82759c')
    for i in range(4):
        x = int(580+100*i-t*39)
        y = 174+i%2*10
        d.line((x,y,x,218),ink,4)
        for j in range(4):
            a = t*.78+j*1.571
            d.line((x,y,x+24*cos(a),y+24*sin(a)),'#312943',3)
        d.ellipse((x-2,y-2,x+2,y+2),gold)
    for i in range(6):
        x = int(2700+49*i-t*49)
        y = int(69+16*sin(t*.4+i)+i*10)
        d.ellipse((x-6,y-9,x+6,y+7),'#fc8058')
        d.ellipse((x-3,y-7,x+3,y+5),'#ffe6a0')
        d.line((x,y+8,x,y+12),gold)
    for start in (61,70,76):
        dt = t-start
        if 0<dt<1.7:
            x = 390-int(dt*151)
            y = 22+int(dt*52)
            for i in range(36):
                d.point((x+i,y-int(i*.345)),mix((255,255,212),mix(top,low,y/210),i/36))
    for i in range(35):
        x = (i*93-int(t*94))%3100-35
        if i%8 < 4:
            continue
        y = 145+i*29%78
        for k in range(4):
            b = 8+k*4
            h = y+k*15
            d.polygon([(x-b,h+30),(x,h),(x+b,h+30)],ink)
        d.line((x,y+45,x,250),ink,5)
    # Interior stays still as the countryside slips past.
    d.rounded_rectangle((0,0,479,269),36,outline=ink,width=17)
    d.rounded_rectangle((15,15,464,254),22,outline='#734056',width=3)
    d.rectangle((0,231,W,H),'#46273f')
    d.rectangle((0,231,W,234),'#ca745a')
    d.rectangle((0,248,W,H),ink)
    for x in [0,435]:
        d.polygon([(x,0),(x+45,0),(x+31,89),(x+28,144),(x+42,230),(x,230)],'#693550')
        for j in range(3):
            d.line((x+j*14,0,x+10+j*7,141,x+j*14,230),'#46233f',5)
        d.rectangle((x,138,x+32,144),'#de905e')
    # A sleeping cat, breathing, with a slow tail flick.
    b = round(1.5*sin(2*t))
    d.ellipse((66,190+b,156,236),'#ca6847',ink,2)
    for x in (94,106,118):
        d.polygon([(x,192+b),(x+6,192+b),(x+5,206+b)],'#974047')
    d.polygon([(121,202),(122,178),(137,190),(153,189),(166,177),(166,205)],ink)
    d.ellipse((121,188,166,233),ink)
    d.ellipse((126,204,162,230),'#ffca87')
    for x in (135,153):
        d.arc((x-4,205,x+4,212),0,180,ink,2)
    d.polygon([(141,215),(147,215),(144,218)],ink)
    d.line([(77,214),(87,225),(111,228),(127,226+int(4*sin(t)))],'#f99958',9)
    d.ellipse((119,225,136,233),'#ffda9b')
    # Tea and two wisps of steam.
    d.ellipse((375,201,394,222),outline='#edac73',width=4)
    d.rounded_rectangle((349,196,381,232),5,'#24717a',ink,2)
    d.line((352,201,378,201),gold,2)
    d.polygon([(365,208),(369,215),(365,222),(361,215)],gold)
    for j in range(2):
        d.line([(358+12*j+int(3*sin(k*.27+t*2+j)),193-k) for k in range(22)],'#d4a799')
    return im


def render(seconds, output):
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp)/'score.wav'
        compose(wav,seconds)
        cmd = ['ffmpeg','-loglevel','error','-n','-f','rawvideo','-pix_fmt','rgb24',
               '-s','480x270','-r','24','-i','-','-i',str(wav),'-vf','scale=1920:1080:flags=neighbor',
               '-c:v','libx264','-preset','veryfast','-crf','18','-pix_fmt','yuv420p',
               '-c:a','aac','-b:a','192k','-movflags','+faststart',output]
        with subprocess.Popen(cmd,stdin=subprocess.PIPE) as proc:
            for i in range(seconds*24):
                proc.stdin.write(frame(i/24).tobytes())
            proc.stdin.close()
            if proc.wait():
                raise SystemExit('Encoding failed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--seconds',type=int,default=80)
    parser.add_argument('--output',default='LastTrain.mp4')
    args = parser.parse_args()
    if not 1 <= args.seconds <= 80:
        parser.error('Choose 1 to 80 seconds for this arrangement')
    render(args.seconds,args.output)
