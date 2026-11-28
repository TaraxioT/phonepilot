# Phonepilot brand

The Phonepilot app icon: a phone being tapped (cyan ripple) by the Phonepilot Keyboard, drawn as a small chip, over a
wireless link.

| File | Use |
|---|---|
| `icon-master.svg` | Full-bleed square source (background + foreground). Web favicon, store art. |
| `icon-1024.png` | Opaque 1024×1024 PNG rendered from the master. iOS App Store / AppIcon. |
| `icon-foreground.svg` | Android adaptive-icon foreground, 108×108 canvas, art inside the 66×66 safe zone. |
| `icon-background.svg` | Android adaptive-icon background (gradient). A flat `#1E1B4B` is an acceptable fallback. |
| `icon-monochrome.svg` | Single-colour layer: Android 13+ themed icon, notification small icon, iOS tinted icon. |
| `preview.png` | Preview of the icon as it lands: iOS, round, themed and at 60 px. |

Colours: background `#312E81` → `#0F172A` (diagonal), phone `#FFFFFF`, tap `#22D3EE`, chip `#A78BFA`.

Render a size: `rsvg-convert -w <px> -h <px> icon-master.svg -o out.png` (iOS needs it opaque: add
`| magick - -background "#0F172A" -alpha remove -alpha off out.png`).

The apps carry copies of this art. After changing an SVG, update them: Android launcher and notification drawables
`python3 apps/android/tools/icongen.py apps/android/app/src/main/res` (its paths are transcribed from the SVGs, so
edit them there too), iOS AppIcon `apps/ios/scripts/render-icons.sh`, web favicon `web/public/favicon.svg` (a copy
of `icon-master.svg`).
