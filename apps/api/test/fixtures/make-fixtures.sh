#!/bin/sh
# Regenerates the media fixtures in this directory inside a throwaway Alpine container, so the
# host needs only Docker. The output is committed; rerun only to change a fixture.
set -eu
cd "$(dirname "$0")"
docker run --rm -v "$PWD:/f" -w /f --user 0 alpine:3.22 sh -eu -c '
apk add -q exiftool libheif-tools ffmpeg imagemagick imagemagick-jpeg python3 >/dev/null
tmp=$(mktemp -d)

# 640x480 as stored, shown portrait (orientation 6): Moscow, an iPhone, a stated offset.
magick -size 640x480 gradient:skyblue-darkgreen -fill white -draw "rectangle 0,0 80,60" \
  -quality 80 exif-orient6.jpg
exiftool -q -overwrite_original -Orientation#=6 -Make=Apple "-Model=iPhone 15" \
  "-DateTimeOriginal=2023:07:14 18:05:09" -OffsetTimeOriginal=+03:00 \
  -GPSLatitude=55.75 -GPSLatitudeRef=N -GPSLongitude=37.62 -GPSLongitudeRef=E \
  -GPSAltitude=150 -GPSAltitudeRef=0 exif-orient6.jpg

# A capture time with no offset.
magick -size 320x240 gradient:gold-maroon -quality 80 no-offset.jpg
exiftool -q -overwrite_original "-DateTimeOriginal=2020:01:02 03:04:05" no-offset.jpg

# No metadata at all.
magick -size 300x200 gradient:gray-black -strip -quality 80 no-exif.jpg

# A screenshot-like PNG with no capture time.
magick -size 400x300 xc:white -fill black -draw "rectangle 20,20 380,60" -strip screenshot.png

# HEIC as an iPhone writes it: HEVC, with EXIF.
magick -size 800x600 gradient:pink-indigo -quality 95 "$tmp/heic-src.jpg"
heif-enc -q 60 -o photo.heic "$tmp/heic-src.jpg"
exiftool -q -overwrite_original -Make=Apple "-Model=iPhone 15" \
  "-DateTimeOriginal=2024:08:01 12:00:00" -OffsetTimeOriginal=+02:00 photo.heic

# One second of video; QuickTime keeps creation_time in UTC.
ffmpeg -loglevel error -y -f lavfi -i testsrc=size=160x120:rate=10 -t 1 -pix_fmt yuv420p \
  -metadata creation_time=2022-01-02T03:04:05Z clip.mp4

# A JPEG cut off after its first bytes.
head -c 400 no-exif.jpg > corrupt.jpg

# A minimal DNG: a 32x24 raw CFA plus a 320x240 JPEG preview, as cameras embed one.
magick -size 320x240 gradient:orange-navy -quality 85 "$tmp/preview.jpg"
python3 make_dng.py "$tmp/preview.jpg" raw.dng 320 240

# The same, shot in portrait: Orientation 6 on the DNG, none on the preview it embeds.
python3 make_dng.py "$tmp/preview.jpg" raw-portrait.dng 320 240 6

# A phone video held upright: stored 160x120, displayed rotated by 90 degrees.
ffmpeg -loglevel error -y -display_rotation 90 -i clip.mp4 -c copy clip-portrait.mp4

chown -R '"$(id -u):$(id -g)"' .
'
ls -l *.jpg *.png *.heic *.mp4 *.dng
