"""Builds every ChimpPOS brand asset from the one chimp mark. Run: python3 make.py <repo>"""
import os, re, subprocess, sys
from PIL import Image

REPO = sys.argv[1]
HERE = os.path.dirname(os.path.abspath(__file__))
TMP = '/tmp/brandbuild'
os.makedirs(TMP, exist_ok=True)

BLUE_TOP, BLUE_BOTTOM, BLUE = '#2b80ec', '#1a62c6', '#1d6fdc'
mark_src = open(os.path.join(HERE, 'mark.svg')).read()
INNER = re.search(r'<g id="chimp">(.*)</g>\s*</svg>', mark_src, re.S).group(1)


def mark(cx, cy, size, inner=INNER):
    """The chimp centred on (cx, cy), `size` = width of its 512 box."""
    s = size / 512
    return f'<g transform="translate({cx - 256 * s:.2f} {cy - 256 * s:.2f}) scale({s:.5f})">{inner}</g>'


def svg(w, h, body, defs=''):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">'
            f'<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{BLUE_TOP}"/>'
            f'<stop offset="1" stop-color="{BLUE_BOTTOM}"/></linearGradient>{defs}</defs>{body}</svg>')


def write(path, text):
    path = os.path.join(REPO, path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'w').write(text)
    return path


