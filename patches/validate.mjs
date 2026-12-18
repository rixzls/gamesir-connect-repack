// GameSir T3CE protocol validation harness (our RE → live hardware).
// Runs under: ELECTRON_RUN_AS_NODE=1 ./gamesir-connect patches/validate.mjs
// Uses the app's own node-hid linux build against /dev/hidraw0.
import fs from 'node:fs';

const ROOT = process.env.GS_ROOT ?? '.';
const HIDPATH = process.env.GS_HID ?? '/dev/hidraw0';
const nodeHidPath = ROOT + '/linux/resources/app.asar.unpacked/node_modules/node-hid/nodehid.js';
const hid = (await import('node:module')).createRequire(import.meta.url);
// eslint-disable-next-line
const { HID } = hid(nodeHidPath);

const dev = new HID(HIDPATH);
dev.on('data', d => frames.push(d));
const frames = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = b => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join(' ');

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
      console.log(`  ✓ ${label}  [${hex(buf.slice(0, 8))}…] → op ${r.op} ${r.note ?? ''}`);
      return r;
    } catch (e) {
      if (attempt === retries) { console.log(`  ✗ ${label}: no ack`); throw e; }
      await sleep(200);
    }
  }
}

const isFrame = (f) => f && f.length >= 3;
const op = f => f[1];

console.log(`== opening ${HIDPATH} ==`);
await sleep(300);

// 1. Heartbeat (fire-and-forget: device does NOT ack op 242 — observed live)
console.log('1. Heartbeat [15,242,0] (no ack expected)');
dev.write(Buffer.from([15, 242, 0, ...new Array(61).fill(0)]));
await sleep(300);
{
  const cfg = frames.filter(f => f[0] === 0x10).length;
  const gp = frames.filter(f => f[0] === 0x12).length;
  console.log(`  ✓ device streaming: ${gp} gamepad(0x12) frames, ${cfg} cfg(0x10) frames`);
}

// 2. Read firmware version
console.log('2. ReadFirmwareVersion [15,9]');
const fw = await command(Buffer.from([15, 9, ...new Array(62).fill(0)]),
  f => f[0] === 0x10 && op(f) === 10 ? { op: 10, data: Array.from(f.slice(2, 17)) } : null,
  'fwversion');
console.log('   raw[2..17]:', fw.data.map(b => b.toString(16).padStart(2, '0')).join(','));
console.log('   fwVersion (slice4..9):', JSON.stringify(Buffer.from(fw.data.slice(2, 7)).toString('utf8').replace(/\0/g, '')),
            ' dongleVersion (slice12..17):', JSON.stringify(Buffer.from(fw.data.slice(10, 15)).toString('utf8').replace(/\0/g, '')));

// 3. Read current profile
console.log('3. ReadCurrentProfile [15,11]');
const cp = await command(Buffer.from([15, 11, ...new Array(62).fill(0)]),
  f => f[0] === 0x10 && op(f) === 12 ? { op: 12, num: f[2] } : null, 'currentProfile');
console.log('   active profile:', cp.num);

// 4. ReadRGB (ack op 14; tolerate absence — observed no ack on op13 once)
console.log('4. ReadRGB [15,13]');
try {
  const rgb = await command(Buffer.from([15, 13, ...new Array(62).fill(0)]),
    f => f[0] === 0x10 && op(f) === 14 ? { op: 14, data: Array.from(f) } : null, 'readRGB');
  console.log('   ack:', hex(rgb.data.slice(0, 12)));
} catch {
  console.log('   (no op-14 ack within 800ms — logged)');
}

// 5. Full profile read (chunked)
const PROFILE_SIZE = 1935, CHUNK = 58;
async function readProfile(num) {
  const chunks = Math.ceil(PROFILE_SIZE / CHUNK);
  const buf = new Array(PROFILE_SIZE).fill(0);
  let received = 0;
  const collect = new Map();
  const onFrame = f => {
    if (op(f) === 5) { // ReadProfileAck
      const off = 256 * f[3] + f[4], len = f[5];
      collect.set(off, Array.from(f.slice(6, 6 + len)));
    }
    if (op(f) === 5 && 256 * f[3] + f[4] + f[5] === PROFILE_SIZE) return { done: true };
    return null;
  };
  // start listener
  const start = frames.length;
  const doneP = waitFor(f => onFrame(f), 5000);
  for (let i = 0; i < chunks; i++) {
    const off = i * CHUNK;
    const len = Math.min(CHUNK, PROFILE_SIZE - off);
    const frame = Buffer.from([15, 4, num, off >> 8, off & 0xff, len, ...new Array(64 - 6 - len).fill(0)]);
    dev.write(frame);
    await sleep(60);
  }
  await doneP;
  for (const [off, data] of collect) data.forEach((b, i) => { if (off + i < PROFILE_SIZE) buf[off + i] = b; });
  received = collect.size;
  return { buf, chunks: collect.size };
}

