// evdev-side polling rate: xpad delivers the real gamepad stream on intf0.
// input_event on x86-64 = 24 bytes. Counts reads (=reports→events) per 500ms.
import fs from 'node:fs';
const out = s => fs.writeSync(1, s + '\n');
const NODE = process.env.GS_EV ?? '/dev/input/event27';
const fd = fs.openSync(NODE, 'r');
out(`node: ${NODE} (fd ${fd}) — WIGGLE STICKS/BUTTONS during 8s`);
const t0 = Date.now();
const hits = [];
const buf = Buffer.alloc(24);
// busy-poll with small sleep to stay responsive
async function pump() {
  for (;;) {
    try {
      const n = fs.readSync(fd, buf, 0, 24, 0);
      if (n === 24) hits.push(Date.now());
      else break;
    } catch (e) { if (e.code === 'EAGAIN' || e.code === 'EWOULDBLOCK') { await new Promise(r => setImmediate(r)); continue; } break; }
  }
}
fs.sync?0:0;
import { createRequire } from 'node:module';
// nonblocking: set O_NONBLOCK
fs.closeSync; // noop
const realOpen = fs.openSync;
// simpler: use fs.read with { } in async form via promises API is messy; do blocking reads in a thread? Use async file handle:
const fh = await import('node:fs/promises').then(m => m.default.open(NODE, 'r', fs.constants.O_NONBLOCK));
const abuf = Buffer.alloc(24);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let stopped = false;
(async () => {
  while (!stopped) {
    try {
      const { bytesRead } = await fh.read(abuf, 0, 24, null);
      if (bytesRead === 24) hits.push(Date.now());
      else stopped = true; // EOF
    } catch (e) {
      if (e.code === 'EAGAIN') await sleep(1);
      else if (e.code === 'EINTR') continue;
      else { stopped = true; out('read err: ' + e.code); }
    }
  }
})();
try { fs.closeSync(fd); } catch {}
await sleep(8000);
stopped = true;
const dt = Date.now() - t0;
const total = hits.length;
out(`events: ${total} → avg ${Math.round(total / dt * 1000)} Hz`);
out('500ms buckets:');
for (let b = 0; b < 16; b++) {
  const n = hits.filter(t => t >= t0 + b * 500 && t < t0 + (b + 1) * 500).length;
  const bar = '█'.repeat(Math.min(60, Math.round(n / 200)));
  out(`  ${(b * 0.5).toFixed(1)}s  ${String(n).padStart(5)}  ${String(Math.round(n / 0.5)).padStart(5)} Hz ${bar}`);
}
process.exit(0);