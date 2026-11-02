#!/usr/bin/env bash
# Renders the app icon, Android adaptive layers, favicon and splash from assets/source/*.svg
# with headless Google Chrome, then fixes up the PNGs with Python Pillow (alpha, exact sizes).
# Usage: bash scripts/render-icons.sh   (from the project root)
set -euo pipefail

cd "$(dirname "$0")/.."
CHROME="${CHROME:-google-chrome}"
SRC=assets/source
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# render <svg> <out.png> <size>: draws the SVG scaled to size x size on a transparent page.
render() {
  local svg="$1" out="$2" size="$3"
  cat > "$TMP/page.html" <<EOF
<!doctype html><html><head><style>
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
img{display:block;width:${size}px;height:${size}px}
</style></head><body><img src="file://$PWD/$svg"></body></html>
EOF
  "$CHROME" --headless --disable-gpu --no-sandbox --hide-scrollbars --allow-file-access-from-files \
    --default-background-color=00000000 --force-device-scale-factor=1 \
    --window-size="$size,$size" --screenshot="$out" "file://$TMP/page.html" >/dev/null 2>&1
}

render "$SRC/icon.svg"                    assets/icon.png 1024
render "$SRC/icon.svg"                    assets/favicon.png 48
render "$SRC/android-icon-foreground.svg" assets/android-icon-foreground.png 1024
render "$SRC/android-icon-background.svg" assets/android-icon-background.png 1024
render "$SRC/android-icon-monochrome.svg" assets/android-icon-monochrome.png 1024
render "$SRC/splash-icon.svg"             assets/splash-icon.png 1024

# Contact sheet: the icon at 1024, 180 and 48 px, plus the adaptive icon masked as a circle.
for s in 180 48; do render "$SRC/icon.svg" "$TMP/icon-$s.png" "$s"; done

python3 - "$TMP" <<'EOF'
import sys
from PIL import Image, ImageDraw

tmp = sys.argv[1]
# iOS rejects icons with an alpha channel.
Image.open('assets/icon.png').convert('RGB').save('assets/icon.png', optimize=True)
Image.open('assets/android-icon-background.png').convert('RGB').save('assets/android-icon-background.png', optimize=True)
for name in ['favicon', 'android-icon-foreground', 'android-icon-monochrome', 'splash-icon']:
    path = f'assets/{name}.png'
    Image.open(path).convert('RGBA').save(path, optimize=True)

paper = (245, 246, 249)
big = Image.open('assets/icon.png')
i180 = Image.open(f'{tmp}/icon-180.png').convert('RGB')
i48 = Image.open(f'{tmp}/icon-48.png').convert('RGB')

def rounded(img, r):
    mask = Image.new('L', img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.size[0] - 1, img.size[1] - 1], r, fill=255)
    return img, mask

# Adaptive icon as a launcher shows it: background + foreground, central 72/108 viewport, circle mask.
bg = Image.open('assets/android-icon-background.png').convert('RGBA')
fg = Image.open('assets/android-icon-foreground.png').convert('RGBA')
adaptive = Image.alpha_composite(bg, fg)
inset = round(1024 * 18 / 108)
adaptive = adaptive.crop((inset, inset, 1024 - inset, 1024 - inset)).resize((180, 180), Image.LANCZOS)
mono_fg = Image.open('assets/android-icon-monochrome.png').convert('RGBA')
mono = Image.new('RGBA', (1024, 1024), (225, 226, 240, 255))
tint = Image.new('RGBA', (1024, 1024), (37, 99, 235, 255))
mono.paste(tint, (0, 0), mono_fg.split()[3])
mono = mono.crop((inset, inset, 1024 - inset, 1024 - inset)).resize((180, 180), Image.LANCZOS)
splash = Image.new('RGBA', (1024, 1024), (37, 99, 235, 255))
splash = Image.alpha_composite(splash, Image.open('assets/splash-icon.png').convert('RGBA')).resize((180, 180), Image.LANCZOS)

pad = 40
sheet = Image.new("RGB", (pad * 5 + 1024 + 2 * 180, 1024 + pad * 2), paper)
x = pad
sheet.paste(big, (x, pad), rounded(big, 228)[1])
x += 1024 + pad * 2
y = pad
sheet.paste(i180, (x, y), rounded(i180, 40)[1])
sheet.paste(i48, (x + 180 + pad, y + 66), rounded(i48, 11)[1])
# Android: adaptive icon and themed (monochrome) icon under a circle mask, then the splash.
y += 180 + pad
circle = Image.new('L', (180, 180), 0)
ImageDraw.Draw(circle).ellipse([0, 0, 179, 179], fill=255)
sheet.paste(adaptive, (x, y), circle)
sheet.paste(mono, (x + 180 + pad, y), circle)
y += 180 + pad
sheet.paste(splash, (x, y))
sheet.save('assets/source/contact-sheet.png', optimize=True)
EOF

echo "Rendered: assets/icon.png favicon.png android-icon-*.png splash-icon.png, assets/source/contact-sheet.png"
