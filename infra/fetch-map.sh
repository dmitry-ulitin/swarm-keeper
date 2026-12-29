#!/bin/sh
# pnpm map:fetch [max zoom level, default 6] | --names
#
# Downloads the map of the world and the names of places into MAP_DIR (default: .map at the
# repository root). Nothing is fetched at run time, and nothing of it is committed or backed up:
# this command brings it again. The levels decide how close one can look and how much room it
# takes: 0-6 is 45 MB (development), 0-12 is 18 GB (streets; a real archive). --names downloads
# only the names, about 220 MB, of which 31 MB stay.
#
#   world.pmtiles   Protomaps' build of OpenStreetMap (ODbL); MAP_BUILD=20261228 picks a day
#   places/         GeoNames (CC BY 4.0); `pnpm places:load` puts them into the database
set -eu
cd "$(dirname "$0")/.."

BUILDS=https://build.protomaps.com
BUILD_LIST=https://build-metadata.protomaps.dev/builds.json
GEONAMES=https://download.geonames.org/export/dump
PMTILES=protomaps/go-pmtiles:v1.31.2

dir=${MAP_DIR:-.map}
levels=${1:-6}
case $levels in
  --names) ;;
  [0-9] | 1[0-5]) ;;
  *)
    echo "Usage: pnpm map:fetch [max zoom level, 0 to 15] | --names" >&2
    exit 1
    ;;
esac

mkdir -p "$dir"
# Beside the target, so that the final mv is a rename and no half a file is left there.
tmp=$(mktemp -d "$dir/.fetch.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM

get() { # url, file
  curl --fail --location --retry 3 --silent --show-error --output "$2" "$1"
}

pmtiles() {
  docker run --rm --user "$(id -u):$(id -g)" -v "$(cd "$tmp" && pwd):/data" "$PMTILES" "$@"
}

if [ "$levels" != --names ]; then
  build=${MAP_BUILD:-}
  if [ -z "$build" ]; then
    get "$BUILD_LIST" "$tmp/builds.json"
    build=$(grep -o '"key": *"[0-9]\{8\}\.pmtiles"' "$tmp/builds.json" | grep -o '[0-9]\{8\}' |
      sort | tail -n 1)
  fi
  [ -n "$build" ] || { echo "No build of the map found in $BUILD_LIST" >&2; exit 1; }

  # Kilobytes, with room for a little more than the map itself.
  case $levels in
    [0-6]) need=100000 ;;
    [78]) need=700000 ;;
    9 | 10) need=4500000 ;;
    11) need=9500000 ;;
    12) need=20000000 ;;
    13) need=40000000 ;;
    *) need=150000000 ;;
  esac
  free=$(df -Pk "$dir" | awk 'NR == 2 { print $4 }')
  if [ "$free" -lt "$need" ]; then
    echo "Not enough room in $dir: levels 0-$levels take up to $((need / 1000)) MB" >&2
    exit 1
  fi

  echo "Downloading the map of $build, levels 0-$levels, into $dir"
  pmtiles extract "$BUILDS/$build.pmtiles" /data/world.pmtiles --maxzoom="$levels"
  pmtiles verify /data/world.pmtiles
  mv "$tmp/world.pmtiles" "$dir/world.pmtiles"
fi

echo "Downloading the names of places into $dir/places"
new=$tmp/places
mkdir "$new"
get "$GEONAMES/cities500.zip" "$tmp/cities500.zip"
# Without the towns' own list of other names: names.txt has them by language.
unzip -p "$tmp/cities500.zip" cities500.txt |
  LC_ALL=C awk -F '\t' -v OFS='\t' '{ $4 = ""; print }' >"$new/towns.txt"
get "$GEONAMES/admin1CodesASCII.txt" "$new/regions.txt"
get "$GEONAMES/countryInfo.txt" "$new/countries.txt"
get "$GEONAMES/alternateNamesV2.zip" "$tmp/names.zip"
# Of all names of all the mountains and rivers, the English and Russian ones of these places.
cut -f 1 "$new/towns.txt" >"$tmp/ids"
cut -f 4 "$new/regions.txt" >>"$tmp/ids"
grep -v '^#' "$new/countries.txt" | cut -f 17 >>"$tmp/ids"
unzip -p "$tmp/names.zip" alternateNamesV2.txt |
  LC_ALL=C awk -F '\t' 'NR == FNR { ids[$1]; next }
    ($3 == "en" || $3 == "ru") && ($2 in ids)' "$tmp/ids" - >"$new/names.txt"
for file in towns regions countries names; do
  [ -s "$new/$file.txt" ] || { echo "GeoNames gave an empty $file.txt" >&2; exit 1; }
done
date -u +%Y-%m-%d >"$new/version"
rm -rf "$dir/places"
mv "$new" "$dir/places"
echo "Done. Run pnpm places:load to put the names into the database"
