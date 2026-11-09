#!/usr/bin/env bash
# Makes the app icon, favicon and Android adaptive layers from the cleaner illustration
# (assets/source/cleaner-illustration.png: her face, raised hand and the window, cropped square), and the splash
# picture (the same square with rounded corners). Python Pillow does the cropping; no browser needed.
# Usage: bash scripts/render-icons.sh   (from the project root)
set -euo pipefail

cd "$(dirname "$0")/.."

python3 - <<'EOF'
from PIL import Image, ImageDraw

src = Image.open('assets/source/cleaner-illustration.png').convert('RGB')
# The square that reads at icon size: face, gloved hand with the cloth, spray bottle and window (source pixels).
LEFT, TOP, SIDE = 150, 30, 800
square = src.crop((LEFT, TOP, LEFT + SIDE, TOP + SIDE))
# iOS rejects icons with an alpha channel, so RGB.
square.resize((1024, 1024), Image.LANCZOS).save('assets/icon.png', optimize=True)
square.resize((48, 48), Image.LANCZOS).save('assets/favicon.png', optimize=True)

# Android adaptive icon: launchers show only the middle 72/108 of the layer, so the same square goes in the
# middle, with the rest of the illustration around it and its near-black backdrop where the picture ends.
DARK = (8, 12, 10)
full = round(SIDE * 108 / 72)
layer = Image.new('RGB', (full, full), DARK)
layer.paste(src, (full // 2 - (LEFT + SIDE // 2), full // 2 - (TOP + SIDE // 2)))
layer.resize((1024, 1024), Image.LANCZOS).save('assets/android-icon-foreground.png', optimize=True)
Image.new('RGB', (1024, 1024), DARK).save('assets/android-icon-background.png', optimize=True)
# Splash: the icon square with rounded corners, transparent outside, on the splash colour from app.json.
corners = Image.new('L', (1024, 1024), 0)
ImageDraw.Draw(corners).rounded_rectangle([0, 0, 1023, 1023], 225, fill=255)
splash_art = square.resize((1024, 1024), Image.LANCZOS).convert('RGBA')
splash_art.putalpha(corners)
splash_art.save('assets/splash-icon.png', optimize=True)

paper = (245, 246, 249)
big = Image.open('assets/icon.png')
i180 = big.resize((180, 180), Image.LANCZOS)
i48 = big.resize((48, 48), Image.LANCZOS)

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
splash = Image.new('RGBA', (1024, 1024), (6, 61, 44, 255))
splash = Image.alpha_composite(splash, Image.open('assets/splash-icon.png').convert('RGBA')).resize((180, 180), Image.LANCZOS)

pad = 40
sheet = Image.new("RGB", (pad * 5 + 1024 + 2 * 180, 1024 + pad * 2), paper)
x = pad
sheet.paste(big, (x, pad), rounded(big, 228)[1])
x += 1024 + pad * 2
y = pad
sheet.paste(i180, (x, y), rounded(i180, 40)[1])
sheet.paste(i48, (x + 180 + pad, y + 66), rounded(i48, 11)[1])
# Android: the adaptive icon under a circle mask, then the splash.
y += 180 + pad
circle = Image.new('L', (180, 180), 0)
ImageDraw.Draw(circle).ellipse([0, 0, 179, 179], fill=255)
sheet.paste(adaptive, (x, y), circle)
y += 180 + pad
sheet.paste(splash, (x, y))
sheet.save('assets/source/contact-sheet.png', optimize=True)
EOF

echo "Made: assets/icon.png favicon.png android-icon-*.png splash-icon.png, assets/source/contact-sheet.png"
