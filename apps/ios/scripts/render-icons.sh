#!/bin/zsh
# Renders PhoneBridge's AppIcon (light, dark, tinted) from design/brand. Run from anywhere.
set -eu
ROOT=${0:A:h}/../../..
BRAND=$ROOT/design/brand
OUT=$ROOT/apps/ios/PhoneBridge/Assets.xcassets/AppIcon.appiconset
# Light: the opaque 1024 render of the master.
cp $BRAND/icon-1024.png $OUT/AppIcon-1024.png
# Dark: the mark on deep violet with pink hard shadows (opaque, so the ink outline stays visible).
rsvg-convert -w 1024 -h 1024 $BRAND/icon-dark.svg | magick - -background "#0E0820" -alpha remove -alpha off $OUT/AppIcon-1024-dark.png
# Tinted: the monochrome art in white on black, grayscale (iOS applies the tint).
sed 's/#000/#FFF/g' $BRAND/icon-monochrome.svg | rsvg-convert -w 1024 -h 1024 \
  | magick - -background black -alpha remove -alpha off -colorspace Gray $OUT/AppIcon-1024-tinted.png
