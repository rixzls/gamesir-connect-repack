# GameSir Connect 1.14.5 — Structural Map (our RE evidence)

## Provenance
- Installer: `GameSir Connect Setup 1.14.5.exe` (144,813,640 B)
  - SHA-512: `dafaedf314ba9d3d5d9a32ed353a8038ebf9cf39fb51dbfbdab01eaac836977f8ba1785e919d16256755abccc59ef05358e81cf37cd2fc8b86a0a63865477c24`
- NSIS SFX (electron-builder) → `$PLUGINSDIR/app-32.7z` → `payload/` (1094 files)
  - Full manifest: `../SHA512SUMS.txt`
- Runtime: **Electron 13.6.9 / Chrome 91** (string in `GameSir Connect.exe`)
- `resources/app.asar` (108 MB) → extracted to `../appsrc/`
- `resources/dfu/` — firmware logic ships as **plaintext TS/JS** + vendor DLLs
- Updater: generic provider `https://pc-connect-update.gamesir-cdn.com/latest.yml`
  (also `resources/app-update.yml` → `gamesir.release.szhjc-tech.com`); registry
  install-mode probe via `reg.exe query HKLM|HKCU\Software\{GUID-ns-uuid}`.

## App architecture
- `package.json`: `gamesir_connect` v1.14.5, main = `dist/electron/main.js`
- **No preload script.** Window: `nodeIntegration:true, contextIsolation:false,
  webSecurity:false`, custom `app://bundle/` protocol (buffer, path-traversal-checked).
  Renderer = full Node access. Vue 2 + Vuex + vuex-electron.
- `dist/electron/main.js` — single 842 KB webpack bundle, **not minified**
  (1-char locals, full property names). `dist/electron/renderer.js` — 4.9 MB Vue bundle.

## IPC surface (ipcMain)
- handle: `resetProfileWithResult`
- on: `changeProfileIndex`, `changeProfileName`, `checkAppUpdate`, `commonReq`,
  `DFU`, `doHeartbeat`, `downloadAndInstallAppUpdate`, `idenfity`, `openDevTool`,
  `openLink`, `openLogFolder`, `pauseHeartbeat`, `resumeHeartbeat`, `quit`,
  `reqSyncLED`, `reqToCalibrate`, `requestAppUpdateState`, `resetProfile`,
  `saveProfile`, `setCalibrationState`, `setKeyProfile`, `setLightStatus`,
  `setProfileByProperty`, `tryReset`, `uploadLogs`, `vibration`, `window-close`,
  `window-maximize`, `window-minimize`
- Renderer→main events are string-keyed per device: `G(channel, path)`.
- internal event bus `Do` names (recvdata, heartBeat, reqDfu, onDfuProgressChanged, …) fully extracted.

## Device layer
- Vendor **0x3537 (13623)** = GameSir. Model table `am` (17 entries incl. dongles):
  C2, G7ProCE, G7se, K2_8K, N2S, T3CE, T3Lite, T3Pro, T3XS, T4N2 + dongle variants.
- Each model: `Modes[] {Mode:Wired|Wireless, ConfigModeVid, ConfigModePid, UsagePage,
  GamepadUsagePage, DeviceTypeId, HandleByDll}`, `Proxy` class factory, `PackedFirmware`.
- **Our live device: 3537:103d (4157)** → `N_ = Model:"T3CE", ProductName:"Tarantula CE"`,
  wired mode, `UsagePage:65520 (0xFFF0)`, `GamepadUsagePage:-1`, Proxy = `class T_`.
  Firmware: `packages/GS_T3CE_V233_Key.ufw` v2.3.3. Alt legacy PID 2317 (0x090D).
- Enumeration: `usb-detection` (add/remove) + node-hid `devices()` polled via
  `xi()` diff against `isSupportedDevice` (VID/PID/UsagePage match) →
  `loadProfile(device)` → per-model Proxy.

## HID transport (`class T_` + writer module + `class D_/node-hid r(21)`)
- Config channel = **node-hid on the vendor interface** (`new HID(path)`,
  `.write(bytes)`, `.on("data")`).
- Output frame: `[0x0F, opcode, ...]` (64-byte reports on Windows).
- Input frames: opcode at byte[1]; gamepad state frames carry report id 18 in byte[0].
- Writer: per-device ack queue, pumped every **20 ms**; ack timeout **200 ms**,
  max **10 resends**; heartbeat `[15,242,0]` every **1 s** while focused.
- Two device handles: config (`ko[]`) and gamepad-input (`Mo[]`, report 18).

