#!/usr/bin/env node
/**
 * GameSir Connect 1.14.5 → Linux repackager (step 7 of our RE port).
 *
 * All patches are anchor-verified: every replacement fails hard if the exact
 * anchor string is not found exactly the asserted number of times, so drift
 * in a re-downloaded installer can never pass silently.
 *
 * Usage: node patches/apply-patches.mjs --root "<project root>"
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const root = path.resolve(args[args.indexOf('--root') + 1] ?? '.');

const ROOT = root;
const P = (...p) => path.join(ROOT, ...p);
const PAYLOAD = P('payload');
const APPSRC = P('appsrc');               // pristine extraction (work source)
const BUILD = P('build');
const LINUX = P('linux');

// Version-aware anchors: 1.14.5 (unminified main.js) vs 1.17.7 (minified,
// G(Do.x)→(0,L.getEName)(L.eType.x), locals renamed). V_() picks per version.
const VER = JSON.parse(fs.readFileSync(path.join(APPSRC, 'package.json'), 'utf8')).version;
const V17 = VER.startsWith('1.17');
const V_ = (a, b) => (V17 ? b : a);
console.log(`== app source: GameSir Connect ${VER}${V17 ? ' (minified — migration anchors)' : ''} ==`);

let patchCount = 0;
const drifts = [];
const COLLECT = !!process.env.GS_COLLECT_DRIFTS; // migration mode: report all drifts, patch the rest
function log(m) { console.log(`  [patch] ${m}`); }

/** Replace exactly `count` occurrences of anchor; hard-fail otherwise. */
function patchText(file, anchor, replacement, count = 1) {
  const src = fs.readFileSync(file, 'utf8');
  let n = 0, i = 0;
  while ((i = src.indexOf(anchor, i)) !== -1) { n++; i += anchor.length; }
  if (n !== count) {
    if (COLLECT) {
      drifts.push({ file: path.relative(ROOT, file), expect: count, found: n, anchor });
      console.log(`  [DRIFT] expected ${count}, found ${n} :: ${JSON.stringify(anchor.slice(0, 90))}…`);
      return;
    }
    throw new Error(`ANCHOR DRIFT in ${file}: expected ${count} occurrence(s), found ${n}\n  anchor: ${JSON.stringify(anchor.slice(0, 120))}…`);
  }
  fs.writeFileSync(file, src.split(anchor).join(replacement));
  patchCount++;
  log(`OK ${path.relative(ROOT, file)} (${n}×)`);
}

/** Soft patch: apply only if `count` occurrences found; else skip with a log.
 *  For anchors that upstream may have removed/absorbed between releases. */
function patchTextSoft(file, anchor, replacement, count = 1, label = '') {
  const src = fs.readFileSync(file, 'utf8');
  let n = 0, i = 0;
  while ((i = src.indexOf(anchor, i)) !== -1) { n++; i += anchor.length; }
  if (n !== count) { log(`SKIP (soft) ${label || anchor.slice(0, 60)}… — found ${n}, expected ${count}`); return false; }
  fs.writeFileSync(file, src.split(anchor).join(replacement));
  patchCount++;
  log(`OK ${label || 'soft patch'} (${n}×)`);
  return true;
}

function copyDir(src, dst) { fs.cpSync(fs.realpathSync(src), dst, { recursive: true }); }
process.on('exit', () => {
  if (COLLECT && drifts.length) {
    fs.writeSync(2, `\n== DRIFT REPORT: ${drifts.length} dead anchor(s) ==\n`);
    drifts.forEach((d, i) => fs.writeSync(2, `\n#${i + 1} [${d.file}] expected ${d.expect}, found ${d.find ?? d.found}\n  ${JSON.stringify(d.anchor.slice(0, 200))}\n`));
  }
});

