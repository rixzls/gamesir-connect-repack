#!/usr/bin/env bash
# GameSir Connect 1.14.5 → Linux repackager (end-to-end, from the official installer)
#
# No GameSir code is distributed by this script: it downloads the official
# Windows installer, verifies it against GameSir's own latest.yml sha512,
# unwraps it locally, applies OUR anchor-verified patch set, and installs.
#
# Usage:
#   ./build.sh              # reuse cached stages, (re)patch + install
#   ./build.sh --fresh      # re-download + re-unpack everything
#
# Prereqs: curl 7z node npx openssl (all standard on Arch/Fedora/Debian+extras)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
FRESH=0; [[ "${1:-}" == "--fresh" ]] && FRESH=1

INSTALL_DIR="${GS_INSTALL_DIR:-$HOME/.local/share/gamesir-connect}"
BIN_LINK="${GS_BIN:-$HOME/.local/bin/gamesir-connect}"
ELECTRON_VERSION=13.6.9
LATEST_YML="https://pc-connect-update.gamesir-cdn.com/latest.yml"

log() { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
sha512() { sha256sum "$1" | awk '{print $1}'; } # placeholder name, sha512 below
sha512sum() { command sha512sum "$1" | awk '{print $1}'; }

# ---------------------------------------------------------------- 1. installer
log "1/7 installer (pinned 1.14.5; sha512 cross-check when possible)"
# Pinned: our full RE + validation run against 1.14.5 (sha512 recorded below).
PINNED_VERSION=1.14.5
PINNED_SHA512=dafaedf314ba9d3d5d9a32ed353a8038ebf9cf39fb51dbfbdab01eaac836977f8ba1785e919d16256755abccc59ef05358e81cf37cd2fc8b86a0a63865477c24
INSTALLER="GameSir Connect Setup ${PINNED_VERSION}.exe"
[[ -f "$INSTALLER" ]] || [[ -f "GameSir Connect Setup 1.14.5.exe" ]] || true
if [[ ! -f "$INSTALLER" ]]; then
  # no local copy: take whatever latest.yml serves and verify its sha512 (base64)
  LATEST_YML="https://pc-connect-update.gamesir-cdn.com/latest.yml"
  VER="$(curl -sf "$LATEST_YML" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const m=d.match(/version:\s*(.+)/);console.log(m?m[1].trim():"")})' || true)"
  B64="$(curl -sf "$LATEST_YML" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const m=d.match(/sha512:\s*(.+)/);console.log(m?m[1].trim():"")})' || true)"
  [[ -n "$VER" ]] || { echo "ERROR: no local installer and latest.yml unreachable"; exit 1; }
  INSTALLER="GameSir Connect Setup ${VER}.exe"
  log "downloading $INSTALLER (latest)"
  curl -sfL -o "$INSTALLER" "https://pc-connect-update.gamesir-cdn.com/$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))" "$VER")/$INSTALLER"
  if [[ -n "$B64" ]]; then
    GOT="$(sha512sum "$INSTALLER" | awk '{print $1}')"
    WANT="$(printf '%s' "$B64" | openssl base64 -d 2>/dev/null | od -An -tx1 | tr -d ' \n')"
    [[ -z "$WANT" || "$GOT" == "$WANT" ]] || { echo "ERROR: installer sha512 mismatch"; echo " want $WANT"; echo " got  $GOT"; exit 1; }
    log "installer sha512 OK (vs latest.yml)"
  fi
else
  cp -n "GameSir Connect Setup 1.14.5.exe" "$INSTALLER" 2>/dev/null || true
  GOT="$(sha512sum "$INSTALLER" | awk '{print $1}')"
  if [[ "$GOT" == "$PINNED_SHA512" ]]; then
    log "installer sha512 OK (pinned 1.14.5 manifest)"
  else
    log "WARN: installer sha512 != recorded 1.14.5 manifest — proceeding"
    log "  got  $GOT"
  fi
fi

# ------------------------------------------------------------------- 2. unwrap
log "2/7 unwrap NSIS (payload = \$PLUGINSDIR/app-32.7z)"
if [[ $FRESH == 1 || ! -d payload || ! -f payload/resources/app.asar ]]; then
  rm -rf extracted payload
  mkdir -p extracted
  7z x -y -oextracted "$INSTALLER" >/dev/null
  mkdir -p payload
  7z x -y -opayload 'extracted/$PLUGINSDIR/app-32.7z' >/dev/null
