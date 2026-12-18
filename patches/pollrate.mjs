// Polling-rate reality check: does the gear byte actually change 0x12 report rate?
// T3CE profile offset 46 = Fun_Data.extend_module.report_rates_gears
// gear enum: 0=250Hz, 2=1000Hz, 4=4000Hz, 5=8000Hz (renderer reportRateList)
// Run: GS_ROOT=$PWD GS_HID=/dev/hidrawN ELECTRON_RUN_AS_NODE=1 linux/gamesir-connect patches/pollrate.mjs
import fs from 'node:fs';

const ROOT = process.env.GS_ROOT ?? '.';
const HIDPATH = process.env.GS_HID ?? '/dev/hidraw0';
const OFF = 46;
const GEARS = [2, 4, 5]; // 0=250 also possible
const nodeHidPath = ROOT + '/linux/resources/app.asar.unpacked/node_modules/node-hid/nodehid.js';
const req = (await import('node:module')).createRequire(import.meta.url);
const { HID } = req(nodeHidPath);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = b => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join(' ');
let dev = new HID(HIDPATH);
const frames = [];
dev.on('data', d => frames.push(d));
dev.on('error', e => console.log('  [hid error]', e.message));
console.log(`== pollrate probe on ${HIDPATH} (offset ${OFF}) ==`);
await sleep(300);

const op = f => f[1];
function waitFor(pred, timeoutMs = 1500) {
  const start = frames.length;
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      for (let i = start; i < frames.length; i++) {
        const r = pred(frames[i], i - start);
        if (r) { clearInterval(iv); resolve(r); return; }
      }
      if (Date.now() - t0 > timeoutMs) { clearInterval(iv); reject(new Error('timeout')); }
    }, 5);
  });
}
async function command(frame, pred, label, { retries = 3 } = {}) {
  const buf = Buffer.isBuffer(frame) ? frame : Buffer.from(frame);
  for (let attempt = 0; attempt <= retries; attempt++) {
    dev.write(buf);
    try {
      const r = await waitFor(pred, 800);
      console.log(`  ✓ ${label}`);
      return r;
    } catch {
      if (attempt === retries) { console.log(`  ✗ ${label}: no ack`); throw e ?? new Error('no ack'); }
      await sleep(250);
    }
  }
}
async function measureHz(ms = 2000) {
  frames.length = 0;
  await sleep(ms);
  let gp = 0, cfg = 0;
  for (const f of frames) { if (f[0] === 0x12) gp++; else if (f[0] === 0x10) cfg++; }
  return { gp: Math.round(gp / ms * 1000), cfg };
}
async function writeGear(g) {
  const frame = Buffer.from([15, 3, 0, OFF >> 8, OFF & 0xff, 1, g, ...new Array(57).fill(0)]);
  // profile number: read current profile first; we pass it in via closure arg instead
}
async function writeGearNum(num, g) {
  const frame = Buffer.from([15, 3, num, OFF >> 8, OFF & 0xff, 1, g, ...new Array(57).fill(0)]);
  await command(frame, f => f[0] === 0x10 && (op(f) === 6 || op(f) === 3) ? { op: op(f) } : null, `write gear ${g} (profile ${num})`);
}
async function readCurrentProfile() {
  const frame = Buffer.from([15, 11]);
  const r = await command(frame, f => f[0] === 0x10 && op(f) === 12 ? { op: 12, num: f[4] ?? f[3] } : null, 'ReadCurrentProfile');
  return r.num;
}
async function readGear(num) {
  // refresh 4 bytes at OFF-2..OFF+2 via op 16 (RefreshProfile)
  const frame = Buffer.from([15, 16, num, OFF >> 8, OFF & 0xff, 4]);
  const r = await command(frame, f => f[0] === 0x10 && op(f) === 17 ? { op: 17, data: Array.from(f.slice(6, 10)) } : null, 'refresh gear bytes');
  return { data: r.data, gear: r.data[2] };
}

// current profile + gear sanity
const num = await readCurrentProfile();
const pre = await readGear(num);
console.log(`   bytes@[${OFF - 2}..${OFF + 2}]: ${hex(pre.data)}  gear=${pre.gear}`);
// sanity: motor bytes at 32,33 should be 4b 4b (75/75)
{
  const frame = Buffer.from([15, 16, num, 32 >> 8, 32 & 0xff, 2]);
  const r = await command(frame, f => f[0] === 0x10 && op(f) === 17 ? { data: f.slice(6, 8) } : null, 'sanity motor bytes');
  console.log(`   bytes@32: ${hex(r.data)} (expect 4b 4b)`);
}

console.log('\n== baseline rate ==');
const base = await measureHz(2000);
console.log(`   gear ${pre.gear}: ${base.gp} Hz (cfg frames in window: ${base.cfg})`);

for (const g of GEARS) {
  console.log(`\n== gear ${g} ==`);
  try { await writeGearNum(num, g); } catch (e) { console.log('   write failed:', e.message); continue; }
  await sleep(1200); // let it settle / possibly re-enumerate
  // if device re-enumerated, our node may be stale; try to recover
  try {
    dev.write(Buffer.from([15, 242, 0, ...new Array(61).fill(0)])); // heartbeat = liveness check
    const chk = await readGear(num);
    console.log(`   readback gear=${chk.gear} ${hex(chk.data)}`);
  } catch {
    console.log('   device went quiet — likely re-enumerated');
    // find the new node
    const nodes = fs.readdirSync('/sys/class/hidraw').map(d => {
      try {
        const ue = fs.readFileSync(`/sys/class/hidraw/${d}/device/uevent`, 'utf8');
        return ue.includes('3537') && ue.includes('103d') ? `/dev/${d}` : null;
      } catch { return null; }
    }).filter(Boolean);
    console.log('   candidate nodes:', nodes.join(' '));
    if (nodes.length && nodes[0] !== HIDPATH) {
      try { dev.close(); } catch {}
      dev = new HID(nodes[0]);
      dev.on('data', d => frames.push(d));
      dev.on('error', e => console.log('  [hid error]', e.message));
      console.log(`   reopened ${nodes[0]}`);
      await sleep(500);
    }
  }
  const m = await measureHz(2000);
  console.log(`   → measured ${m.gp} Hz`);
}

console.log('\n== restore baseline gear ==');
try {
  await writeGearNum(num, pre.gear);
  await sleep(800);
  const back = await readGear(num);
  console.log(`   restored gear=${back.gear} ${back.gp ?? ''} ${hex(back.data)}`);
  const fin = await measureHz(2000);
  console.log(`   → measured ${fin.gp} Hz`);
} catch (e) { console.log('   restore failed:', e.message); }

dev.close();
console.log('== DONE ==');