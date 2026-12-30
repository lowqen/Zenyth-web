// zdb.wasm 을 띄워 바이트 배열로 부르기 쉽게 감싼다.
import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";

const modules = new Map();
export async function loadZdb(path) {
  if (!modules.has(path)) modules.set(path, await WebAssembly.compile(readFileSync(path)));
  const wasi = new WASI({ version: "preview1" });
  const inst = await WebAssembly.instantiate(modules.get(path), wasi.getImportObject());
  wasi.initialize(inst);
  const e = inst.exports;
  const mem = () => new Uint8Array(e.memory.buffer);
  const put = (b) => {
    const p = e.al(b.length + 1) >>> 0;
    mem().set(b, p);
    return p;
  };
  const out = () =>
    Buffer.from(mem().subarray(e.out() >>> 0, (e.out() >>> 0) + (e.outLen() >>> 0)));
  const withBytes = (bufs, f) => {
    const ps = bufs.map(put);
    const r = f(...ps.flatMap((p, i) => [p, bufs[i].length]));
    ps.forEach((p) => e.fr(p));
    return r;
  };
  return {
    e,
    put,
    out,
    heapMB: () => Math.round(e.memory.buffer.byteLength / 1e6),
    error: () => (e.err(), out().toString()),
    import: (b, level = 9) => (withBytes([b], (p, n) => e.importDb(p, n, level)), out()),
    open: (f, j = Buffer.alloc(0)) => withBytes([f, j], (p, n, q, m) => e.openDb(p, n, q, m)),
    set: (k, r) => withBytes([k, r], (p, n, q, m) => e.setKey(p, n, q, m)),
    del: (k) => withBytes([k], (p, n) => e.delKey(p, n)),
    get: (k) => (withBytes([k], (p, n) => e.getKey(p, n)) < 0 ? null : out()),
    batch: () => (e.batch(), out()),
    compact: (level = 9) => (e.compact(level), out()),
    exportDb: () => (e.exportDb(), out()),
    digest: () => [0, 1].map((i) => BigInt.asUintN(64, e.digest(i)).toString(16)).join(),
  };
}