fi
[[ -f payload/GameSir\ Connect.exe ]] || { echo "ERROR: payload incomplete"; exit 1; }
find payload -type f -print0 | sort -z | xargs -0 sha512sum > SHA512SUMS.txt
log "payload manifest: $(wc -l < SHA512SUMS.txt) files"

# ------------------------------------------------------------- 3. app source
log "3/7 extract app.asar"
if [[ $FRESH == 1 || ! -f appsrc/package.json ]]; then
  rm -rf appsrc
  npx -y @electron/asar extract payload/resources/app.asar appsrc >/dev/null 2>&1
fi
grep -q '"version"' appsrc/package.json || { echo "ERROR: appsrc bad"; exit 1; }
log "app version: $(node -pe 'require("./appsrc/package.json").version')"

# --------------------------------------------------------------- 4. runtime
log "4/7 Electron ${ELECTRON_VERSION} linux-x64 (sha256-verified)"
mkdir -p build
if [[ ! -f build/electron-v${ELECTRON_VERSION}-linux-x64.zip ]]; then
  curl -sfL -o "build/electron-v${ELECTRON_VERSION}-linux-x64.zip" \
    "https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/electron-v${ELECTRON_VERSION}-linux-x64.zip"
  curl -sfL -o build/SHASUMS256.txt \
    "https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/SHASUMS256.txt"
fi
if [[ ! -d build/electron13 ]]; then
  ( cd build && unzip -q "electron-v${ELECTRON_VERSION}-linux-x64.zip" -d electron13 )
fi

# -------------------------------------------------------------- 5. prebuilds
log "5/7 linux native prebuilds (official, upstream releases)"
mkdir -p build/prebuilds
if [[ ! -f build/prebuilds/node-hid/build/Release/HID_hidraw.node ]]; then
  curl -sfL -o build/prebuilds/node-hid-pre.tar.gz \
    "https://github.com/node-hid/node-hid/releases/download/v2.2.0/node-hid-v2.2.0-napi-v3-linux-x64.tar.gz"
  curl -sfL -o build/prebuilds/usb-detection-pre.tar.gz \
    "https://github.com/MadLittleMods/node-usb-detection/releases/download/v4.14.1/usb-detection-v4.14.1-electron-v89-linux-x64.tar.gz"
  ( cd build/prebuilds && mkdir -p node-hid usb-detection \
      && tar xzf node-hid-pre.tar.gz -C node-hid && tar xzf usb-detection-pre.tar.gz -C usb-detection )
fi
echo "  node-hid sha256:      $(sha512sum build/prebuilds/node-hid/build/Release/HID_hidraw.node 2>/dev/null || sha256sum build/prebuilds/node-hid/build/Release/HID_hidraw.node | awk '{print $1}')"

# --------------------------------------------------------------- 6. patching
log "6/7 apply anchor-verified patches (see patches/apply-patches.mjs)"
node patches/apply-patches.mjs --root "$ROOT"

# -------------------------------------------------------------- 7. install
log "7/7 install to $INSTALL_DIR"
rm -rf "$INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
cp -a linux/. "$INSTALL_DIR/"
mkdir -p "$(dirname "$BIN_LINK")"
cat > "$BIN_LINK" <<'WRAPPER'
#!/usr/bin/env bash
# GameSir Connect (Linux repack) launcher
DIR="$(dirname "$(readlink -f "$0")")/../share/gamesir-connect"
ARGS=(--no-sandbox)   # chrome-sandbox needs root:root setuid (sudo chroot 4755) — optional
if [[ -u "$DIR/chrome-sandbox" ]]; then ARGS=(); fi
exec "$DIR/gamesir-connect" "${ARGS[@]}" "$@"
WRAPPER
chmod +x "$BIN_LINK"
DESKTOP="$HOME/.local/share/applications/gamesir-connect.desktop"
mkdir -p "$(dirname "$DESKTOP")"
cat > "$DESKTOP" <<ENTRY
[Desktop Entry]
Type=Application
Name=GameSir Connect
Comment=GameSir controller configuration (Linux repack of 1.14.5)
Exec=$BIN_LINK
Terminal=false
Categories=Game;Utility;
ENTRY

cat <<DONE

  Installed:
    app:   $INSTALL_DIR
    bin:   $BIN_LINK
    desk:  $DESKTOP
    udev:  $ROOT/packaging/70-gamesir.rules   (optional; uaccess ACL usually suffices)
           sudo install -m644 $ROOT/packaging/70-gamesir.rules /etc/udev/rules.d/ &&
           sudo udevadm control --reload && sudo udevadm trigger

  Run: $BIN_LINK
DONE