// ---------------------------------------------------------------- runtime ----
console.log('== Electron 13.6.9 runtime ==');
const zip = P('build', 'electron-v13.6.9-linux-x64.zip');
const sums = fs.readFileSync(P('build', 'SHASUMS256.txt'), 'utf8');
const line = sums.split('\n').find(l => l.includes('electron-v13.6.9-linux-x64.zip'));
if (!line) throw new Error('SHASUMS256.txt missing entry');
const expect = line.trim().split(/\s+/)[0];
const actual = createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
if (actual !== expect) throw new Error(`Electron zip sha256 mismatch:\n  want ${expect}\n  got  ${actual}`);
log(`electron zip sha256 OK (${actual.slice(0, 16)}…)`);

fs.rmSync(LINUX, { recursive: true, force: true });
copyDir(P('build', 'electron13'), LINUX);
fs.renameSync(P('linux', 'electron'), P('linux', 'gamesir'));
fs.chmodSync(P('linux', 'gamesir'), 0o755);
if (fs.existsSync(P('linux', 'chrome-sandbox'))) fs.chmodSync(P('linux', 'chrome-sandbox'), 0o4755);
log('runtime assembled, binary renamed to gamesir');

// ------------------------------------------------------------- resources ----
console.log('== resources/ ==');
// Source chain: pristine payload (full pipeline) → frozen clean copy from the
// last good build (standalone patch runs after payload/ was cleaned up).
const RES_SRC = fs.existsSync(P('payload', 'resources'))
  ? P('payload', 'resources')
  : P('build', 'resources-src');
if (!fs.existsSync(RES_SRC)) throw new Error('no resources source: run build.sh (or restore build/resources-src)');
copyDir(RES_SRC, P('linux', 'resources'));
log('resources copied from ' + path.relative(ROOT, RES_SRC));

// ------------------------------------------------- working copy of appsrc ----
const SRC = P('build', 'appsrc-patched');
console.log('== app source patches ==');
fs.rmSync(SRC, { recursive: true, force: true });
copyDir(APPSRC, SRC);

// P1: window icon — Windows backslash path into a dir that isn't shipped.
//     1.14.5 has it; 1.17.7 dropped the icon: option upstream → soft.
patchTextSoft(P('build', 'appsrc-patched', 'dist', 'electron', 'main.js'),
  'icon:__dirname+"\\\\assets\\\\icon.png",',
  '', 1, 'P1 window icon removal');

// P2: disable auto-update check loop (Linux repack: NSIS quitAndInstall is moot)
//     1.17.7 minifies the electron import local (oa→y); anchor on the stable tail.
patchTextSoft(P('build', 'appsrc-patched', 'dist', 'electron', 'main.js'),
  '.app.isPackaged?(this.checkForUpdates(),void(this.checkTimer=setInterval((function(){e.checkForUpdates()}),288e5)))',
  '.app.isPackaged&&!1===globalThis.__GAMESIR_LINUX_REPACK?(this.checkForUpdates(),void(this.checkTimer=setInterval((function(){e.checkForUpdates()}),288e5)))', 1, 'P2 updater gate');

// P3: ref-wchar-napi → pure-JS Iconv shim (iconv native is win32-only;
//     its only consumer in the app is ref-wchar-napi itself).
//     1.17.7 ships iconv-shim.js upstream → soft.
{
  const f = P('build', 'appsrc-patched', 'node_modules', 'ref-wchar-napi', 'index.js');
  if (patchTextSoft(f, "var Iconv = require('iconv').Iconv;",
                    "var Iconv = require('./iconv-shim.js').Iconv;", 1, 'P3 ref-wchar iconv')) {
    fs.copyFileSync(P('patches', 'ref-wchar-shim.js'),
                    P('build', 'appsrc-patched', 'node_modules', 'ref-wchar-napi', 'iconv-shim.js'));
    log('ref-wchar-napi iconv shim installed');
  } else {
    log('ref-wchar-napi iconv shim already upstream (1.17.7)');
  }
}

