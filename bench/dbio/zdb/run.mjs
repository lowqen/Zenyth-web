import { readFileSync as R, writeFileSync as W, existsSync } from "node:fs";
import { WASI } from "node:wasi";
const S = process.argv[2],
  DB = process.argv[3],
  mode = process.argv[4],
  lv = +(process.argv[5] || 9);
const wasi = new WASI({ version: "preview1" });
const { instance } = await WebAssembly.instantiate(R(S + "/z.wasm"), wasi.getImportObject());
wasi.initialize(instance);
const e = instance.exports;
e.init();
const put = (b) => {
  const p = e.al(b.length) >>> 0;
  new Uint8Array(e.memory.buffer).set(b, p);
  return p;
};
const T = (n, f) => {
  const a = performance.now(),
    r = f();
  console.log(
    n.padEnd(22),
    ((performance.now() - a) / 1e3).toFixed(3) + "s",
    r,
    "| 힙",
    ((e.memory.buffer.byteLength / 1e6) | 0) + "MB",
  );
  return r;
};
const out = () => Buffer.from(new Uint8Array(e.memory.buffer, e.fptr() >>> 0, e.flen() >>> 0));
const DG = () => [e.dg(0), e.dg(1)].map((x) => BigInt.asUintN(64, x).toString(16)).join();
if (mode === "import") {
  const b = R(DB),
    p = put(b);
  T("옮기기 zstd-" + lv, () => e.import(p, b.length, lv));
  const o = out();
  W(S + "/s" + lv + ".zdb", o);
  console.log("파일", o.length);
}
if (mode === "open") {
  const b = R(S + "/s" + lv + ".zdb"),
    p = put(b);
  T("풀기+해시만", () => e.decodeonly(p, b.length) && "");
  for (let i = 0; i < 3; i++) T("열기(색인까지)", () => e.openf(p, b.length));
  console.log("해시 겹침", e.clash(), "색인", e.ixbytes() / 1e6);
  T("없는 국면 1천만 질의", () => e.misses(1e7));
  for (const ev of [8000000, 8000, 80]) {
    const n = T("고칠 것 만들기", () => e.edit(p, b.length, ev));
    T(`저장(${n}건, 저널 만들기)`, () => e.apply());
  }
  T("접기 zstd-" + lv, () => e.compact(p, b.length, lv));
  console.log("접은 파일", e.flen());
}
if (mode === "verify") {
  const b = R(DB),
    p = put(b);
  T("원본 대조값", () => e.legacydig(p, b.length));
  const a = DG();
  const z = R(S + "/s" + lv + ".zdb"),
    q = put(z);
  T("ZDB 대조값", () => e.treedig(q, z.length));
  console.log(a, DG(), a === DG() ? "모든 국면 · 기록 · 글 같음" : "다름!");
  e.openf(q, z.length);
  T("모든 국면 조회, 다른 수", () => e.lookupall(p, b.length));
}
if (mode === "level") {
  const b = R(S + "/s9.zdb"),
    p = put(b);
  e.openf(p, b.length);
  const n = e.edit(p, b.length, 80);
  e.apply();
  T(`접기(${n}건) zstd-${lv}`, () => e.compact(p, b.length, lv));
  const z = out();
  console.log("파일", z.length);
  const q = put(z);
  T("접은 파일 열기", () => e.openf(q, z.length));
  T("풀기+해시만", () => e.decodeonly(q, z.length) && "");
  const d = R(DB),
    r = put(d);
  console.log("원본과 다른 기록(고친 수의 절반이어야)", e.lookupall(r, d.length));
}
