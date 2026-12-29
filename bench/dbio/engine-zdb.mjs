/**
 * 엔진 안의 ZDB 저장소가 yixindb 저장소와 똑같이 움직이는지 본다. 같은 무작위 명령을 두 형식으로 돌리고 CSV 를 견준다.
 *   node bench/dbio/engine-zdb.mjs <네이티브 엔진> <작업 폴더> [--seeds 6] [--from 1]
 * 편집 · 글 · 칸 글자 · 지우기 · 가지 지우기 · 저장 · 합치기 · 다시 열기 · 강제로 끊긴 저널, 13 · 15 · 20줄 판, 패스를 섞는다.
 * CSV 는 엔진을 끝내고 다시 열어 뽑는다. 저장은 뒤에서 돌고 yixindb 의 scan 은 그사이 들어온 수정(pendingOps)을 보지
 * 않아, 바로 뽑으면 저장과 겹친 수정이 CSV 에서만 빠진다.
 * 끝으로 ZDB → .db 내보내기와 .db → ZDB 자동 변환을 왕복하고 원본이 남는지 본다.
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(`--${k}`) ? Number(argv[argv.indexOf(`--${k}`) + 1]) : d);
const exe = resolve(argv[0]);
const work = resolve(argv[1]);

function run(type, dir, commands) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "config.toml"),
    `[general]\nmessage_mode = "brief"\n[database]\nenable_by_default = false\ntype = "${type}"\nurl = "t.db"\n[database.yixindb]\njournal = true\nnum_backups_on_save = 0\n`,
  );
  const r = spawnSync(exe, ["--config", "config.toml"], {
    cwd: dir,
    input: `${commands.join("\n")}\nEND\n`,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    timeout: 60_000,
  });
  if (r.status !== 0)
    throw new Error(
      `${type}: 끝 코드 ${r.status} ${r.signal ?? ""}\n${r.stdout.slice(-800)}${r.stderr.slice(-800)}`,
    );
  return r.stdout
    .split(/\r?\n/)
    .filter((l) => !/ms\.|DATABASE (LOAD|SAVE|CONVERTED|JOURNAL)|Opening|Load(ed)? /.test(l));
}

function script(seed, phase) {
  let s = seed * 7919 + phase * 104729 + 1;
  const rnd = (n) => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) % n;
  const size = [15, 15, 13, 20][seed % 4];
  const out = [`START ${size}`, `INFO RULE ${[4, 0, 1][seed % 3]}`, "INFO USEDATABASE 1"];
  // 패스는 «첫 수가 패스» 인 판으로만 넣는다. yixindb 는 돌 자리가 같고 흑백 나눔만 다른 두 국면을 한 키로 보므로
  // (databaseKeyCompare), 보통 국면과 섞으면 엉뚱한 기록을 고친다. ZDB 는 둘을 나눠 둔다.
  const root = seed % 3 === 0 ? ["-1,-1"] : [];
  const seen = [root];
  const text = (p) => p.map((c) => `${c}\n`).join("");
  for (let i = 0; i < 260; i++) {
    const base = seen[rnd(seen.length)];
    const c = `${2 + rnd(size - 4)},${2 + rnd(size - 4)}`;
    const p = base.length < 14 && !base.includes(c) ? [...base, c] : base;
    seen.push(p);
    const k = rnd(100);
    if (k < 60)
      out.push(
        `YXEDITTVDDATABASE ${1 + rnd(7)} ${["-1", "87", "76", "68", "1", "2"][rnd(6)]} ${rnd(2000) - 1000} ${rnd(60)}\n${text(p)}DONE`,
      );
    else if (k < 72) out.push(`YXEDITTEXTDATABASE "글 ${rnd(99)}, note"\n${text(p)}DONE`);
    else if (k < 80) out.push(`YXDELETEDATABASEONE\n${text(p)}DONE`);
    else if (k < 82)
      out.push(`YXDELETEDATABASEALL ${["WL", "WLRECURSIVE", "NONWL"][rnd(3)]}\n${text(p)}DONE`);
    else if (k < 90) out.push(`YXQUERYDATABASEALL\n${text(p)}DONE`);
    else if (k < 95) out.push("YXSAVEDATABASE");
    else if (k < 97) out.push("YXCOMPACTDATABASE");
    else out.push("INFO USEDATABASE 0", "INFO USEDATABASE 1");
  }
  return out;
}

const same = (a, b, what) => {
  if (a === b) return;
  const [x, y] = [a.split("\n"), b.split("\n")];
  const i = x.findIndex((l, j) => l !== y[j]);
  throw new Error(`${what}: ${i + 1}번째 줄 다름\n  yixindb ${x[i]}\n  zdb     ${y[i]}`);
};
const dump = ["START 15", "INFO USEDATABASE 1", "YXDBTOTXTALL\nout.csv"];
let rows = 0;
for (let seed = opt("from", 1), end = seed + opt("seeds", 6); seed < end; seed++) {
  const y = join(work, `y${seed}`);
  const z = join(work, `z${seed}`);
  for (const d of [y, z]) rmSync(d, { recursive: true, force: true });
  for (let phase = 0; phase < 3; phase++) {
    const cmds = script(seed, phase);
    same(
      run("yixindb", y, cmds).join("\n"),
      run("zdb", z, cmds).join("\n"),
      `씨앗 ${seed}.${phase} 출력`,
    );
    run("yixindb", y, dump);
    run("zdb", z, dump);
    const csv = readFileSync(join(y, "out.csv"), "utf8");
    same(csv, readFileSync(join(z, "out.csv"), "utf8"), `씨앗 ${seed}.${phase} CSV`);
    rows += csv.split("\n").length - 2;
    // 끊긴 꼬리: 다음 열기가 버려야 한다
    if (existsSync(join(z, "t.db.journal")))
      appendFileSync(join(z, "t.db.journal"), "BLJK\x40\0\0\0tail");
  }
  // 왕복: ZDB → .db → (yixindb 로 열기, ZDB 로 자동 변환)
  run("zdb", z, ["START 15", "INFO USEDATABASE 1", "YXEXPORTDATABASE\nexport.db"]);
  const want = readFileSync(join(z, "out.csv"), "utf8");
  for (const type of ["yixindb", "zdb"]) {
    const d = join(work, `r${seed}${type}`);
    rmSync(d, { recursive: true, force: true });
    mkdirSync(d, { recursive: true });
    copyFileSync(join(z, "export.db"), join(d, "t.db"));
    run(type, d, dump);
    same(want, readFileSync(join(d, "out.csv"), "utf8"), `씨앗 ${seed} 왕복 ${type}`);
    if (type === "zdb") {
      const kept = readFileSync(
        join(d, existsSync(join(d, "t.db.yixindb")) ? "t.db.yixindb" : "t.db"),
      );
      if (!kept.equals(readFileSync(join(z, "export.db"))))
        throw new Error("변환하면서 원본이 바뀜");
    }
  }
}
console.log(`통과: 씨앗 ${opt("seeds", 6)}개, 견준 기록 ${rows}개`);
