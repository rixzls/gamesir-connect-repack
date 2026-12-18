import fs from 'node:fs';
const ROOT = process.env.GS_ROOT;
const req = (await import('node:module')).createRequire(import.meta.url);
const { HID } = req(ROOT + '/linux/resources/app.asar.unpacked/node_modules/node-hid/nodehid.js');
const out = s => fs.writeSync(1, s + '\n');
// auto-find the T3CE config node (3537:103d)
function findNode() {
  for (const d of fs.readdirSync('/sys/class/hidraw')) {
    try {
      const ue = fs.readFileSync(`/sys/class/hidraw/${d}/device/uevent`, 'utf8');
      if (/3537/i.test(ue) && /103d/i.test(ue)) return `/dev/${d}`;
    } catch {}
  }
  return process.env.GS_HID ?? '/dev/hidraw13';
}
const PATH_ = findNode();
out(`node: ${PATH_}`);
const dev = new HID(PATH_);
const hits = [];
const ids = {};
dev.on('data', d => { ids[d[0]] = (ids[d[0]]||0)+1; if (d[0] === 0x12) hits.push(Date.now()); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await sleep(200);
// keep-alive: heartbeat every 150ms (device quiesces after ~2s idle)
const kick = setInterval(() => dev.write(Buffer.from([15,242,0,...new Array(61).fill(0)])), 150);
out('measure 8s — WIGGLE STICKS/BUTTONS NOW (keep-alive heartbeats on)');
const t0 = Date.now();
await sleep(8000);
clearInterval(kick);
const dt = Date.now() - t0;
const total = hits.filter(t => t >= t0).length;
out(`report ids seen: ${Object.entries(ids).map(([k,v])=>'0x'+(+k).toString(16)+'='+v).join(' ')}`);
out(`0x12 total: ${total} → avg ${Math.round(total/dt*1000)} Hz`);
out('500ms buckets:');
for (let b = 0; b < 16; b++) {
  const n = hits.filter(t => t >= t0 + b*500 && t < t0 + (b+1)*500).length;
  const bar = '█'.repeat(Math.min(60, Math.round(n/50)));
  out(`  ${(b*0.5).toFixed(1)}s  ${String(n).padStart(4)}  ${String(Math.round(n/0.5)).padStart(5)} Hz ${bar}`);
}
process.exit(0);