// P4: usb-detection — official electron-v89 prebuild has a V8 ABI mismatch
//     against this Electron 13.6.9 (undefined v8::FunctionTemplate::New…hhh).
//     Replace index.js with our node-hid poll-and-diff shim that preserves
//     the exact API/event surface the app consumes; native still preferred
//     when loadable. detection.node on disk stays untouched (win file;
//     dlopen failure is caught and falls through to the shim).
{
  const dst = P('build', 'appsrc-patched', 'node_modules', 'usb-detection', 'index.js');
  patchText(dst, "var detection = require('bindings')('detection.node');",
                 "var detection = require('bindings')('detection.node'); // ANCHOR-MOVED");
  fs.copyFileSync(P('patches', 'usb-detection-shim.js'), dst);
  patchCount++;
  log('usb-detection index.js → node-hid polling shim');
}

// P5: every win32 build/Release binary that node-gyp-build resolves FIRST
//     (before prebuilds/) must become the module's own linux-x64 N-API
//     prebuild — applied in appsrc-patched BEFORE pack so packed bytes and
//     unpacked-dir bytes are both linux.
{
  const ffiDir = P('build', 'appsrc-patched', 'node_modules', 'ffi-napi');
  fs.mkdirSync(path.join(ffiDir, 'build', 'Release'), { recursive: true }); // 1.17.7 ships no win32 build/
  fs.copyFileSync(path.join(ffiDir, 'prebuilds', 'linux-x64', 'node.napi.uv1.node'),
                  path.join(ffiDir, 'build', 'Release', 'ffi_bindings.node'));
  patchCount++;
  log('ffi-napi build/Release/ffi_bindings.node ← linux-x64 prebuild (pre-pack)');
  const refNapis = execFileSync('find', [P('build', 'appsrc-patched', 'node_modules'), '-type', 'd', '-name', 'ref-napi']).toString().trim().split('\n').filter(Boolean);
  for (const dir of refNapis) {
    const dst = path.join(dir, 'build', 'Release', 'binding.node');
    const src = path.join(dir, 'prebuilds', 'linux-x64', 'node.napi.node');
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      patchCount++;
      log(`ref-napi binding.node ← linux prebuild (${path.relative(P('build', 'appsrc-patched'), dir)})`);
    }
  }
}

// P6: node-hid — loader prefers HID_hidraw.node on linux. The payload ships
//     only the win HID.node; add BOTH linux builds into appsrc-patched BEFORE
//     pack so the asar header knows about them (post-pack unpacked-dir files
//     are invisible through asar paths otherwise).
{
  const dst = P('build', 'appsrc-patched', 'node_modules', 'node-hid', 'build', 'Release');
  for (const f of ['HID.node', 'HID_hidraw.node']) {
    fs.copyFileSync(P('build', 'prebuilds', 'node-hid', 'build', 'Release', f), path.join(dst, f));
  }
  patchCount += 2;
  log('node-hid HID.node + HID_hidraw.node → linux builds (pre-pack)');
}

