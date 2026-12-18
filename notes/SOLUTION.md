# SOLUTION — GameSir Connect 1.14.5 → Linux (learn artifact)

Problems solved, each with the fix that survived. Searchable index for future
repacks (any Electron app with native Windows edges).

## 1. Unminified Electron target
NSIS installer → `7z x` → `$PLUGINSDIR/app-32.7z` → `@electron/asar extract`.
`dist/electron/main.js` was 842 KB **unminified webpack** — anchor patches are
readable. Lesson: check for minification before committing to byte-anchored
patching; here it even left symbol names (`proxyT3CE`, `handleDFU`).

## 2. usb-detection prebuild ABI mismatch
Official `usb-detection-v4.14.1-electron-v89-linux-x64` fails: `undefined
symbol: _ZN2v816FunctionTemplate3New…hhh` (built for different V8).
**Fix:** pure-JS shim over node-hid preserving the exact API surface
(`add`, `remove:<vid>`, `find`, `startMonitoring`).
**Second-order bug:** shim emitted node-hid collection entries; the app's
`isSupportedDevice()` matches libusb-shaped descriptors → profile-commit USB
re-enumeration was rejected (switch-profile "failure", `could not read from
HID device` on close). **Fix:** `toLibUsbShape()` — strip to
`{vendorId, productId, serialNumber, deviceName, manufacturer, deviceAddress,
description}`. Lesson: mimic the *consumer's expected shape*, not your library's.

## 3. Native module loading through asar
node-gyp-build resolves `build/Release` first, and files added *after* pack
are invisible to asar-relative resolution. **Fix:** swap ffi-napi, nested
ref-napi, node-hid `.node` files for linux prebuilds **pre-pack**; repack with
`--unpack` (single brace-alternation glob!) + post-pack verification that
unpacked count > 0.

## 4. Windows-only natives, cheaply replaced
- **usb-detection** → JS shim (#2).
- **ref-wchar-napi** (iconv dep) → pure-JS iconv shim scoped to its only
  consumer.
- **JL DFU DLLs** (x86 PE, ffi-napi) → deliberately *removed* (#6), not ported.
- **xInputUtilDllWarpper** (`kernel32.so`) → dead code path, try/catch covers.

## 5. Sandbox without root
`chrome-sandbox` needs setuid root. Ship `--no-sandbox` in the launcher;
launcher auto-drops the flag when `chrome-sandbox` is setuid. Documented.

## 6. DFU removal done right (not just deleted)
Protocol fully extracted first (FIRMWARE.md), *then* killed at three layers:
`getDfuPackage` update flags forced false, `handleDFU` IPC no-op, T3CE
`reqQuickUpdate*` handlers log-only.
**Regression caught:** first attempt returned `null` from getDfuPackage →
renderer `profile()` getter crashed on `dfuPackageInfo.mustUpdateFirst`
(null deref, both click-nav and auto-enter dead). Root cause: upstream
`getDfuPackage` returning null is only legitimate for unsupported models;
the connected-device path always derefs the object. **Fix:** return the real
package object with `hasUpdate/mustUpdateFirst` forced `false`. Lesson: when
neutralizing a feature, keep the object *shape* and inert the *flags*.

## 7. Clean-room discipline
Prior-art repos found via search were never consulted; every patch anchor,
protocol byte, and opcode was derived from the user's own 1.14.5 binary,
hidraw traces, and our Ghidra output. `build.sh` re-runs the whole pipeline
from the official installer (sha512-pinned) so nothing is redistributed.

## 8. Latest.yml gotchas (electron-updater feeds)
- sha512 in latest.yml is **base64**, not hex (decode before comparing).
- CDN serves the *newest* version; pin the version you validated.
- Auto-update gating: `app.isPackaged && !1===globalThis.__GAMESIR_LINUX_REPACK`
  — our repack flag makes the updater skip silently.

## Diagnostic playbook (what to grep when it breaks)
- `~/.config/gamesir_connect/logs/{main,renderer}.log` — main has full protocol
  traces (`[Recv] <op>` lines); renderer has vue-error JSON with stacks.
- Anchor counts before patching: `grep -oF anchor | wc -l` must equal expected.
- Renderer nav dead but device "Connected" → check renderer.log for the
  `component:"device"` vue-error first.
- Sandbox truth, no guessing: `/proc/PID/status` → `Seccomp:` per process,
  `/proc/PID/ns/user` vs `/proc/1/ns/user` to see which processes actually
  entered a sandboxed namespace (measured: Chrome 91 sandboxes its zygotes
  but forks renderers around them on kernel 7.3).

## Process traps (learned the hard way)
- **Symlink write-through**: a migration rig that symlinked `appsrc/` into
  the tree, combined with `copyDir` following the link, turned
  `build/appsrc-patched` into a symlink — every patch write punched straight
  into the pristine source. `copyDir` now resolves with `fs.realpathSync`.
  Rule: patch the *copy*, never the well.
- **The version-check gate, not the artifact**: `openssl base64 -d` on the
  updater-feed sha512 emitted garbage → false MISMATCH → `build.sh` exited
  and a *valid* 150 MB installer got deleted as "leftover junk". Decode with
  `node -e 'Buffer.from(s,"base64").toString("hex")'`. Rule: a failed
  integrity check means fix the check before deleting the thing that failed it.
- **`pkill -f` eats its own shell**: the pattern matches the *bash -c* command
  line running it (it contains the string). Twice. Use `pkill -x <name>`
  (matches the process *name*) or the `[b]racket` trick.
- **Force-push orphans survive**: deleting a file from the tip commit leaves
  the old blob reachable-by-SHA until GitHub's GC. Verify with
  `gh api .../git/trees/<old-sha>?recursive=1`, purge by amend + delete-recreate
  if it matters.