def png(svg_text, out, w, h=None, flatten=None, palette=False):
    src = os.path.join(TMP, 'x.svg')
    open(src, 'w').write(svg_text)
    out = os.path.join(REPO, out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    args = ['rsvg-convert', '-w', str(w)] + (['-h', str(h)] if h else []) + [src, '-o', out]
    subprocess.run(args, check=True)
    im = Image.open(out)
    if flatten:
        bg = Image.new('RGB', im.size, flatten)
        bg.paste(im, mask=im.convert('RGBA').split()[3])
        im = bg
    im.save(out, optimize=True)


# masters
mark_only = svg(512, 512, mark(256, 256, 512))
rounded = svg(1024, 1024, f'<rect width="1024" height="1024" rx="224" fill="url(#bg)"/>' + mark(512, 516, 720))
square = svg(1024, 1024, '<rect width="1024" height="1024" fill="url(#bg)"/>' + mark(512, 516, 720))
write('brand/chimppos-mark.svg', mark_only)
write('brand/chimppos-icon.svg', rounded)
write('brand/chimppos-icon-square.svg', square)

# desktop (tauri icon reads this) and the web app (desktop/public is the web app's public folder too)
png(rounded, 'desktop/app-icon.png', 1024)
write('desktop/public/favicon.svg', svg(64, 64, '<rect width="64" height="64" rx="14" fill="url(#bg)"/>' + mark(32, 32, 54)))
write('desktop/public/chimppos-mark.svg', mark_only)
png(square, 'desktop/public/apple-touch-icon.png', 180, flatten=BLUE)
png(rounded, 'desktop/public/icon-192.png', 192)
png(rounded, 'desktop/public/icon-512.png', 512)
png(square, 'desktop/public/icon-maskable-512.png', 512, flatten=BLUE)

# phone (Expo): file names the app.json already points at
png(square, 'mobile/assets/icon.png', 1024, flatten=BLUE)
png(svg(1024, 1024, mark(512, 512, 500)), 'mobile/assets/android-icon-foreground.png', 1024)
png(svg(1024, 1024, '<rect width="1024" height="1024" fill="url(#bg)"/>'), 'mobile/assets/android-icon-background.png', 1024)
# monochrome (Android 13 themed icons): one colour, alpha only; the face details are cut out
# monochrome (Android 13 themed icons): one colour, alpha only: the fur shows, the face and eye glints are cut out
HEAD, FACE, GLINT = re.findall(r' d="([^"]+)"', INNER)
GROUP = re.search(r'<g transform="[^"]+">', INNER).group(0)
mono_inner = (
    f'<mask id="cut" maskUnits="userSpaceOnUse" x="-2000" y="-2000" width="6000" height="6000">{GROUP}'
    f'<path fill="#fff" fill-rule="evenodd" d="{HEAD}"/><path fill="#000" fill-rule="evenodd" d="{FACE}"/>'
    f'<path fill="#000" fill-rule="evenodd" d="{GLINT}"/></g></mask>'
    '<rect x="0" y="0" width="512" height="512" fill="#000" mask="url(#cut)"/>'
)
png(svg(1024, 1024, mark(512, 512, 500, mono_inner)), 'mobile/assets/android-icon-monochrome.png', 1024)
# Android 12+ shows the splash image inside a circle: keep the chimp within its middle 60%
png(svg(1024, 1024, mark(512, 512, 500)), 'mobile/assets/splash-icon.png', 1024)
png(square, 'mobile/assets/favicon.png', 48, flatten=BLUE)

# Play Store
png(square, 'brand/play-store/icon-512.png', 512, flatten=BLUE)
feature = svg(1024, 500,
    '<rect width="1024" height="500" fill="url(#bg)"/>'
    '<circle cx="250" cy="250" r="190" fill="#ffffff" opacity="0.10"/>'
    + mark(250, 250, 340) +
    '<text x="470" y="240" font-family="DM Sans" font-weight="700" font-size="96" fill="#fff">ChimpPOS</text>'
    '<text x="474" y="306" font-family="DM Sans" font-weight="500" font-size="34" fill="#dbe8fb">Sell, count stock and see the day</text>'
    '<text x="474" y="350" font-family="DM Sans" font-weight="500" font-size="34" fill="#dbe8fb">from your phone.</text>')
png(feature, 'brand/play-store/feature-graphic-1024x500.png', 1024, 500, flatten=BLUE)
print('done')


def store_screenshots(shots_dir):
    """Phone screenshots for the Play Store: 1080×1920, a caption over the app on ChimpPOS blue.
    `shots_dir` holds the phone browser suite's screenshots (mobile/e2e/screens)."""
    from PIL import ImageDraw, ImageFilter, ImageFont
    font = ImageFont.truetype('/usr/share/fonts/truetype/google-fonts/ofl/dmsans/DMSans[opsz,wght].ttf', 66)
    try:
        font.set_variation_by_axes([14, 700])
    except Exception:
        pass
    picks = [
        ('M24-line-edit', 'Sell in seconds'),
        ('M05-pay-card', 'Cash, card, mobile money'),
        ('M16-overview', 'See how the day is going'),
        ('M10-stock-home', 'Stock in your pocket'),
        ('M12-counting', 'Count the shelves fast'),
        ('M25-on-account', 'Sales on account, done right'),
    ]
    out_dir = os.path.join(REPO, 'brand/play-store/screenshots')
    os.makedirs(out_dir, exist_ok=True)
    top, bottom = Image.new('RGB', (1, 2)), None
    for n, (name, caption) in enumerate(picks, 1):
        bg = Image.new('RGB', (1080, 1920))
        d = ImageDraw.Draw(bg)
        for y in range(1920):  # the brand gradient
            t = y / 1919
            d.line([(0, y), (1080, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip((0x2b, 0x80, 0xec), (0x1a, 0x62, 0xc6))))
        w = d.textlength(caption, font=font)
        d.text(((1080 - w) / 2, 120), caption, font=font, fill='white')
        shot = Image.open(os.path.join(shots_dir, name + '.png')).convert('RGB')
        h = 1560
        shot = shot.resize((round(shot.width * h / shot.height), h), Image.LANCZOS)
        x, y = (1080 - shot.width) // 2, 290
        shadow = Image.new('L', bg.size, 0)
        ImageDraw.Draw(shadow).rounded_rectangle([x + 6, y + 18, x + shot.width + 6, y + h + 18], 48, fill=110)
        bg.paste(Image.new('RGB', bg.size, (10, 40, 90)), mask=shadow.filter(ImageFilter.GaussianBlur(24)))
        mask = Image.new('L', shot.size, 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, shot.width - 1, h - 1], 44, fill=255)
        bg.paste(shot, (x, y), mask)
        bg.save(os.path.join(out_dir, f'{n:02d}-{name[4:]}.png'), optimize=True)


if len(sys.argv) > 2:
    store_screenshots(sys.argv[2])