// ------------------------------------------- hid error + quit-race guards ----
// A) node-hid emits 'error' on the HID instance when a read fails after
//    removeDeviceById/destroy (expected EIO on re-enumeration); with no
//    listener EventEmitter rethrows → uncaughtException "could not read from
//    HID device" (4× in logs even after the shim fix). Attach no-op error
//    listeners at every long-lived construction site.
// B) Quit race (1× every session): window closes first, then
//    lm.on(Do.destroy) → proxy.destroy() → onDfuProgressChanged →
//    windowManager.sendMessage → webContents.send on destroyed window
//    → unhandledRejection "Object has been destroyed". Guard isDestroyed().
{
  const MJ = P('build', 'appsrc-patched', 'dist', 'electron', 'main.js');
  // A1: addDevice config branch — 1.17.7 ships its own on("error") listener
  //     upstream ("HID gamepad handle error"), so soft-skip when already fixed.
  patchTextSoft(MJ,
    'r.on("data",t=>{No.emit(G(Do.recvdata,e.path),t)}),t?t.hidDevice=r:Mo.push({path:e.path,hidDevice:r})',
    'r.on("data",t=>{No.emit(G(Do.recvdata,e.path),t)}),r.on("error",()=>{}),t?t.hidDevice=r:Mo.push({path:e.path,hidDevice:r})', 1, 'A1 addDevice config error-listener');
  // A2: addDevice gamepad branch
  patchTextSoft(MJ,
    't.on("data",t=>{No.emit(G(Do.recvdata,e.path),t)}),r?r.hidDevice=t:ko.push',
    't.on("data",t=>{No.emit(G(Do.recvdata,e.path),t)}),t.on("error",()=>{}),r?r.hidDevice=t:ko.push', 1, 'A2 addDevice gamepad error-listener');
  // A3: listenGamepadState in every proxy class (3 sites in 1.14.5; 2 in 1.17.7)
  patchText(MJ,
    't.on("data",e=>{this.dealProfileChanged(e)||this.dealGamepadKeyState(e)}),this.hidDevice=t',
    't.on("data",e=>{this.dealProfileChanged(e)||this.dealGamepadKeyState(e)}),t.on("error",()=>{}),this.hidDevice=t',
    V17 ? 2 : 3);
  // B: quit-race guard in windowManager.sendMessage
  patchText(MJ,
    '{key:"sendMessage",value:function(e,t){this.mainWindow&&this.mainWindow.webContents&&this.mainWindow.webContents.send(e,t)}',
    '{key:"sendMessage",value:function(e,t){this.mainWindow&&!this.mainWindow.isDestroyed()&&this.mainWindow.webContents&&this.mainWindow.webContents.send(e,t)}');
  // C: DFU facade never initialized (no PE DLL on Linux) → skip tryToDoUpgrade
  //    entirely; kills 7 caught-error log lines per device add.
  //    1.17.7: Ci→module-local `a` (memoized wrapper), facade local `h.default`.
  patchText(MJ,
    V_('async function Ci(e=!1,t=0){0<t&&km.debug(',
        'async function a(e=!1,t=0){if(S)return S;'),
    V_('async function Ci(e=!1,t=0){if("function"!=typeof Nm.JL_loadUfwData)return;0<t&&km.debug(',
        'async function a(e=!1,t=0){if(S)return S;if("function"!=typeof h.default.JL_loadUfwData)return;'));
  // D: declare the repack flag at file head (the updater gate only worked by
  //    accident: !1===undefined → false). Now real guards can key off it.
  {
    const head = 'globalThis.__GAMESIR_LINUX_REPACK=!0;';
    let src = fs.readFileSync(MJ, 'utf8');
    if (!src.startsWith(head)) { fs.writeFileSync(MJ, head + src); patchCount++; }
  }
  // D1: xInput DLL wrapper (XInputUtil_x86.dll, win32-only) init noise
  patchText(MJ,
    'catch(r){l.error(`xInputUtilDllWarpper init error, ${e}, exits: ${t}`,r)}',
    'catch(r){globalThis.__GAMESIR_LINUX_REPACK||l.error(`xInputUtilDllWarpper init error, ${e}, exits: ${t}`,r)}');
  // D2: uDisk DFU init (PE DLL, removed) — skip entirely on repack.
  //     1.17.7: Fm folded into a module object literal as init:.
  patchText(MJ,
    V_('var Fm=function(){try{const e=Fi(ds.DllName);',
        'init:function(){try{const e=u(y.default.DllName);'),
    V_('var Fm=function(){try{if(globalThis.__GAMESIR_LINUX_REPACK)return;const e=Fi(ds.DllName);',
        'init:function(){try{if(globalThis.__GAMESIR_LINUX_REPACK)return;const e=u(y.default.DllName);'));
  // D3: delayed service init (sapjoyuniapis PE DLL) log noise (logger local ua.a→S.a)
  patchText(MJ,
    V_('catch(e){ua.a.error("Failed to initialize services:",e)}',
        'catch(e){S.a.error("Failed to initialize services:",e)}'),
    V_('catch(e){globalThis.__GAMESIR_LINUX_REPACK||ua.a.error("Failed to initialize services:",e)}',
        'catch(e){globalThis.__GAMESIR_LINUX_REPACK||S.a.error("Failed to initialize services:",e)}'));
  log('hid-error listeners (2+3 sites) + quit-race isDestroyed guard + tryToDoUpgrade DFU guard + repack flag & DLL-init noise guards');
}

