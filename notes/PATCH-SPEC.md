# Windows-Dependency Audit → Linux Patch Spec (step 6)

Method: full-bundle greps of `main.js`/`renderer.js` (platform checks, DLL/registry/
path literals), PE tables of all dfu DLLs, node_modules native inventory (REA
graph cross-check), live `/sys` + report-descriptor evidence.

## A. Native modules (must exist for linux-x64, Electron 13 / ABI 89)
| Module | Ships | Linux need | Replacement design |
|---|---|---|---|
| **node-hid 2.2.0** (NAN) | win32-ia32-89 only | **build** `node-hid.node` for linux-x64/e13 | node-gyp build against Electron 13 headers; hidapi source bundled in module ✓; install at `bin/linux-x64-89/node-hid.node` (node-gyp-build convention) |
| **usb-detection 4.14.2** (NAN) | win32-ia32-89 only | **build** `detection.node` | udev backend in src ✓; node-gyp + libudev; same layout |
| **ffi-napi 3.1.0** (N-API) | win32 + **linux-x64 prebuilds included** | maybe as-is | N-API → ABI-stable; needs system `libffi.so`; verify load; fallback: rebuild prebuild |
| **ref-napi family** | linux-x64 electron prebuilds ✓ | none | verify only |
| **iconv** (native) | win32-ia32-89 only | **stub** | Only consumer = `ref-wchar-napi/index.js` (`require('iconv').Iconv`); no wchar used in any ffi signature in the app → replace ref-wchar-napi with pure-JS Iconv shim (or lazy-stub the webpack external). Do NOT build iconv natively. |

## B. JS-level Windows-isms (patch list; each patch fails build if anchor missing)
1. **`upgradWoker.js` module path**: `path.join(workerData.appDir,'\\app.asar.unpacked\\node_modules\\'+name)`
   → platform-aware join. (DFU workers.)
2. **`udiskUpgradWoker.js` / `udiskUpgradWokerSync.js` / `t3proUpdateWorker.js`**: same
   backslash pattern (verify per file) + `dllPath` selection (`jl_firmware_upgrade_x86`
   resolved via `Fi()` = `path.join(appPath,'dfu/'+name)` — already portable ✓).
3. **Window icon**: `icon:__dirname+"\\assets\\icon.png"` → `path.join(__dirname,"static/icons/…")`
   or drop (cosmetic; verify `assets/` even exists in payload).
4. **XInput init module**: `u.Library("kernel32",…)` inside try/catch → degrades to
   `t=false` (XInput rumble test disabled). **No patch needed** — verify no unhandled throw.
5. **Updater**: reg.exe/HKLM/HKCU probe already guarded by `process.platform!=="win32"
   → "notWindows"` ✓. App update check still runs on Linux (28800 s timer + startup)
   against `pc-connect-update.gamesir-cdn.com` → **disable** (`Oy.start()` no-op or
   feedURL to local) so NSIS `quitAndInstall` never fires.
6. **DFU in-place path (step 10)**: `JL_upgradeUtility_x86.dll` is a PE opened via
   ffi-napi. Options: (a) reimplement block protocol (4A 0A framing extracted),
   (b) emulate PE under Unicorn with hidraw routing, (c) Wine loader. Decide at step 10
   from the state-machine deep dive.
7. **DFU UDISK path**: `jl_firmware_upgrade_x86.dll` loaded at startup inside
   try/catch (`Fm()` → "uDiskDfuUtil.init error") → degrades gracefully on Linux ✓
   (until step 10 gives it a Linux implementation).

## C. Platform branches verified harmless
- `isWindows/isMacOS` helpers: `isWindows` has **no call sites** (dead code);
  `isMacOS()` used once (gamepad load special case) → false on Linux ✓.
- `getWallpaperTempDir`: win32 branch with tmpdir fallback ✓.
- `node-hid` device polling via `vm.getAllHidDevices` (vids 3537/054C/057E) ✓.
- usb-detection events (`add`, `remove:13623`, `find`) — udev-backed on Linux ✓.
- `shell.openExternal/showItemInFolder` → xdg ✓; electron-log → XDG dirs ✓.
- Fonts: all 6 TTFs bundled in `dist/electron/fonts/` (Source Han, Poppins, PTSerif,
  GameSir Fonts) — CJK renders from bundle; Windows *font-name* strings in UI map to
  missing families → cosmetic fallback only (optional fontconfig alias patch).
- `app://bundle/` protocol handler: pure Node fs ✓ (traversal-guard intact).
- frameless window + custom titlebar IPC ✓ Electron 13 Linux-supported.

## D. Runtime prerequisites (user env)
- `libffi.so.8` (Arch: `libffi`), `libudev.so` (systemd-libs), X11/Wayland (XWayland ok)
- udev rule (step 8): `3537:103d` (+ dongle PIDs as observed) → MODE 0666 or
  `tags+="uaccess"`; hidraw0 group.
- xpad binding intf 0: harmless (config rides intf 1/hidraw0) — no quirk needed
  (revisit at step 9 only if enumeration shows problems).
- Sandbox: Electron 13 chrome-sandbox needs setuid root or `--no-sandbox`
  (AppImage/packaged decision at step 11).

## E. Step 7 build recipe (inputs)
1. Electron 13.6.9 linux-x64 from official zip (sha256 from `electron-sha256-
   checksums` for v13.6.9) → rename binary to `gamesir-connect` (or keep exe name).
2. `resources/` = payload resources minus Windows extras (`app-update.yml` kept or
   replaced; `elevate.exe` droppable; `dfu/*.dll` kept for step 10).
3. Patch `resources/app.asar.unpacked/node_modules/{node-hid,usb-detection}/bin/…`
   with linux builds; patch asar's `dist/electron/main.js` (icon, updater disable,
   patches via exact-string anchors) + unpacked `dfu/upgradWoker.js` etc.
4. Re-pack asar (or run unpacked via `--app` dir? — keep asar, patch inside).