# GameSir Connect 1.14.5 — HID Protocol Notes (our RE, draft v0.2)

Scope: T3CE / Tarantula-class devices, config PID **3537:103d (4157)** wired
(legacy 0x090D), UsagePage filter **0xFFF0 (65520)**. All facts recovered from
`appsrc/dist/electron/main.js` bundle (symbol names in parens).

## Framing (confirmed by live report descriptor, hidraw0, 2026-12-17)
- Report descriptor of intf 1 (233 B) declares:
  - ID **0x02** input (consumer-page vendor buttons, 8×1b + 3×8b)
  - ID **0x03** input (keyboard: 8 keys + modifiers)
  - ID **0x09** input (mouse: 5 btn, X/Y 16b, wheel)
  - Vendor collection `06 F0 FF 09 40` (**usage page 0xFFF0**, usage 0x40):
    - ID **0x10 (16)** input 63 B (vendor)
    - ID **0x12 (18)** input 63 B ← `GamepadKeyStateReportId` = 18 ✓
    - ID **0x0F (15)** output 63 B ← config command channel ✓
- **Out** (config, node-hid write): `[0x0F, opcode, …]` = report 15 + 63 B payload.
- **In**: same endpoint multiplexes config acks and gamepad frames; gamepad frames
  have byte[0]==18; config acks handled via `zf()`/`Jf()` reading byte[1].
- Intf 0 (class ff, subclass 5d) carries a 16 B pseudo-HID class descriptor
  (`21 10 01 01 24 82 14 …`) and 32 B interrupt EPs — legacy/alternate config
  path; EP OUT bInterval 8. **Config I/O rides intf 1 on Linux** (xpad stealing
  intf 0 is therefore harmless).
- Profile numbers: 1–4 user, **5 = Shift**, **32 = Light**.
- Sizes (`Uf.Values`): profile 1935 B (`EveryPacketLength`), light profile 102 B,
  chunk 58 B (`EveryOutPacketLength`), macro steps ≤32, name 32 B.

## Commands (builder symbol → frame)
| Cmd | Frame | Notes |
|---|---|---|
| HeartBeat | `[15,242,e=0]` | every 1 s while focused |
| ReadFirmwareVersion | `[15,9]` (`$f`) | ack op 10 → version bytes (8 B packet) |
| ReadCurrentProfile | `[15,11]` (`Qf`) | ack op 12, byte[2]=active num |
| SwitchProfile | `[15,7,num]` (`jf`) | "Shift"→5 |
| ReadProfile chunk | `[15,4,num,offHi,offLo,len]` (`qf`) | len 58 (102 light) |
| WriteProfile chunk | `[15,3,num,offHi,offLo,len,data…]` (64 B) | T3CE overrides in-class |
| RefreshProfile chunk | `[15,16,num,offHi,offLo,len]` (`n_`) | device-initiated profile change |
| Vibration | `[15,32,102,85,left,right]` (`t_`) | stop: same with 0,0 after duration |
| ReadRGB | `[15,13]` (`e_`) | ack op 14 |
| SetLightStatus (anim) | `[15,13,playing,frameIndex]` (`r_`) | |
| SetMacroStatus | `[15,22,btn,record]` | btn: FL1=1, FR1=2 |
| QuickUpdate (enter fw) | `[15,23,85,136]` (`i_`) | |
| EnterUpgradeMode | `[15,252]` (`getEnterUpgradeModeCommand`) | |
| SetCalibrationState | `[15,253,state]` | |
| Calibrate | `[15,254,calType,mask]` | mask bits: LS0 RS1 LT2 RT3 Sensor4 |
| SetStickCenter | `a_(side,dir,32)` + writeWithAck | ack op 227 |
| ReadDeviceInfo | `[15,4,e,3,157,7]` | |
| SetDeviceId | `[15,3,e,3,158,6]+ascii` | |

## Ack / queue semantics (writer module)
- Pump 20 ms; per-device queue; send → wait Ack (op 6); `Ack` with byte[2]==1 →
  **AckWithBusy** (stay queued); timeout 200 ms → resend, cap 10 → fail.
