#!/bin/bash
# Installs Silas Portals on an Apple silicon Mac, or updates it. In Terminal:
#   curl -fsSL https://raw.githubusercontent.com/benburw3ll/silas-portals/main/scripts/install-mac.sh | bash
# It downloads the app and its checksum from this repository's release "mac-app", checks one against
# the other, quits a running copy, puts the app in Applications and opens it. It asks for no
# password and changes nothing else. Until the checksum has passed, the installed app isn't touched.
#   --from <folder>   take the zip and its checksum from a folder here, not the release (CI does)
set -euo pipefail

RELEASE='https://github.com/benburw3ll/silas-portals/releases/download/mac-app'
ZIP='Silas-Portals-mac.zip'
APP='Silas Portals.app'
BIN='Contents/MacOS/silas-screen'

stop() {
  echo "$1" >&2
  exit 1
}

running() { pgrep -x -u "$UID" silas-screen >/dev/null; }

fetch() {
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 -o "$work/$1" "$RELEASE/$1" ||
    stop "Couldn't download $1. Nothing was changed."
}

main() {
  # Asked of the machine, not of this shell, which may run under Rosetta.
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ] ||
    stop 'Silas Portals needs an Apple silicon Mac (M1 or later).'

  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  if [ "${1:-}" = '--from' ]; then
    cp "${2:?--from needs a folder}/$ZIP" "$2/$ZIP.sha256" "$work/"
  else
    echo 'Downloading Silas Portals'
    fetch "$ZIP"
    fetch "$ZIP.sha256"
  fi

  local want have
  want="$(awk '{ print $1; exit }' "$work/$ZIP.sha256")"
  have="$(shasum -a 256 "$work/$ZIP" | awk '{ print $1 }')"
  if [ -z "$want" ] || [ "$want" != "$have" ]; then
    stop "The download doesn't match its checksum. Nothing was changed: try again in a minute."
  fi
  ditto -x -k "$work/$ZIP" "$work/app"
  [ -x "$work/app/$APP/$BIN" ] || stop 'The download holds no app. Nothing was changed.'

  # An account that can't write to /Applications has an Applications folder of its own.
  local into=/Applications
  if [ ! -w "$into" ]; then
    into="$HOME/Applications"
    mkdir -p "$into"
  fi
  # The new copy goes beside the old one first, so the change itself is two renames.
  local new="$into/.$APP.new" old="$into/.$APP.old"
  # An install cut off between the two left the app only under its other name: it goes back first.
  if [ -e "$old" ] && [ ! -e "$into/$APP" ]; then mv "$old" "$into/$APP"; fi
  rm -rf "$new" "$old"
  ditto "$work/app/$APP" "$new"

  if running; then
    echo 'Quitting the running copy'
    # The running app takes this from a second launch and quits as its menu does.
    "$new/$BIN" --quit || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      running || break
      sleep 1
    done
    # A copy from before --quit.
    if running; then
      pkill -x -u "$UID" silas-screen || true
      sleep 1
    fi
  fi

  # A closed Terminal or Control+C waits until the renames are done.
  trap '' HUP INT TERM
  if [ -e "$into/$APP" ] && ! mv "$into/$APP" "$old"; then
    open "$into/$APP" || true
    stop "Couldn't replace the app in $into. It is still the one that was there."
  fi
  if ! mv "$new" "$into/$APP"; then
    if [ -e "$old" ] && mv "$old" "$into/$APP"; then open "$into/$APP" || true; fi
    stop "Couldn't put the app in $into."
  fi
  rm -rf "$old"
  open "$into/$APP"
  echo "Silas Portals is in $into. Its icon is in the menu bar, at the top right."
}

# Last, so a download of this script that was cut short runs nothing.
main "$@"