// ------------------------------------------- DFU removal (user decision) ----
// Firmware updates are REMOVED from the repackaged app (no bricking risk on
// a Linux host; the JL/UDISK analysis stays as reference docs). Three
// anchor-verified guards:
{
  const MJ = P('build', 'appsrc-patched', 'dist', 'electron', 'main.js');
  // S1: single-instance lock loser must HARD-exit. Upstream calls app.quit()
  //     when the lock is lost, but quit() during window-creation is ignored
  //     (measured: second instance survived with a half-built window and
  //     its own built-in 启动失败 dialog). The lock loser has no device state
  //     yet — app.exit(0) is exact. Anchor is unique (only app.quit() site).
  patchText(MJ,
    'S.a.info("Another instance is already running, quitting..."),y.app.quit(),!1)',
    'S.a.info("Another instance is already running, quitting..."),y.app.exit(0),!1)');
  // a) package stays (renderer profile() getter derefs dfuPackageInfo.mustUpdateFirst)
  //    but update flags are forced false → update UI never fires, navigation works.
  //    1.17.7: locals o/l/s.default, minified return shape.
  patchText(MJ,
    V_('return a.hasUpdate=o,a.mustUpdateFirst=o&&Oa.hasUpdate(t,a.MinimumVersion||"0.0.1"),a}',
        'return o.mustUpdateFirst=!!o.MinimumVersion&&l&&s.default.hasUpdate(d,o.MinimumVersion),o}'),
    V_('return a.hasUpdate=!1,a.mustUpdateFirst=!1,a}',
        'return o.hasUpdate=!1,o.mustUpdateFirst=!1,o}'));
  // b) DFU IPC entry point no-ops (1.17.7: ds.→pe.a. facade, O.a logger)
  patchText(MJ,
    V_('key:"handleDFU",value:function(e){ds.updateStatusChanged(',
        'key:"handleDFU",value:function(e){pe.a.updateStatusChanged('),
    V_('key:"handleDFU",value:function(e){if(1)return ua.a.info("[linux-repack] DFU disabled"),void 0;ds.updateStatusChanged(',
        'key:"handleDFU",value:function(e){if(1)return O.a.info("[linux-repack] DFU disabled"),void 0;pe.a.updateStatusChanged('));
  // c) T3CE proxy quick-update commands ([15,23,85,136]) never reach the device.
  //    1.17.7: O_.on(G(Do.x→(0,L.getEName)(L.eType.x; T3CE locals d/o/l/m/_
  patchText(MJ,
    V_('O_.on(G(Do.reqQuickUpdate,this.path),()=>{R_.info("reqQuickUpdate",this.path),L_.default.dispatch("setIsManualUpdating",!0),Uo.writeImmediately(this.path,i_())})',
        'd.on((0,L.getEName)(L.eType.reqQuickUpdate,this.path),()=>{o.info("reqQuickUpdate",this.path),l.default.dispatch("setIsManualUpdating",!0),m.default.writeImmediately(this.path,_.default.getQuickUpdateCommand())})'),
    V_('O_.on(G(Do.reqQuickUpdate,this.path),()=>{R_.info("[linux-repack] reqQuickUpdate ignored (DFU removed)")})',
        'd.on((0,L.getEName)(L.eType.reqQuickUpdate,this.path),()=>{o.info("[linux-repack] reqQuickUpdate ignored (DFU removed)")})'));
  patchText(MJ,
    V_('O_.on(G(Do.reqQuickUpdateWithPrompt,this.path),()=>{R_.info("reqQuickUpdateWithPrompt: "+this.path),L_.default.dispatch("setIsManualUpdating",!1),Uo.writeImmediately(this.path,i_())})',
        'd.on((0,L.getEName)(L.eType.reqQuickUpdateWithPrompt,this.path),()=>{o.info("reqQuickUpdateWithPrompt: "+this.path),l.default.dispatch("setIsManualUpdating",!1),m.default.writeImmediately(this.path,_.default.getQuickUpdateCommand())})'),
    V_('O_.on(G(Do.reqQuickUpdateWithPrompt,this.path),()=>{R_.info("[linux-repack] reqQuickUpdateWithPrompt ignored (DFU removed)")})',
        'd.on((0,L.getEName)(L.eType.reqQuickUpdateWithPrompt,this.path),()=>{o.info("[linux-repack] reqQuickUpdateWithPrompt ignored (DFU removed)")})'));
  // E: hide the manual-update toolbar button (renderer renders it whenever
  //    hasPageTitle; the main-side kills already neuter its actions, this
  //    removes the affordance entirely). 1.17.7 renderer render-fn local t→e.
  patchText(P('build', 'appsrc-patched', 'dist', 'electron', 'renderer.js'),
    V_('!0===t.hasPageTitle?e("AppBtnItem",{attrs:{src:"static/icons/btns/update.svg",highlight:t.hasUpdate,tips:t.$t("FirmwareUpdate")},on:{tap:function(){t.showUpdateDialog=!0}}}):t._e()',
        '!0===e.hasPageTitle?t("AppBtnItem",{attrs:{src:"static/icons/btns/update.svg",highlight:e.hasUpdate,tips:e.$t("FirmwareUpdate")},on:{tap:function(){e.showUpdateDialog=!0}}}):e._e()'),
    V_('t._e()', 'e._e()'));
  // E2: Escape key → dialog cancel / Goback. Both versions have NO keyboard
  //    Escape handling (back = gamepad B, mouse btn3, home icon only).
  //    Escape mirrors gamepad B: open dialog → click its close-btn; no dialog
  //    → EventBus GobackWithCheck. 1.17.7 locals: handler arg e→t, EventBus w.
  patchText(P('build', 'appsrc-patched', 'dist', 'electron', 'renderer.js'),
    V_('document.onkeydown=function(e){(e.ctrlKey||e.metaKey)&&"d"===e.key?',
        'document.onkeydown=function(t){(t.ctrlKey||t.metaKey)&&"d"===t.key?'),
    V_('document.onkeydown=function(e){if("Escape"===e.key&&!e.ctrlKey&&!e.metaKey&&!e.altKey){var cb=document.querySelector(".modal-container .close-btn");cb?cb.click():O.EventBus.$emit("GobackWithCheck")}else (e.ctrlKey||e.metaKey)&&"d"===e.key?',
        'document.onkeydown=function(t){if("Escape"===t.key&&!t.ctrlKey&&!t.metaKey&&!t.altKey){var cb=document.querySelector(".modal-container .close-btn");cb?cb.click():w.EventBus.$emit("GobackWithCheck")}else (t.ctrlKey||t.metaKey)&&"d"===t.key?'));
  // syntax gate: the renderer bundle must parse or the window is blank
  {
    const rj = P('build', 'appsrc-patched', 'dist', 'electron', 'renderer.js');
    execFileSync(process.execPath, ['--check', rj], { stdio: 'pipe' });
    log('renderer.js node --check OK');
  }
  log('DFU removal: update flags forced false, handleDFU no-op, quick-update guards, toolbar button hidden, Escape→cancel/back');
}