## Protocol opcodes (decoder `Jf`, table `Vf`/`Hf`) — see PROTOCOL.md
1 EnterProfileConfig · 2 ExitProfileConfig · 3 WriteProfile · 4 ReadProfile ·
5 ReadProfileAck · 6 Ack (AckWithBusy when byte[2]==1) · 7 SwitchProfile ·
8 WriteProfileToEEPRom · 9 ReadFirmwareVersion · 10 ReadFirmwareVersionAck ·
11 ReadCurrentProfile · 12 ReadCurrentProfileAck · 13 ReadRGB · 14 ReadRGBAck ·
15 ProfileChanged · 16 RefreshProfile · 17 RefreshProfileAck · 18 WriteEEPRom ·
19 WriteEEPRomAck · 20 ReadEEPRom · 21 ReadEEPRomAck · 22 SetMacroStatus ·
32 Vibration · 224 UsbModeChanged · 227 SetStickCenterAck · 240 Download ·
241 DownloadAck · 242 HeartBeat · 243 ReadKeyStatus · 244 ReadKeyStatusAck ·
252 RequestToUpgrade · 253 SetCalibrationState

## Firmware / DFU (`resources/dfu/` — source ships in the clear)
- `upgradWoker.js` / `udiskUpgradWoker.js` (worker_threads) wrap vendor DLLs:
  - `jl_firmware_upgrade_x86.dll` (JieLi, loaded via **ffi-napi**: `JL_loadUfwData`,
    `JL_getUfwCrc`, `JL_getUfwPidVid`, `JL_queryDevicePidVid`, `JL_queryDeviceDesc`)
  - `JL_upgradeUtility_x86.dll` / `.dylib`
  - `sapjoyuniapis_x86_v1.0.11/15/16.dll`, `sapjoyuniapis_t4n2_x86_v2604*.dll`
    (dongle "UniAPI" DFU; name resolved as `jl_firmware_upgrade_x86` const `as`)
  - `mod_t3xs.dll`, `XInputUtil_x86.dll` (+ bundled `XInput1_4.dll`)
- Flow: `ds.upgrade(deviceId, fwPath)` → status callbacks; `-3` ret → retry with
  `No_Key` ufw; `-4` → "SpecialMode" update. UDISK flow: worker thread + DLL,
  device reboots to UBOOT mass storage (`BR23UBOOT`/`BR27UBOOT` desc sniff).
- `gs_pc3.h` — C header for the PC-side upgrade API (in the clear).

## Native module inventory (appsrc/node_modules + app.asar.unpacked; REA graph-confirmed)
- **node-hid 2.2.0** — config/gamepad I/O; node-gyp-build layout,
  only `bin/win32-ia32-89/node-hid.node` + `build/Release/HID.node` → **no Linux
  binary; must build for Electron 13 (ABI 89), linux-x64**
- **usb-detection 4.14.2** — add/remove monitor; same layout, win32-ia32-89 only
- **ffi-napi 3.1.0** — DLL calls (DFU); ships win32 AND **linux-x64/arm64 N-API
  prebuilds** in `prebuilds/` (node-built; runtime libffi on Linux TBD)
- **ref-napi / ref-struct / ref-array / ref-union** — ship linux-x64 prebuilds
  incl. `electron.napi.node` ✓
- **iconv** — win32-ia32-89 only → JS shim (iconv-lite via `encoding` dep)
- **bindings/node-gyp-build** — loader convention `bin/<plat>-<arch>-<abi>`
- electron-updater (NSIS), aliyun-sdk (OSS fw packages), electron-log,
  nodejs-file-downloader, vue2 stack.
- No koffi in this version (koffi appears only in newer builds' inventories).

## Live Linux device state (observed 2026-12)
- `3537:103d` bcdDevice 2.42, serial `3331360E0086XXXX`, bus 3 dev 2 (3-3)
- intf 0: class ff subclass 5d proto 1 — EP2 IN/OUT interrupt 32 B — **config channel**
  (report descriptor present: `24 82 14 …`); currently stolen by **xpad** driver
- intf 1: class 03 (HID) gamepad → hid-generic → **hidraw0**
- Linux implication: need xpad bind suppressed (or module param) so intf 0 exposes
  a hidraw node for node-hid, matching Windows layout.

## Windows-only surface (first pass → step 6 audit)
- `reg.exe query` (updater install-mode probe)
- `icon.png` path via backslashes: `__dirname+"\\assets\\icon.png"`
- `process.execPath`-relative updater logic; NSIS `quitAndInstall`
- ffi-napi → *.dll (DFU); usb-detection (WM_DEVICECHANGE)
- node-hid windows backend; `XInput1_4.dll`, `sapjoyuniapis_*.dll`
- fonts dir (TTF), supabase log upload, aliyun OSS downloads
- `co.isMacOS()` branch exists (macOS partially supported!)