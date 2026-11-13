# PhoneBridge brand

The app icon: a phone being tapped (cyan ripple) by a small ESP chip over a wireless link.

| File | Use |
|---|---|
| `icon-master.svg` | Full-bleed square source (background + foreground). Web favicon, store art. |
| `icon-1024.png` | Opaque 1024×1024 PNG rendered from the master. iOS App Store / AppIcon. |
| `icon-foreground.svg` | Android adaptive-icon foreground, 108×108 canvas, art inside the 66×66 safe zone. |
| `icon-background.svg` | Android adaptive-icon background (gradient). A flat `#1E1B4B` is an acceptable fallback. |
| `icon-monochrome.svg` | Single-colour layer: Android 13+ themed icon, notification small icon, iOS tinted icon. |

Colours: background `#312E81` → `#0F172A` (diagonal), phone `#FFFFFF`, tap `#22D3EE`, chip `#A78BFA`.

Render a size: `rsvg-convert -w <px> -h <px> icon-master.svg -o out.png` (iOS needs it opaque: add
`| magick - -background "#0F172A" -alpha remove -alpha off out.png`).
