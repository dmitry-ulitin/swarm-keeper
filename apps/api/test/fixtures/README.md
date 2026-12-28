# Media fixtures

Small files for the worker processing tests (`apps/api/src/modules/assets/media`, `process-blob.spec.ts`).
`make-fixtures.sh` regenerates them in a throwaway `alpine:3.22` container (exiftool, libheif, ffmpeg, ImageMagick, qpdf, DejaVu fonts), so the host needs only Docker. The output is committed; rerun only to change a fixture.

| File | What it is |
| --- | --- |
| `exif-orient6.jpg` | 640×480 as stored, EXIF orientation 6 (shown 480×640); `DateTimeOriginal 2023:07:14 18:05:09`, `OffsetTimeOriginal +03:00`, GPS 55.75 N 37.62 E, altitude 150 m, Apple iPhone 15 |
| `no-offset.jpg` | 320×240, `DateTimeOriginal 2020:01:02 03:04:05` with no offset |
| `no-exif.jpg` | 300×200, no metadata |
| `raw-portrait.dng` | the same DNG with Orientation 6 on the DNG and none on its preview, as cameras write a portrait shot |
| `clip-portrait.mp4` | `clip.mp4` with a 90° display rotation (exiftool `Rotation 270`): a phone video held upright |
| `screenshot.png` | 400×300, no capture time |
| `photo.heic` | 800×600 HEVC HEIC (`heif-enc`), `DateTimeOriginal 2024:08:01 12:00:00 +02:00`, Apple iPhone 15 |
| `clip.mp4` | 1 s of 160×120 H.264, QuickTime `CreateDate 2022:01:02 03:04:05` (UTC) |
| `corrupt.jpg` | the first 400 bytes of `no-exif.jpg` |
| `text.pdf` | 2 A4 pages of Helvetica text ("Swarm Keeper test", "Page N"), written by `make_pdf.py` |
| `scan.pdf` | 1 A4 page holding a 1240×1754 JPEG at 150 dpi, as a scanner writes one |
| `encrypted.pdf` | `text.pdf` with a user password (`qpdf --encrypt`, AES-256) |
| `truncated.pdf` | the first 300 bytes of `text.pdf` |
| `ocr-scan.pdf` | 1 A4 page at 300 dpi, an image with no text layer: "Свидетельство о рождении", "Иванова Анна Петровна", "Birth certificate 1956" (DejaVu Sans), for OCR |
| `ocr-photo.jpg` | 1600×1200 shown, stored rotated (EXIF orientation 6): "Свидетельство о рождении", "Birth certificate 1956" |
| `long.pdf` | 101 text pages from `make_pdf.py`: one over the 100-page text limit |
| `raw.dng` | a minimal DNG written by `make_dng.py`: a 32×24 16-bit CFA raw plus a 320×240 JPEG preview in IFD0, the way cameras embed one (exiftool reads it as `PreviewImage`) |

Every file above is synthetic (gradients and test patterns), made here, with no third-party content.

## Faces

`faces/` is for the face engine (`apps/api/src/modules/faces/engine`): NASA photos, in the public domain ([NASA media usage guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/)). Each is `https://images-assets.nasa.gov/image/<id>/<id>~large.jpg`, resized to 1440 px on the longer side, JPEG quality 80, metadata stripped. `make-fixtures.sh` does not make them.

| File | NASA id | Faces | What the tests use |
| --- | --- | --- | --- |
| `collins-1998.jpg` | `S99-00858` | 1 | Eileen Collins |
| `crew-1994.jpg` | `STS063-S-002` | 6 | Collins, her box starting at x ≈ 0.33 of the width |
| `crew-2005.jpg` | `s114e6730` | 7 | Collins at x ≈ 0.51 |
| `williams-2004.jpg` | `jsc2005e02663` | 1 | Sunita Williams |
| `crew-2012.jpg` | `iss033-s-002` | 6 | Williams at x ≈ 0.17 |

## Map

`map/world.pmtiles` is the whole world at zoom levels 0 and 1, for the tests of the map and the end-to-end ones: `pmtiles extract https://build.protomaps.com/20261228.pmtiles world.pmtiles --maxzoom=1`. © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, [ODbL](https://opendatacommons.org/licenses/odbl/); made by [Protomaps](https://protomaps.com).

`map/places/` holds a few towns with their regions, countries and names, cut line by line out of [GeoNames](https://www.geonames.org/) (`cities500`, `admin1CodesASCII`, `countryInfo` and the `en` and `ru` lines of `alternateNamesV2`; the towns' own list of other names is left out), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The files are those `infra/fetch-map.sh` makes, only shorter.
