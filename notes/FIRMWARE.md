# GameSir Connect 1.14.5 — Firmware Update / Native Analysis (our RE, v0.1)

Sources: `payload/resources/dfu/` (TS/JS in the clear + vendor DLLs),
PE import/export tables (pefile), Ghidra 12.2 via REA
(`ghidra-out/JL_upgradeUtility/` 715 fns, `ghidra-out/jl_firmware_upgrade/` 1300 fns),
`upgradWoker.js` / `udiskUpgradWoker.js` worker sources.

## Two upgrade paths

### A. In-place HID upgrade (our T3CE path)
`ds.upgrade(deviceId, fwPath)` → 600 ms sleep → worker_threads
`upgradWoker.js` with `dllPath = <app>/dfu/JL_upgradeUtility_x86.dll`:

1. `JL_setSdkAndToolId(0x55aa55aa, 0x5a5a)`
2. `JL_loadFirmwareData(buf, len)` → `JL_getFirmwarePidVid`, `JL_getFirmwareDataCRC`
   (CRC16+32 reported as "crc16-crc32")
3. `JL_queryHidDevice()`: `JL_openDevice(nodeHidPathString)` → `JL_getDevicePidVid` → close
4. `JL_upgrade()`: open → `JL_setSpecialMode(0)` → `JL_upgradeDeviceByHandle(h, cb)` →
   on success `JL_resetDevice(h)` → close. Progress callback `(ret, progress, message)`.
5. App side: ret **-3** → retry with `No_Key` ufw; **-4** → "SpecialMode" retry with Key.
   Before upgrade the app sends `[15,252]` (EnterUpgradeMode) via the config channel.

**Device I/O inside the DLL** (no `JL_registerDeviceOperations` call — the worker
defines callbacks but leaves registration commented out): the DLL's builtin ops do
`CreateFileA(path, GENERIC_READ|WRITE, OPEN_EXISTING)` + ReadFile/WriteFile on the
node-hid path string (FUN_10001d20, FUN_10001e40, FUN_10001f10).
`JL_registerDeviceOperations(open, close, write, read)` exists as the callback API.

**Block protocol** (FUN_10002030, Ghidra-confirmed):
- 512-byte blocks → 10 chunks of 52 B payload (last chunk shorter)
- chunk frame = `[4A 0A, seq 1..10, chunkLen, <pad>, 52 B payload]` = 56 B
  (magic 0x0A4A LE, seq<10 → len 0x34)
- write op called with the 56-B frame; optional write-then-read verify (FUN_10002160)
- JS callback wraps: `[0F, 00 00 3C F0 00 00 00] + 56 B` → 64-B HID report 0x0F
- reads: `readSync()`, take last `length` bytes
- Open/verify loop FUN_10005bc0: send 0x200 block, read back, compare, ≤5 inner
  retries, ≤3 outer rounds; errors -7 (alloc), -0x14 (verify), -8 (invalid handle)

### B. UDISK / UBOOT upgrade
Device reboots into UBOOT **USB mass storage** (desc sniff "BR23UBOOT"/"BR27UBOOT",
ret -2 → UBOOT-present detection in `Nm.getGamepadDiskType`).
Worker `udiskUpgradWoker.js` loads `dfu/jl_firmware_upgrade_x86.dll` via ffi-napi:
`JL_loadUfwData`, `JL_getUfwCrc`, `JL_getUfwPidVid`, `JL_queryDevicePidVid`,
`JL_queryDeviceDesc` (uDiskDfuUtil.ts / udiskDllWarpper.ts).

Ghidra (jl_firmware_upgrade_x86.dll, PDB-referenced, 1300 fns decompiled):
- `JL_upgradeDeviceByPath(path, a, b, progressCb)` spawns an internal thread
  (CreateThread + events) and pumps the callback.
- Device I/O: `CreateFile` + **DeviceIoControl**:
  - `0x2D1400` — FILE_DEVICE_HID (0x2D) custom buffered IOCTL, 12-B cmd / 80-B reply
  - `0x4D014` — 80-B bidirectional transfer IOCTL
  - plus volume CreateFile paths for the UBOOT mass-storage case
- Exports also: `JL_setDualUbootEnabled`, `JL_setDualBackupBurning`,
  `JL_setPcModeWaitTime`, `JL_setResetWaitTime`, `JL_queryDeviceConfigEOffset*`,
  `JL_addPcModeName` (Windows PC-mode name trick)
- ADVAPI `CryptGenRandom` imported (key/CRC derivation inputs)

## .ufw container format (observed)
- `GS_T3CE_V233_Key.ufw` = 2,085,824 B. First 16 B differ per-file/per-colorway
  ("Key" vs "No_Key" pair); **bytes ≥0x20 identical across models/colorways**
  (shared obfuscated image). Header obfuscated → parsed by `JL_loadUfwData`
  inside the DLL. Step 10: extract header parse (FUN at JL_loadUfwData →
  0x100053f0 callees) + CRC checks before first real flash.
- Packages live in `resources/dfu/packages/` (68 MB, ~40 .ufw incl. per-colorway).

