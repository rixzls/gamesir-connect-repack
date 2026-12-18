const ROOT = process.env.GS_ROOT ?? '.';
const nodeHidPath = ROOT + '/linux/resources/app.asar.unpacked/node_modules/node-hid/nodehid.js';
const { HID } = require(nodeHidPath);
const fs = require('fs');
const dev = new HID('/dev/hidraw0');
const hex = b => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join(' ');
let n = 0;
dev.on('data', d => { console.log(`RECV#${n++} len=${d.length}: ${hex(d.slice(0, 24))}`); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  await sleep(300);
  console.log('-- idle 1.5s --'); await sleep(1500);
  console.log('-- heartbeat x3 (1s apart) --');
  for (let i = 0; i < 3; i++) {
    dev.write(Buffer.from([15, 242, 0, ...new Array(61).fill(0)]));
    console.log('sent hb', i);
    await sleep(1000);
  }
  console.log('-- readFwVersion x2 --');
  for (let i = 0; i < 2; i++) {
    dev.write(Buffer.from([15, 9, ...new Array(62).fill(0)]));
    console.log('sent op9', i);
    await sleep(1000);
  }
  console.log('-- no-report-id variant (0x0f as data, 64B) --');
  dev.write(Buffer.from([15, 242, 0, ...new Array(61).fill(0)]));
  await sleep(500);
  dev.write(Buffer.from([0, 242, 0, ...new Array(61).fill(0)]));
  await sleep(1500);
  dev.close();
  console.log('done, frames:', n);
  process.exit(0);
})();