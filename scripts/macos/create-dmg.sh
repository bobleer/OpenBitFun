#!/usr/bin/env bash
set -euo pipefail

app="${1:?usage: create-dmg.sh <app> <output.dmg> [extras-dir]}"
dmg="${2:?usage: create-dmg.sh <app> <output.dmg> [extras-dir]}"
extras="${3:-}"
name="$(basename "${app}" .app)"

# Build beside the destination so a failed rebuild preserves the previous image.
work="$(mktemp -d "$(dirname "${dmg}")/.dmg-build.XXXXXXXX")"
trap 'rm -rf "${work}"' EXIT
staging="${work}/volume"
mkdir "${staging}"
ditto "${app}" "${staging}/${name}.app"
ln -s /Applications "${staging}/Applications"
if [[ -n "${extras}" && -d "${extras}" ]]; then
  shopt -s nullglob
  for file in "${extras}"/*.txt; do
    cp "${file}" "${staging}/"
  done
fi
hdiutil create -volname "${name}" -srcfolder "${staging}" -fs HFS+ -format UDZO "${work}/installer.dmg"
mv -f "${work}/installer.dmg" "${dmg}"