## Dongle "UniAPI" (sapjoyuniapis_*.dll — T4N2/T3Pro-class dongles, not T3CE)
- 52 `SAPJoyUniDevice_*` exports: Get/SetConfigPage, stick/DPad/trigger params,
  macros, RGB HSV, vibration, gyro calibration, BT pair info/link key,
  `SAPJoyUni_UpdateFirmware`, `SAPJoyUni_Create/Release`.
- Imports: HID.DLL (HidD_*, HidP_*), SETUPAPI (enumeration), ADVAPI registry
  (BT pair persistence), USER32 message-window thread.

## Other natives
- `mod_t3xs.dll` — T3XS updater, imports WS2_32 (sockets) — not our path
- `XInputUtil_x86.dll` — XInput1_4 test/vibration helper — not our path
- `sapjoyuniapis_run.exe` — standalone runner for the UniAPI DLL

## JieLi device-protocol deep dive (step 10, complete extraction)

### Transport framing (both directions)
- 512-byte blocks → 10 chunks: `[4A 0A, seq 1..10, chunkLen (0x34 while seq<10,
  else remainder)] + 52 B payload` = 56 B per device write.
- JS callback wraps in `[0F 00 00 3C F0 00 00 00] + 56 B` → HID report 0x0F.
- Response: same 4A 0A framing (magic 'J'…'L' end frame), assembled to 512 B.

### JSUD block format (after unscramble)
```
[0..3]   "JSUD" (0x4455534A LE)
[4..5]   crc16(bytes[6..15])
[6..7]   1
[8..9]   OPCODE (LE word)   [10..11] ARG (LE word)
[12..13] sub-opcode/flags   [12..15] timestamp ms
[8..9]   on replies: crc16 over ARG-length bytes from [8..]
```
Response sanity (FUN_10002910): "JSUD" + crc16([6..15])==[4..5] + [6..7]==1 +
crc16([8..8+len])==[8..9].

### Opcodes
| Op | Meaning | Args / reply |
|---|---|---|
| 0xC0 | session challenge | arg=SDK id (0x55aa55aa), **16 random bytes @24** |
| 0xC1 | device info | reply: device-table id, **32-byte section KEY @24 scrambled w/ 0xFFFF**, section directory (0x20-byte entries, names e.g. "app_dir_head", 0xFFFF-scrambled) |
| 0xC2 | upgrade result | result code @20, crc16 @24, msg len @26, msg @28 |
| 0xC3 | flash write | arg=offset word; byte12 = block class (1=0x100, 2=0x1000, 3=0x10000); CRC-verify loop ≤5 |
| 0xC5 | CRC read | arg=offset, [12..13]=len; reply crc16 @24 |
| 0xCA | reset | + Sleep(500), close/reopen |
| 0xCB | set write target | arg=region offset, [12..13]=len |

### Keystream cipher (FUN_100015d0, symmetric)
```
state = key16
for each byte b:
  b1 = state >> 8;  b3 = b1 >> 7
  m  = ((((b3 << 4) ^ state) * 2) | b3) & 0xff
  out ^= m
  state = (((((b3 << 3) ^ b1) * 2) | (state >> 7)) & 0xff) << 8 | m
```
- Initial key 0x1011 (.data); lo16 ← tool id 0x5a5a (JL_setSdkAndToolId(0x55aa55aa, 0x5a5a))
- After 0xC0 reply: **key16 = crc16(resp[28..44)) ⊕ crc16(challenge[24..40))**
  (resp[16..20]==1, resp[24..28]==SDK word)
- Device-info embedded KEY: scrambled with fixed 0xFFFF

### CRC16 (FUN_10001440, disasm-verified)
Nibble-table CRC-16, poly **0x1021**, init **0x0000**, no reflection/xorout
(XMODEM-class). Table roots 0x10210000…0xf1efe1ce. Hardware cross-check
pending (compare vs op-0xC5 replies in any future rehearsal).

### Upgrade flow (FUN_10007290)
1. 0xC0 challenge → key exchange
2. 0xC1 device info → device-table match + section KEY + directory
3. Section bookkeeping (FUN_10004800; classes 0x100/0x1000/0x10000;
   DAT_100213d8 device type 0/1/0x10 selects banks)
4. CRC gate per section (0xC5 vs crc16; erased = crc16(0xFF×len))
5. 0xCB target → 0xC3 writes → 0xC5 verify ≤5
6. Section KEY write (32 B)
7. 0xCA reset → close → Sleep(1000) → reopen ×5 (2 s) → verify loop
8. 0xC2 result → 100%. Errors: -4 mismatch (app "SpecialMode" Key/No_Key retry),
   -0x10 verify fail, -8 bad handle.

### Removal decision (step 10 outcome)
User call: **no firmware updates on the Linux repack** (bricking risk, no need).
Anchor-verified kills in `patches/apply-patches.mjs`:
- `getDfuPackage` → `return null` (UI never offers an update)
- `handleDFU` IPC → no-op
- T3CE `reqQuickUpdate`/`reqQuickUpdateWithPrompt` → log-only (the
  `[15,23,85,136]` enter-upgrade command never reaches the device)
- `jl_firmware_upgrade_x86.dll` load fails in the app's own try/catch (log-only)
- Worker backslash-path patches retained for completeness.
Reimplementation recipe if ever needed: this document +
`ghidra-out/{JL_upgradeUtility,jl_firmware_upgrade}/functions/*.c` (715+1300 fns).
