/**
 * WASM 엔진으로 옛 .db → ZDB 변환과 .db 내보내기를 왕복한다.
 *   node bench/dbio/engine-convert.mjs <지금 엔진 폴더> <ZDB 엔진 폴더> [--db 표본.db] [--variant single-simd128]
 * 지금 엔진이 만든(또는 표본) .db 를 ZDB 엔진이 열어 저장 · 편집 · 다시 열기 · 내보내기를 하고, 내보낸 파일을 지금
 * 엔진이 다시 읽어 답이 같은지 본다. 시간 · 크기 · WASM 힙도 찍는다. 표본은 읽기만 한다.
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : d);
const variant = opt("variant", "single-simd128");
const ms = (t) => `${((performance.now() - t) / 1e3).toFixed(2)}s`;

async function boot(dir) {
  const data = [`rapfi-${variant}.data`, "rapfi.data"].map((f) => resolve(dir, f)).find(existsSync);
  const pkg = readFileSync(data);
  let lines = [];
  let mem = null;
  const Memory = WebAssembly.Memory;
  WebAssembly.Memory = function (d) {
    return (mem = new Memory(d));
  };
  const m = await createRequire(import.meta.url)(resolve(dir, `rapfi-${variant}.js`))({
    arguments: [],
    locateFile: (p) => resolve(dir, p),
    getPreloadedPackage: () => pkg.buffer.slice(pkg.byteOffset, pkg.byteOffset + pkg.byteLength),
    onReceiveStdout: (l) => lines.push(l),
    onReceiveStderr: (l) => lines.push(l),
  });
  WebAssembly.Memory = Memory;
  const run = (c) => {
    lines = [];
    m.sendCommand(c);
    const bad = lines.find((l) => /^ERROR/.test(l));
    if (bad) throw new Error(`${c.split("\n")[0]}: ${bad}`);
    return lines;
  };
  for (const c of ["INFO RULE 4", "START 15", "INFO HASH_SIZE 16384", "INFO THREAD_NUM 1"]) run(c);
  return { run, fs: m.FS, heap: () => `${(mem.buffer.byteLength / 1e6) | 0}MB` };
}

const positions = [[]];
let s = 11;
const rnd = (n) => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) % n;
for (let i = 0; i < 300; i++) {
  const p = positions[rnd(positions.length)];
  const c = `${3 + rnd(9)},${3 + rnd(9)}`;
  if (p.length < 10 && !p.includes(c)) positions.push([...p, c]);
}
const body = (p) => `${p.map((c) => `${c}\n`).join("")}DONE`;
const answers = (e) =>
  positions.map((p) =>
    [
      ...e.run(`YXQUERYDATABASETEXT\n${body(p)}`),
      ...e.run(`YXQUERYDATABASEALL\n${body(p)}`),
    ].join(),
  );
const differ = (a, b) => a.filter((x, i) => x !== b[i]).length;
let bad = 0;
const check = (what, n) => {
  console.log(`${what}: 다른 답 ${n} / ${positions.length}`);
  bad += n;
};

// 1. 지금 엔진의 .db
let seed = opt("db") ? readFileSync(opt("db")) : null;
let old = await boot(resolve(argv[0]));
if (seed) old.fs.writeFile("/a.db", seed);
old.run("INFO USEDATABASE 1");
let t = performance.now();
old.run("YXSETDATABASE /a.db");
console.log(`지금 엔진 열기 ${ms(t)} · 힙 ${old.heap()}`);
positions.forEach((p, i) => {
  old.run(`YXEDITTVDDATABASE 7 ${[-1, 87, 76][i % 3]} ${(i * 37) % 900} ${i % 40}\n${body(p)}`);
  if (i % 7 === 0) old.run(`YXEDITTEXTDATABASE "메모 ${i}"\n${body(p)}`);
});
const want = answers(old);
old.run("YXCOMPACTDATABASE");
seed = old.fs.readFile("/a.db");
old = null;

// 2. ZDB 엔진이 열어 변환
let z = await boot(resolve(argv[1]));
z.fs.writeFile("/a.db", seed);
z.run("INFO USEDATABASE 1");
t = performance.now();
z.run("YXSETDATABASE /a.db");
console.log(`ZDB 변환 · 열기 ${ms(t)} · 힙 ${z.heap()}`);
check("변환한 뒤", differ(want, answers(z)));
t = performance.now();
z.run("YXSAVEDATABASE");
const base = z.fs.readFile("/a.db");
console.log(`첫 저장 ${ms(t)} · ${seed.length} → ${base.length} 바이트`);
if (Buffer.compare(Buffer.from(z.fs.readFile("/a.db.yixindb")), Buffer.from(seed)))
  (bad++, console.log("원본이 바뀜"));
z.run(`YXEDITTVDDATABASE 7 87 123 9\n${body(positions[5])}`);
z.run(`YXEDITTVDDATABASE 7 87 123 9\n${body(positions[5])}`);
t = performance.now();
z.run("YXSAVEDATABASE");
console.log(`한 건 저장 ${ms(t)} · 저널 ${z.fs.stat("/a.db.journal").size} 바이트`);
const want2 = answers(z);
z.run("YXSAVEDATABASE");
const files = ["/a.db", "/a.db.journal"].map((f) => [f, z.fs.readFile(f)]);
t = performance.now();
z.run("YXEXPORTDATABASE /out.db");
console.log(`.db 내보내기 ${ms(t)} · 힙 ${z.heap()}`);
const out = z.fs.readFile("/out.db");
z = null;

// 3. 다시 열기, 그리고 지금 엔진으로 되읽기
const z2 = await boot(resolve(argv[1]));
for (const [f, b] of files) z2.fs.writeFile(f, b);
z2.run("INFO USEDATABASE 1");
t = performance.now();
z2.run("YXSETDATABASE /a.db");
console.log(`ZDB 다시 열기 ${ms(t)} · 힙 ${z2.heap()}`);
check("다시 연 뒤", differ(want2, answers(z2)));
const o2 = await boot(resolve(argv[0]));
o2.fs.writeFile("/a.db", out);
o2.run("INFO USEDATABASE 1");
o2.run("YXSETDATABASE /a.db");
check("내보낸 .db 를 지금 엔진이 읽어", differ(want2, answers(o2)));
console.log(bad ? "실패" : "통과");
process.exit(bad ? 1 : 0);
