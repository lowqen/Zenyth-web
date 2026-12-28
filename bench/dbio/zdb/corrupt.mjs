import { readFileSync as R } from "node:fs";
import { WASI } from "node:wasi";
const S = process.argv[2],
  b = R(S + "/s9.zdb"),
  mod = await WebAssembly.compile(R(S + "/z.wasm"));
let det = 0,
  crash = 0,
  miss = [];
for (let i = 0; i < 24; i++) {
  const c = Buffer.from(b);
  let L = c.length,
    w;
  if (i < 16) {
    const at = Math.floor(24 + ((i + 0.5) / 16) * (L - 24));
    c[at] ^= 1 << (i % 8);
    w = "비트 " + at;
  } else {
    L = Math.floor((L * (i - 15)) / 9.5);
    w = "잘림 " + L;
  }
  const wasi = new WASI({ version: "preview1" });
  const I = await WebAssembly.instantiate(mod, wasi.getImportObject());
  wasi.initialize(I);
  const e = I.exports;
  e.init();
  const p = e.al(L) >>> 0;
  new Uint8Array(e.memory.buffer).set(c.subarray(0, L), p);
  try {
    const r = e.openf(p, L);
    if (r === -1) det++;
    else miss.push(w);
  } catch {
    crash++;
  }
}
console.log("알아챔", det, "읽다가 멈춤", crash, "못 알아챔", miss.length, miss.join(", "));
