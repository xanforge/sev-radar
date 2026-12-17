#!/usr/bin/env python3
"""Generate SEV Radar PWA icons, iOS splash screens and manifest screenshots.
Brand: dark #0b0e14, radar rings, red centre dot, BX mark. No photos."""
import math, os, random
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(__file__), "..", "site")
BG = (11, 14, 20); RED = (255, 51, 85); FG = (232, 236, 244); MUTED = (154, 167, 189)
GREEN = (53, 217, 154); GOLD = (232, 182, 76)

def font(size, bold=True):
    paths = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
             "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"]
    for p in paths:
        if os.path.exists(p): return ImageFont.truetype(p, size)
    return ImageFont.load_default()

def radar(d, cx, cy, r, width=None):
    w = width or max(3, int(r * 0.09))
    d.ellipse([cx-r, cy-r, cx+r, cy+r], outline=RED, width=w)
    r2 = int(r * 0.58)
    d.ellipse([cx-r2, cy-r2, cx+r2, cy+r2], outline=(FG[0], FG[1], FG[2]), width=max(2, int(w*0.7)))
    # sweep
    for a in range(-50, 1, 4):
        rad = math.radians(a)
        alpha = int(90 * (1 - abs(a)/55))
        d.line([cx, cy, cx + r*math.cos(rad), cy + r*math.sin(rad)], fill=(255, 51, 85), width=max(2, w//2))
    cr = max(4, int(r * 0.13))
    d.ellipse([cx-cr, cy-cr, cx+cr, cy+cr], fill=RED)

def icon(size, maskable=False):
    img = Image.new("RGB", (size, size), BG)
    d = ImageDraw.Draw(img)
    # subtle glow rings background
    pad = int(size * (0.20 if maskable else 0.13))
    radar(d, size//2, int(size*0.46), size//2 - pad)
    f = font(max(14, int(size*0.13)))
    d.text((size//2, int(size*0.86)), "BX", font=f, fill=FG, anchor="mm")
    return img

for s in (192, 512):
    icon(s).save(f"{ROOT}/icons/icon-{s}.png")
    icon(s, maskable=True).save(f"{ROOT}/icons/maskable-{s}.png")
for s in (120, 152, 167, 180):
    icon(s).save(f"{ROOT}/icons/apple-touch-icon-{s}.png")
icon(180).save(f"{ROOT}/icons/apple-touch-icon.png")

def splash(w, h):
    img = Image.new("RGB", (w, h), BG); d = ImageDraw.Draw(img)
    r = int(min(w, h) * 0.30)
    radar(d, w//2, int(h*0.42), r)
    d.text((w//2, int(h*0.42)+r+int(h*0.05)), "SEV RADAR", font=font(int(min(w,h)*0.075)), fill=FG, anchor="mm")
    d.text((w//2, int(h*0.42)+r+int(h*0.10)), "No storyline. No trade.", font=font(int(min(w,h)*0.042), bold=False), fill=MUTED, anchor="mm")
    return img

for w, h in ((750,1334),(1170,2532),(1290,2796),(1536,2048),(2048,2732)):
    splash(w,h).save(f"{ROOT}/icons/splash-{w}x{h}.png")

def screenshot(w, h, narrow=False):
    img = Image.new("RGB", (w,h), BG); d = ImageDraw.Draw(img)
    # header
    d.rectangle([0,0,w,int(h*0.09)], fill=(16,20,30))
    radar(d, int(w*0.07), int(h*0.045), int(h*0.028))
    d.text((int(w*0.13), int(h*0.045)), "SEV RADAR", font=font(int(h*0.034)), fill=FG, anchor="lm")
    d.text((w-int(w*0.04), int(h*0.045)), "Free chart", font=font(int(h*0.028), bold=False), fill=MUTED, anchor="rm")
    d.text((int(w*0.06), int(h*0.16)), "No storyline.", font=font(int(h*0.062)), fill=FG, anchor="lm")
    d.text((int(w*0.06), int(h*0.235)), "No trade.", font=font(int(h*0.062)), fill=RED, anchor="lm")
    d.text((int(w*0.06), int(h*0.30)), "Storyline · Engulfing · DOL", font=font(int(h*0.030), bold=False), fill=MUTED, anchor="lm")
    # chart panel with synthetic candles (illustrative UI, no levels/prices claimed)
    x0,y0,x1,y1 = int(w*0.06), int(h*0.38), int(w*0.94), int(h*0.88)
    d.rounded_rectangle([x0,y0,x1,y1], radius=int(h*0.02), fill=(17,21,29), outline=(38,48,68), width=3)
    random.seed(7); n = 26 if not narrow else 18
    cw = (x1-x0)/n; price = 0.55
    pts=[]
    for i in range(n):
        o = price; price = min(0.85, max(0.15, price + random.uniform(-0.09,0.10)))
        c = price; hi = max(o,c)+random.uniform(0.01,0.05); lo = min(o,c)-random.uniform(0.01,0.05)
        cx = x0 + cw*(i+0.5)
        Y = lambda v: y1 - (y1-y0)*v
        col = GREEN if c>=o else RED
        d.line([cx,Y(hi),cx,Y(lo)], fill=col, width=max(2,int(w*0.003)))
        d.rectangle([cx-cw*0.3, Y(max(o,c)), cx+cw*0.3, Y(min(o,c))], fill=col)
        pts.append((cx,Y(c)))
    d.line(pts, fill=GOLD, width=max(2,int(h*0.004)))
    d.text((int(w*0.06), int(h*0.94)), "Education only — not financial advice", font=font(int(h*0.026), bold=False), fill=MUTED, anchor="lm")
    return img

screenshot(1280,720).save(f"{ROOT}/screenshots/desktop.png")
screenshot(750,1334,narrow=True).save(f"{ROOT}/screenshots/mobile.png")
print("assets written")
