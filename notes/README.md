# GameSir Connect 1.14.5 — Linux Repack (our RE project)

> RE notes below are from the original **1.14.5** analysis; the wire protocol
> and app logic were re-validated on **1.17.7** after migration (identical
> protocol, minified bundles, version-conditional patch anchors in
> `patches/apply-patches.mjs`).

Reverse-engineered **GameSir Connect Setup 1.14.5.exe** (NSIS, Electron 13.6.9,
unminified main process) from scratch with REA + Ghidra, then ported to Linux
by repackaging the official app with anchor-verified patches. Validated
against a live **GameSir Tarantula 8K PC** (T3CE, `3537:103d`, /dev/hidraw).

**DFU is intentionally removed** (bricking-risk call); the full JieLi protocol
is documented in `FIRMWARE.md` for future reimplementation.

## Quick start

```bash
./build.sh                 # full pipeline from cached stages → install
~/.local/bin/gamesir-connect
```

Optional hardening:
```bash
sudo install -m644 packaging/70-gamesir.rules /etc/udev/rules.d/ &&
sudo udevadm control --reload && sudo udevadm trigger   # (uaccess ACL usually suffices)
sudo chown root:root linux/chrome-sandbox && sudo chmod 4755 linux/chrome-sandbox  # drop --no-sandbox
```

## Layout

| Path | What |
|---|---|
| `GameSir Connect Setup 1.14.5.exe` | original installer (sha512 in `build.sh` + `SHA512SUMS.txt`) |
| `payload/` `extracted/` | NSIS unwrap stages |
| `appsrc/` | `app.asar` extracted (141 MB, unminified `dist/electron/main.js`) |
| `build/` | electron13 runtime, linux prebuilds, `appsrc-patched/` working copy |
| `patches/` | **the port**: `apply-patches.mjs` (19 anchor-verified actions), shims, `validate.mjs` (raw HID validator), `rawprobe.cjs` |
| `linux/` | assembled Linux app tree (what gets installed) |
| `notes/` | `MAP.md` `PROTOCOL.md` `FIRMWARE.md` `PATCH-SPEC.md` `SOLUTION.md` |
| `ghidra-out/` | 715 + 1300 decompiled vendor DLL functions |
| `packaging/` | `70-gamesir.rules` |
| `build.sh` | download → sha512 verify → unwrap → patch → install |

## The port in one paragraph

Electron 13.6.9 linux-x64 runtime + patched app: `usb-detection` → node-hid
polling shim (libusb-shaped events), `ref-wchar-napi` iconv → pure-JS shim,
ffi-napi/node-hid `.node` binaries swapped for linux prebuilds **pre-pack**
(node-gyp-build resolves `build/Release` first; asar hides post-pack files),
asar repacked with 1143 unpacked files, 15 anchor-verified JS patches, DFU
removed (3 kill patches + update flags forced false), binary renamed
`gamesir-connect`, launcher with sandbox-aware `--no-sandbox`.

## Validation evidence

- Window ~1050 ms; `proxyT3CE created: /dev/hidrawN`; UI renders (TARANTULA
  CE, 8K polling selector, editable presets); auto-enter device page
- fw version `"242"`, profile 3 read (1935 B / 34 chunks), identical write-back
  acked, **write-and-revert byte@104 0→1→0 byte-identical readback**, vibration,
  ~160 Hz input stream
- Profile-commit USB re-enumeration reconnects cleanly (hidraw0 → hidraw12)

## Docs

- `MAP.md` — app.asar structure, IPC channels, device table, opcode decoder
- `PROTOCOL.md` — HID wire protocol (report 0x0F out / 0x10 ack / 0x12 state),
  30 IPC channels, ack-queue semantics
- `FIRMWARE.md` — JieLi DFU deep dive + removal rationale
- `PATCH-SPEC.md` — every Windows dependency and its replacement
- `SOLUTION.md` — the learn artifact (problems → fixes)