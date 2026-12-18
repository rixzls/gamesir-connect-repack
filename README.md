# gamesir-connect-repack

![GameSir Connect 1.17.7 on Linux — Tarantula CE](docs/screenshot.png)

**GameSir Connect 1.17.7 (Windows, Electron) → Linux.** A from-scratch
reverse-engineering + repackaging port, validated against live hardware.
(RE and first port ran against 1.14.5; migrated to 1.17.7 with
version-conditional, minification-safe patch anchors.)

The official app is a Windows NSIS installer wrapping Electron 13.6.9 with a
handful of Windows-only native edges. This repo contains the **entire port as
a reproducible pipeline**: no GameSir code is redistributed — `build.sh`
downloads the official installer, verifies its sha512 against a pinned
manifest, unwraps it, applies ~30 anchor-verified patches, and installs.

```
┌────────────────────────┐   7z + asar    ┌─────────────────────┐
│ GameSir Connect Setup  │ ─────────────► │ appsrc/ (webpack     │
│ 1.17.7.exe (NSIS)      │   extract      │  main.js + renderer) │
└────────────────────────┘                └──────────┬──────────┘
                                                     │ anchor-verified
┌────────────────────────┐                ┌──────────▼──────────┐
│ Electron 13.6.9        │ ─────────────► │ linux/ (installable  │
│ linux-x64 + linux      │   assemble     │  Linux app tree)     │
│ prebuilds (node-hid…)  │                └─────────────────────┘
└────────────────────────┘
```

## What's in the box

| Piece | Description |
|---|---|
| `build.sh` | cold pipeline: download → sha512 verify → unwrap → patch → install |
| `patches/apply-patches.mjs` | **anchor-verified patch actions** — every replacement fails hard on string drift; version-conditional (1.14.5 unminified ↔ 1.17.7 minified); `GS_COLLECT_DRIFTS=1` reports all dead anchors for future migrations |
| `patches/usb-detection-shim.js` | node-hid polling shim preserving the native module's event API (libusb-shaped descriptors) |
| `patches/validate.mjs` | raw-HID protocol validator (9 stages, live device) |
| `patches/pollrate*.mjs` | polling-rate measurement probes |
| `notes/` | the RE documentation — see below |
| `packaging/` | udev rule |

## The port in one paragraph

Electron 13.6.9 linux-x64 runtime + the official app with: `usb-detection` →
node-hid shim (the win32 prebuild has a V8 ABI mismatch; the shim also had to
emit *libusb-shaped* events or the app rejected re-enumerated devices),
`ref-wchar-napi` iconv → pure-JS shim, ffi-napi/node-hid `.node` binaries
swapped for linux prebuilds **pre-pack** (node-gyp-build resolves
`build/Release` first), asar repacked with 15 unpacked dirs (1006 files),
8 main-process JS patches, firmware update deliberately **removed** at four
layers (bricking-risk decision — full JieLi protocol documented instead),
plus quality-of-life fixes (quit race, disconnect EIO noise, Escape→back).

## Documentation

- [`notes/README.md`](notes/README.md) — layout, quick start, validation evidence
- [`notes/MAP.md`](notes/MAP.md) — app.asar structure, 30 IPC channels, 17-model device table
- [`notes/PROTOCOL.md`](notes/PROTOCOL.md) — HID wire protocol (report 0x0F/0x10/0x12), opcodes, profile layout
- [`notes/FIRMWARE.md`](notes/FIRMWARE.md) — JieLi DFU deep dive (JSUD framing, LFSR cipher, CRC16) + removal rationale
- [`notes/PATCH-SPEC.md`](notes/PATCH-SPEC.md) — every Windows dependency and its replacement
- [`notes/SOLUTION.md`](notes/SOLUTION.md) — the learn artifact: 8 problems → fixes
- **Release asset** `gamesir-dfu-library-1.17.7.tar.gz` — the complete 52-image DFU firmware library (85 MB, sha512-manifested) as an archive: the physical artifacts of the removed firmware-update feature, hash-identical vendor DLLs included, so the protocol in `notes/FIRMWARE.md` can be exercised without a Windows install

## Hardware validation (GameSir Tarantula 8K PC, T3CE, 3537:103d)

- fw version read `"242"`; full 1935 B profile read (34 chunks) and written back
- **write-and-revert byte test** with byte-identical readback
- profile switch → USB re-enumeration → auto-reconnect → reload
- report-rate gear writes (250/1000/4000/8000 Hz enums) persist to onboard memory
- vibration, 250 Hz config mirror, button test page, preset editing
- clean session: 0 errors / 0 warnings / 0 exceptions

## Build & run

```bash
./build.sh                  # cached stages → patch → install to ~/.local/share
./build.sh --fresh          # re-download + re-unpack from the official installer
~/.local/bin/gamesir
```

### Optional hardening

**Chromium sandbox.** The launcher auto-detects: if `chrome-sandbox` is
root-owned and setuid it launches clean, otherwise it passes `--no-sandbox`.
A user-run `build.sh` leaves the file user-owned (setuid needs root ownership
to have any effect), so out of the box you get `--no-sandbox` — fine for this
app, whose renderer only ever loads GameSir's own bundled local UI. To enable
the real seccomp/namespace sandbox:

```bash
sudo chown root:root ~/.local/share/gamesir-connect/chrome-sandbox
sudo chmod 4755 ~/.local/share/gamesir-connect/chrome-sandbox
```

No rebuild needed — the launcher picks it up on next start. (An AUR-style
package would install as root and get this for free.)

> Measured quirk on CachyOS (kernel 7.3, Electron 13/Chrome 91): with the
> setuid helper correctly installed, the sandboxed zygotes do enter a fresh
> user namespace — but Chromium 91 forks the renderer/GPU/utility processes
> directly from the browser process anyway, so `Seccomp: 0` regardless of
> flag state. A 2021 browser silently routing around its own sandbox on a
> 2026 kernel; setuid remains the *correct* declared state either way.

**udev rule** from `packaging/70-gamesir.rules` — only needed if your distro's
`uaccess` ACL doesn't already grant hidraw access to the seat user.

```bash
sudo install -m644 packaging/70-gamesir.rules /etc/udev/rules.d/
sudo udevadm control --reload && sudo udevadm trigger
```

## Status

Port of **1.17.7** (the updater-feed release; pinned sha512), migrated from
1.14.5 (where the RE, bug-hunt, and hardware validation originated). Full
validator suite re-passed on 1.17.7: profile 3 read/write/revert byte-
identical vs the 1.14.5 capture. Firmware update intentionally absent —
`notes/FIRMWARE.md` holds the complete protocol spec to reimplement it.

## Legal

Our patches, scripts, and docs: **MIT** (see `LICENSE`). The official app is
*not* redistributed — `build.sh` fetches it from GameSir's own CDN at build
time and verifies it against their published checksum. GameSir Connect and
GameSir Tarantula are trademarks of GameSir; Electron/node-hid/usb-detection
carry their own upstream licenses. See `NOTICE`.

*Built with [REA](https://github.com/morluto/rea) + Ghidra reverse-engineering
tooling and a lot of hidraw.*