- `ReadProfileAck` is "complete" when `byte[2]==1 && e[6..8]=={0,40,5}` → ReadAudioAck,
  or when `256*e[3]+e[4]+e[5] == profileSize` → ReadProfileComplete.

## Profile read flow (loadProfile)
1. `Uo.addDevice(path)` (open node-hid, first heartbeat)
2. ReadProfile chunks for profiles 1,2,3,4,5(Shift),32(Light) — 58 B chunks
3. `writeWithAck([15,9])` (fw version), `writeWithAck([15,11])` (current profile)
4. Reassemble 1935 B/profile → `p_.fromBytes` model; device then pushes
   ProfileChanged (op 15) → app replies with RefreshProfile chunks (op 16) →
   RefreshProfileAck (op 17) merges 256-row pages.

## Profile write flow (T3CE.writeProfile)
- Model → bytes (`p_.fromModel`), diff vs cached record, send only diff range:
  chunks `[15,3,num,offHi,offLo,len,data]`, each writeWithAck.

## Gamepad-state frame (report 18), bytes [25..51] after report id:
- calMode, calStatus, —, chargeState, batteryLevel, macroRecordState(+key w/ bit0
  inverted: `s!=0 → recordKey`), ConfigIndex, then 6 RGB triplets:
  Panel1..Panel5, Home (`{R,G,B}` each) → reqGetRgbStateAck payload.
- Extra option bits at slice(53,64)/[50..54]: FL1, FR1, M, Ext1..Ext7,
  LeftTrigger, RightTrigger (raw button/options decode via `Qr`+`Ff` keymap).

## Device matching (app side)
- `isSupportedDevice`: VID/PID in mode table AND (UsagePage==0xFFFF OR matches
  interface usage page) AND not HandleByDll-only. T3CE 4157: UsagePage 0xFFF0.
- Gamepad frames (report 18) come over the *second* interface (HID class 03),
  deduped by unique id; config frames over vendor interface.

## Firmware update (device side, pre-DFU)
- App enters upgrade mode via `[15,252]` (and/or QuickUpdate `[15,23,85,136]`),
  `ds.upgrade()` in worker thread with `jl_firmware_upgrade_x86.dll` (JieLi) or
  sapjoyuniapis DLLs (dongle). `.ufw` format + KEY/CRC handling in
  `resources/dfu/*.ts` (source in clear). ret -3 → No_Key retry, -4 → SpecialMode.

## TODO (validate on hardware, step 9)
- [x] Report ids 0x0F/0x12 + usage page 0xFFF0 confirmed via hidraw0 descriptor
- [ ] Op 9 fw version reply format vs `p_.resolveFwVersion`
- [ ] Op 12 current-profile ack on our unit
- [ ] Profile size 1935 confirmed by full read on our device
- [ ] Config ack report id (which input ID carries acks)
- [ ] Vibration/RGB write-and-revert diffs
---

## Addendum (steps 9–11 findings)

- **Config acks** arrive as HID report **0x10** (not 0x0F); 0x0F is out-only.
  Gamepad state streams as report **0x12** (~160 Hz observed).
- **Profile-commit re-enumeration**: writing a profile that changes
  config-mode-visible properties makes the device re-enumerate on USB
  (hidraw node renames, e.g. hidraw0 → hidraw12). The app must re-admit the
  device from a *libusb-shaped* add event; node-hid collection entries are
  rejected by `isSupportedDevice()` (see SOLUTION.md #2).
- **fwVersion 2.42** read as `"242"` (utf8 of ack bytes [4..9)).
- **DFU commands** `[15,23,85,136]` (reqQuickUpdate) / `[15,23,85,137]`
  (withPrompt) are now guarded in the T3CE proxy and never reach the device;
  `handleDFU` IPC is a no-op. Full JieLi protocol: FIRMWARE.md.
- **Renderer contract**: the connected-device object always carries
  `dfuPackageInfo` (object, never null on this path) — the Devices page
  dereferences `.mustUpdateFirst` in its `profile` getter and on click-nav.