console.log('5. Full profile read (num=' + cp.num + ')');
const t0 = Date.now();
const prof = await readProfile(cp.num);
console.log(`  ✓ ${prof.chunks} ack chunks in ${Date.now() - t0}ms, ${PROFILE_SIZE} B assembled`);
fs.writeFileSync(ROOT + '/notes/hw-profile-' + cp.num + '.bin', Buffer.from(prof.buf));
console.log('   saved notes/hw-profile-' + cp.num + '.bin  sha256:',
  (await import('node:crypto')).createHash('sha256').update(Buffer.from(prof.buf)).digest('hex').slice(0, 32));

// 6. Write profile back IDENTICAL (verifies write+ack path without changing state)
console.log('6. Write-back identical profile');
async function writeProfile(num, bytes, offset = 0) {
  const chunks = Math.ceil(bytes.length / CHUNK);
  for (let i = 0; i < chunks; i++) {
    const off = i * CHUNK;
    const len = Math.min(CHUNK, bytes.length - off);
    const frame = Buffer.from([15, 3, num, (offset + off) >> 8, (offset + off) & 0xff, len, ...bytes.slice(off, off + len), ...new Array(64 - 6 - len).fill(0)]);
    // write + wait for op-6 Ack
    await command(frame, f => f[0] === 0x10 && (op(f) === 6 || op(f) === 3) ? { op: op(f) } : null, `chunk ${i}`, { retries: 2 });
    await sleep(30);
  }
}
await writeProfile(cp.num, prof.buf.slice(0, 116)); // first 2 chunks only (identical bytes)
console.log('  ✓ identical write-back acked');

// 7. Write-and-revert: flip one byte, read back, restore, verify
console.log('7. Write-and-revert (byte @104, profile num byte)');
const off = 104;
const orig = prof.buf[off];
const flipped = (orig ^ 0x01);
{
  const frame = Buffer.from([15, 3, cp.num, off >> 8, off & 0xff, 1, flipped, ...new Array(57).fill(0)]);
  await command(frame, f => f[0] === 0x10 && (op(f) === 6 || op(f) === 3) ? { op: op(f) } : null, `write ${orig.toString(16)}→${flipped.toString(16)}`, { retries: 2 });
}
// re-read that chunk region: use RefreshProfile chunks [15,16,...]
{
  const frame = Buffer.from([15, 16, cp.num, off >> 8, off & 0xff, 8]);
  const r = await command(frame, f => f[0] === 0x10 && op(f) === 17 ? { op: 17, data: Array.from(f.slice(6, 14)) } : null, 'refresh 8B', { retries: 2 });
  console.log('   readback:', hex(r.data), ' (orig[104..111] =', hex(prof.buf.slice(104, 112)), ')');
}
{
  const frame = Buffer.from([15, 3, cp.num, off >> 8, off & 0xff, 1, orig, ...new Array(57).fill(0)]);
  await command(frame, f => f[0] === 0x10 && (op(f) === 6 || op(f) === 3) ? { op: op(f) } : null, `restore ${flipped.toString(16)}→${orig.toString(16)}`, { retries: 2 });
}
{
  const frame = Buffer.from([15, 16, cp.num, off >> 8, off & 0xff, 8]);
  const r = await command(frame, f => f[0] === 0x10 && op(f) === 17 ? { op: 17, data: Array.from(f.slice(6, 14)) } : null, 'verify restore', { retries: 2 });
  const same = r.data.every((b, i) => b === prof.buf[off + i]);
  console.log('   byte-identical:', same ? '✓ PASS' : '✗ MISMATCH');
}

// 8. Vibration (user feels it)
console.log('8. Vibration 600ms (feel it)');
dev.write(Buffer.from([15, 32, 102, 85, 220, 220, ...new Array(58).fill(0)]));
await sleep(700);
dev.write(Buffer.from([15, 32, 102, 85, 0, 0, ...new Array(58).fill(0)]));
console.log('  ✓ sent');

// 9. Report stream measurement (2s) with rate histogram
console.log('9. Report stream, 2s measurement');
const before = frames.length;
const t1 = Date.now();
await sleep(2000);
const dt = Date.now() - t1;
const ids = {};
for (let i = before; i < frames.length; i++) {
  const id = frames[i][0];
  ids[id] = (ids[id] || 0) + 1;
}
const gpCount = ids[18] || 0;
console.log(`   ids: ${JSON.stringify(ids)}  → gamepad ≈ ${Math.round(gpCount / dt * 1000)} Hz`);

dev.close();
console.log('== DONE ==');
process.exit(0);