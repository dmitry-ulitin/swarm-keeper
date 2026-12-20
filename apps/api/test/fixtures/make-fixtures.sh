#!/bin/sh
# Regenerates the media fixtures in this directory inside a throwaway Alpine container, so the
# host needs only Docker. The output is committed; rerun only to change a fixture.
set -eu
cd "$(dirname "$0")"
docker run --rm -v "$PWD:/f" -w /f --user 0 alpine:3.22 sh -eu -c '
apk add -q exiftool libheif-tools ffmpeg imagemagick imagemagick-jpeg imagemagick-pdf python3 qpdf font-dejavu >/dev/null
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

# Documents: a two-page text PDF, a one-page scan (an image in a PDF), the text PDF with a
# password, and the text PDF cut off after 300 bytes.
python3 make_pdf.py text.pdf 2
magick -size 1240x1754 gradient:white-gray80 -fill black -draw "rectangle 100,100 1140,200" \
  -units PixelsPerInch -density 150 -quality 80 -compress jpeg PDF:scan.pdf
qpdf --encrypt user owner 256 -- text.pdf encrypted.pdf
head -c 300 text.pdf > truncated.pdf

# Text to recognize (A8b): a 300 dpi A4 scan with no text layer, and a phone photo of the same
# lines held sideways (stored rotated, EXIF orientation 6). And a PDF one page over the
# 100-page text limit.
font=/usr/share/fonts/dejavu/DejaVuSans.ttf
magick -size 2480x3508 -units PixelsPerInch -density 300 xc:white -fill black -font "$font" \
  -pointsize 24 -annotate +200+400 "Свидетельство о рождении" \
  -annotate +200+600 "Иванова Анна Петровна" -annotate +200+800 "Birth certificate 1956" \
  -quality 85 -compress jpeg PDF:ocr-scan.pdf
magick -size 1600x1200 xc:white -fill black -font "$font" -pointsize 64 \
  -annotate +100+300 "Свидетельство о рождении" -annotate +100+600 "Birth certificate 1956" \
  -rotate -90 -quality 85 ocr-photo.jpg
exiftool -q -overwrite_original -Orientation#=6 ocr-photo.jpg
python3 make_pdf.py long.pdf 101

chown -R '"$(id -u):$(id -g)"' .
'
ls -l *.jpg *.png *.heic *.mp4 *.dng *.pdf
