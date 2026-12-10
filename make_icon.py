# -*- coding: utf-8 -*-
"""Generate app.ico — a wabi-sabi enso (ink circle) on washi, drawn supersampled."""
import math
from PIL import Image, ImageDraw

S = 1024
WASHI = (243, 239, 230, 255)
SUMI  = (35, 33, 28, 255)
CLAY  = (156, 107, 79, 255)

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# rounded-square washi tile
pad = 24
rad = 180
d.rounded_rectangle([pad, pad, S - pad, S - pad], radius=rad, fill=WASHI)

# subtle paper speckle
import random
random.seed(7)
for _ in range(1400):
    x = random.randint(pad, S - pad); y = random.randint(pad, S - pad)
    a = random.randint(4, 12)
    d.ellipse([x, y, x + 2, y + 2], fill=(120, 110, 90, a))

# enso: an incomplete ink ring with brush-weight variation
cx = cy = S / 2
m = 250
bbox = [m, m, S - m, S - m]
r = (S - 2 * m) / 2

# layered arcs -> hand-painted taper (thin start, heavy sweep, light finish)
d.arc(bbox, start=18, end=300, fill=SUMI, width=int(S * 0.055))
d.arc(bbox, start=70, end=250, fill=SUMI, width=int(S * 0.075))   # heavy middle
d.arc(bbox, start=255, end=300, fill=SUMI, width=int(S * 0.040))  # light finish

# brush endpoints (round caps)
def cap(angle, rr):
    t = math.radians(angle)
    x = cx + r * math.cos(t); y = cy + r * math.sin(t)
    d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=SUMI)
cap(18, S * 0.022)     # start (thin)
cap(300, S * 0.030)    # finish

# clay seal dot (hanko) lower-left, like a stamp
sd = S * 0.052
sx, sy = S * 0.30, S * 0.70
d.ellipse([sx - sd, sy - sd, sx + sd, sy + sd], fill=CLAY)

# downsample to crisp sizes and save .ico
base = img.resize((256, 256), Image.LANCZOS)
sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
base.save("app.ico", sizes=sizes)
base.resize((512, 512), Image.LANCZOS).save("app_preview.png")
print("wrote app.ico (+ app_preview.png)")
