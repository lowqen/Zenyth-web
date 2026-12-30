// 큰 yixindb 로 옮기기 · 대조 · 열기 · 저장 · 접기를 잰다.
//   node bench.mjs <zdb.wasm> <원본.db> <zdb 파일> import [압축 단계] | verify | open | compact [단계]
import { readFileSync, writeFileSync } from "node:fs";
import { loadZdb } from "./load.mjs";

const [, , wasm, dbPath, zPath, mode, level = "9"] = process.argv;
const z = await loadZdb(wasm);
const time = (name, f) => {
  const t = performance.now();
  const r = f();
  console.log(
    `${name}: ${((performance.now() - t) / 1000).toFixed(3)}s · ${r} · 힙 ${z.heapMB()}MB`,
  );
  return r;
};
const db = mode === "open" ? null : readFileSync(dbPath);
if (mode === "import") {
  const p = z.put(db);
  time("옮기기", () => z.e.importDb(p, db.length, +level));
  const f = z.out();
  console.log("파일", f.length, z.error());
  writeFileSync(zPath, f);
} else {
  const f = readFileSync(zPath);
  const p = z.put(f);
  for (let i = 0; i < (mode === "open" ? 3 : 1); i++)
    time("열기", () => z.e.openDb(p, f.length, 0, 0));
  console.log("국면", z.e.size(), "색인 MB", z.e.indexBytes() / 1e6);
  if (mode === "verify") {
    const q = z.put(db);
    time("원본 국면", () => z.e.legacyDigest(q, db.length));
    const a = z.digest();
    time("ZDB 국면", () => z.e.storeDigest());
    console.log(a === z.digest() ? "내용 같음" : "내용 다름!");
    time("조회해서 다른 국면", () => z.e.lookupAll(q, db.length));
  }
  if (mode === "compact") {
    const q = z.put(db);
    for (const every of [8000, 80]) {
      time(`고치기 (${every}개마다)`, () => z.e.touch(q, db.length, every));
      time("저널 묶음 바이트", () => z.e.batch());
      z.e.committed();
    }
    z.e.fr(q);
    const n = z.e.size();
    time("접기", () => z.e.compact(+level));
    const c = z.out();
    const r = z.put(c);
    time("접은 파일 열기", () => z.e.openDb(r, c.length, 0, 0));
    console.log("국면", n, z.e.size(), n === z.e.size() ? "같음" : "다름!");
  }
}
