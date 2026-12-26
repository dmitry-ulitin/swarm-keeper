#!/bin/sh
# Downloads InsightFace's buffalo_l models into FACE_MODELS_DIR (default: .models at the
# repository root) and checks them. Nothing is fetched at run time, and the models are not
# committed: their licence allows non-commercial research only.
set -eu
cd "$(dirname "$0")/.."

URL=https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip
ZIP_SUM=80ffe37d8a5940d59a7384c201a2a38d4741f2f3c51eef46ebb28218a7b0ca2f
DET=det_10g.onnx
DET_SUM=5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91
REC=w600k_r50.onnx
REC_SUM=4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43

dir=${FACE_MODELS_DIR:-.models}

sum_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

check() { # file, expected sum
  if [ "$(sum_of "$1")" != "$2" ]; then
    echo "Wrong SHA-256: ${1##*/}" >&2
    exit 1
  fi
}

if [ -f "$dir/$DET" ] && [ -f "$dir/$REC" ] &&
  [ "$(sum_of "$dir/$DET")" = "$DET_SUM" ] && [ "$(sum_of "$dir/$REC")" = "$REC_SUM" ]; then
  echo "Face models are already in $dir"
  exit 0
fi

mkdir -p "$dir"
# Beside the target, so that the final mv is a rename and no half-written model is left there.
tmp=$(mktemp -d "$dir/.fetch.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM

echo "Downloading the face models (289 MB) into $dir"
curl --fail --location --retry 3 --silent --show-error --output "$tmp/buffalo_l.zip" "$URL"
check "$tmp/buffalo_l.zip" "$ZIP_SUM"
unzip -q "$tmp/buffalo_l.zip" "$DET" "$REC" -d "$tmp"
check "$tmp/$DET" "$DET_SUM"
check "$tmp/$REC" "$REC_SUM"
mv "$tmp/$DET" "$tmp/$REC" "$dir/"
echo "Face models are in $dir"