// ------------------------------------------------------------- repack asar ----
console.log('== repack app.asar ==');
// Unpacked set: authoritative = original asar header "unpacked" flags.
const asarPath = fs.existsSync(P('payload', 'resources', 'app.asar'))
  ? P('payload', 'resources', 'app.asar')
  : P('build', 'resources-src', 'app.asar');
const fd = fs.openSync(asarPath, 'r');
const sizeBuf = Buffer.alloc(12); fs.readSync(fd, sizeBuf, 0, 12, 4);
const jsonSize = sizeBuf.readUInt32LE(8);
const jb = Buffer.alloc(jsonSize); fs.readSync(fd, jb, 0, jsonSize, 16);
fs.closeSync(fd);
const header = JSON.parse(jb.toString());
const unpackDirs = new Set();
(function walk(node, prefix) {
  for (const [k, v] of Object.entries(node.files || {})) {
    const p = prefix ? prefix + '/' + k : k;
    if (v.files) walk(v, p);
    else if (v.unpacked) unpackDirs.add(p.split('/').slice(0, 2).join('/'));
  }
})(header, '');
// NOTE: @electron/asar pack --unpack takes a SINGLE value (repeats don't
// accumulate) and matches the ABSOLUTE filename → use one brace-alternation
// glob prefixed with **/ to match any root.
const brace = [...unpackDirs].sort().map(d => d.replace(/^node_modules\//, '')).join(',');
const unpackGlob = `**/node_modules/{${brace}}/**`;
console.log(`  unpacked dirs: ${unpackDirs.size}`);

const asarOut = P('linux', 'resources', 'app.asar');
fs.rmSync(asarOut);
execFileSync('npx', ['-y', '@electron/asar', 'pack', SRC, asarOut, '--unpack', unpackGlob],
  { stdio: 'inherit', cwd: ROOT });
// verify the pack actually marked them unpacked
{
  const fd2 = fs.openSync(asarOut, 'r');
  const sb = Buffer.alloc(12); fs.readSync(fd2, sb, 0, 12, 4);
  const jsz = sb.readUInt32LE(8);
  const jb2 = Buffer.alloc(jsz); fs.readSync(fd2, jb2, 0, jsz, 16);
  fs.closeSync(fd2);
  const h2 = JSON.parse(jb2.toString());
  let up = 0;
  (function walk(n) { for (const v of Object.values(n.files || {})) { if (v.files) walk(v); else if (v.unpacked) up++; } })(h2);
  if (up === 0) throw new Error('asar repack marked ZERO files unpacked — --unpack glob did not match');
  log(`app.asar repacked, ${up} files unpacked`);
}

// --------------------------------------------- unpacked-dir sanity ----
console.log('== unpacked native modules ==');
{
  const dst = P('linux', 'resources', 'app.asar.unpacked', 'node_modules', 'node-hid', 'build', 'Release');
  for (const f of ['HID.node', 'HID_hidraw.node']) {
    const viaAsar = fs.statSync(P('linux', 'resources', 'app.asar.unpacked', 'node_modules', 'node-hid', 'build', 'Release', f));
    if (viaAsar.size === 0) throw new Error('unpacked ' + f + ' empty');
  }
  log('node-hid linux binaries present in unpacked dir');
}

// ------------------------------------------------------- dfu worker patches ----
console.log('== dfu worker path patches ==');
const WORKER_ANCHOR = String.raw`path.join(workerData.appDir, '\\app.asar.unpacked\\node_modules\\' + moduleName)`;
const WORKER_NEW = `path.join(workerData.appDir, 'app.asar.unpacked', 'node_modules', moduleName)`;
for (const w of ['upgradWoker.js', 'udiskUpgradWoker.js', 't3proUpdateWorker.js']) {
  patchText(P('linux', 'resources', 'dfu', w), WORKER_ANCHOR, WORKER_NEW);
}

// ------------------------------------------------------------- manifest ----
const instFile = P(`GameSir Connect Setup ${VER}.exe`);
{
  const man = {
    generated: new Date().toISOString(),
    appVersion: VER,
    installerSha512: fs.existsSync(instFile)
      ? createHash('sha512').update(fs.readFileSync(instFile)).digest('hex')
      : 'n/a (installer not in root)',
    electron: '13.6.9 linux-x64',
    patches: patchCount,
    unpackDirs: [...unpackDirs].sort(),
  };
  fs.writeFileSync(P('linux', 'repack-manifest.json'), JSON.stringify(man, null, 2));
  log(`manifest written; ${patchCount} patch actions`);
}
console.log('== DONE ==');