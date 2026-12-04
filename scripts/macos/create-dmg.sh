#!/usr/bin/env bash
set -euo pipefail

app="${1:?usage: create-dmg.sh <app> <output.dmg> [extras-dir]}"
dmg="${2:?usage: create-dmg.sh <app> <output.dmg> [extras-dir]}"
extras="${3:-}"
name="$(basename "${app}" .app)"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Build beside the destination so a failed rebuild preserves the previous image.
work="$(mktemp -d "$(dirname "${dmg}")/.dmg-build.XXXXXXXX")"
trap 'rm -rf "${work}"' EXIT

dmg_python="${OPENBITFUN_DMG_PYTHON:-python3}"
if ! "${dmg_python}" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
  if [[ -z "${OPENBITFUN_DMG_PYTHON:-}" ]] && command -v uv >/dev/null; then
    dmg_python="$(uv python find '>=3.11')"
  else
    echo "DMG packaging requires Python 3.11 or newer with pip. Set OPENBITFUN_DMG_PYTHON to its executable." >&2
    exit 1
  fi
fi

width=760
height=370
icon_y=184
background="${work}/background.png"
swift "${script_dir}/dmg-background.swift" "${background}" "${name}" "${width}" "${height}" "${icon_y}"

# Finder layout metadata is written directly, so release runners need no GUI
# session. Install the pinned tooling into this build's temporary directory.
"${dmg_python}" -m pip --disable-pip-version-check install --quiet \
  --only-binary=:all: --require-hashes --target "${work}/tools" \
  -r "${script_dir}/dmg-requirements.txt"
PYTHONPATH="${work}/tools" "${dmg_python}" -m dmgbuild -s "${script_dir}/dmg-settings.py" \
  -D "app=${app}" -D "extras=${extras}" -D "background=${background}" \
  -D "width=${width}" -D "height=${height}" -D "icon_y=${icon_y}" \
  "${name}" "${work}/installer.dmg"
mv -f "${work}/installer.dmg" "${dmg}"
