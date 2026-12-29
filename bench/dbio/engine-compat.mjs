/**
 * 두 WASM 엔진이 같은 DB(yixindb 본 파일 + 저널)를 똑같이 읽는지 본다. 엔진을 올리기 전 관문이다.
 *   node bench/dbio/engine-compat.mjs <지금 엔진 폴더> <새 엔진 폴더> [--variant single-simd128] [--db 표본.db]
 *
 * 1. 한 엔진이 편집 · 탐색 기록을 넣고 저널로 저장, 합치기, 다시 편집 · 저널 저장을 한다.
 * 2. 남은 파일을 두 엔진이 각각 새로 열어 국면마다 질의 답을 견준다.
 * 쓰는 쪽을 바꿔 두 방향 모두 본다. `--db` 를 주면 그 파일에서 시작한다(원본은 읽기만 한다).
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : d);
const dirs = { 지금: resolve(argv[0]), 새: resolve(argv[1]) };
const variant = opt("variant", "single-simd128");
const seed = opt("db") ? readFileSync(opt("db")) : null;

async function open(dir, files) {
  const data = [`rapfi-${variant}.data`, "rapfi.data"]
    .map((f) => resolve(dir, f))
    .find((f) => existsSync(f));
  const pkg = readFileSync(data);
  let lines = [];
  const m = await createRequire(import.meta.url)(resolve(dir, `rapfi-${variant}.js`))({
    arguments: [],
    locateFile: (p) => resolve(dir, p),
    getPreloadedPackage: () => pkg.buffer.slice(pkg.byteOffset, pkg.byteOffset + pkg.byteLength),
    onReceiveStdout: (l) => lines.push(l),
    onReceiveStderr: (l) => lines.push(l),
  });
  const run = (cmd) => {
    lines = [];
    m.sendCommand(cmd);
    return lines;
  };
  for (const c of ["INFO RULE 4", "START 15", "INFO HASH_SIZE 16384", "INFO THREAD_NUM 1"]) run(c);
  for (const [name, bytes] of Object.entries(files)) m.FS.writeFile(`/${name}`, bytes);
  run("INFO usedatabase 1");
  const log = run("YXSETDATABASE /t.db");
  if (files["t.db"] ? !log.some((l) => /LOAD DONE/i.test(l)) : log.some((l) => /^ERROR/.test(l)))
    throw new Error(`DB 를 열지 못함: ${log.join(" | ")}`);
  const read = () =>
    Object.fromEntries(
      ["t.db", "t.db.journal"]
        .filter((f) => m.FS.readdir("/").includes(f))
        .map((f) => [f, m.FS.readFile(`/${f}`)]),
    );
  return { run, read };
}

// 정해진 씨앗의 국면들 — 첫 몇 수가 겹치게 해 부모 · 자식 질의가 함께 걸리게 한다
let s = 7;
const rnd = (n) => (s = (s * 1103515245 + 12345) & 0x7fffffff) % n;
const positions = [[]];
for (let i = 0; i < 400; i++) {
  const base = positions[rnd(positions.length)];
  const c = `${3 + rnd(9)},${3 + rnd(9)}`;
  if (base.length < 12 && !base.includes(c)) positions.push([...base, c]);
}
const board = (p) => p.map((c, i) => `${c},${(p.length - i) % 2 ? 2 : 1}`).join("\n");
const coords = (p) => p.map((c) => `${c}\n`).join("");

function edit(eng, from, to) {
  for (let i = from; i < to; i++) {
    const p = positions[i];
    const kind = [-1, 1, 2, 3][i % 4]; // 0(빈 라벨)은 저장 때 빠지는 기록이라 쓰지 않는다
    if (i % 5 === 0) eng.run(`YXEDITTEXTDATABASE "메모 ${i} note"\n${coords(p)}DONE`);
    eng.run(`YXEDITTVDDATABASE 7 ${kind} ${(i * 37) % 900} ${1 + (i % 40)}\n${coords(p)}DONE`);
  }
}
const answers = (eng) =>
  positions.map((p) =>
    [
      ...eng.run(`YXBOARD\n${p.length ? `${board(p)}\n` : ""}DONE`),
      ...eng.run(`YXQUERYDATABASETEXT\n${coords(p)}DONE`),
      ...eng.run(`YXQUERYDATABASEALL\n${coords(p)}DONE`),
    ].join("\n"),
  );

let bad = 0;
for (const writer of ["지금", "새"]) {
  const w = await open(dirs[writer], seed ? { "t.db": seed } : {});
  edit(w, 0, 200);
  w.run("YXSAVEDATABASE");
  w.run("INFO TIMEOUT_TURN 1500");
  w.run("INFO TIMEOUT_MATCH 100000000");
  w.run(`BOARD\n7,7,2\n6,6,1\nDONE`);
  w.run("YXCOMPACTDATABASE");
  edit(w, 200, positions.length);
  w.run("YXSAVEDATABASE");
  const files = w.read();
  const got = {};
  for (const r of ["지금", "새"]) got[r] = answers(await open(dirs[r], files));
  const live = answers(w);
  const diff = positions.filter((_, i) => got.지금[i] !== got.새[i]).length;
  const lost = positions.filter((_, i) => got.지금[i] !== live[i]).length;
  const full = new Set(got.지금).size;
  const sizes = Object.entries(files).map(([k, v]) => `${k} ${v.length}`);
  console.log(
    `${writer} 엔진이 쓴 파일(${sizes.join(", ")}): 국면 ${positions.length}, 서로 다른 답 ${full}, 두 엔진 차이 ${diff}, 저장 전과 차이 ${lost}`,
  );
  if (diff || lost || full < positions.length / 3) {
    bad++;
    const i = positions.findIndex((_, j) => got.지금[j] !== got.새[j] || got.지금[j] !== live[j]);
    if (i >= 0) {
      const only = (a, b) => a.split("\n").filter((l) => !b.split("\n").includes(l));
      const [now, next, mem] = [got.지금[i], got.새[i], live[i]];
      console.log(`국면 ${positions[i].join(" ") || "빈 판"}`);
      console.log("지금에만", only(now, next), "새에만", only(next, now));
      console.log("저장 전에만", only(mem, now), "연 뒤에만", only(now, mem));
    }
  }
}
console.log(bad ? "호환 안 됨" : "통과");
process.exit(bad ? 1 : 0);
