/**
 * 옮겨 적은 대회 기보 검사(손 · 화면 캡처에서 옮긴 판). 판마다 끝 국면을 엔진에 물어 기록된 승자 쪽이 이기는지,
 * 그리고 판 중간에 엔진 평가가 갑자기 뒤집히는 수(잘못 읽은 수일 수 있음)를 표시한다.
 *
 *   pnpm exec tsx scripts/players/check-games.ts --in work/am15/games.jsonl --engine work/b1h/engine/pbrain-rapfi.exe
 *
 * 판 파일(jsonl, 한 줄에 한 판): { id, black, white, result: "B"|"W"|"D", moves: "h8 i9 …" }. 선수 자료라 work/ 에 둔다.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Engine } from "../../bench/sprt/engine.mjs";
import { fromLabel, moveKey } from "../../src/core/model/move";
import { querier } from "../b1h/query";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const nodes = Number(opt("nodes", "300000"));
const games = readFileSync(resolve(opt("in")), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const exe = resolve(opt("engine"));
const e = new Engine({ name: "check", cmd: exe, cwd: dirname(exe) });
await e.start({ boardSize: 15, rule: 4 });
const q = querier(e);

/** 둘 차례 쪽 값(ev 는 -10000~10000 근처, mate 는 부호 있는 수). 흑 쪽으로 바꿔 낸다. */
const blackView = (r: Awaited<ReturnType<typeof q.search>>, ply: number) => {
  const top = r.c[0];
  if (!top) return { ev: 0, mate: null as number | null };
  const s = ply % 2 === 0 ? 1 : -1;
  return { ev: (top[1] ?? 0) * s, mate: top[2] === null ? null : top[2] * s };
};

for (const g of games) {
  const mv = (g.moves as string).split(/\s+/).map((t) => fromLabel(t));
  if (mv.some((m) => !m)) {
    console.log(g.id, "읽을 수 없는 칸");
    continue;
  }
  const cells = mv.map((m) => moveKey(m!));
  const flags: string[] = [];
  const xy = mv.map((m) => [m!.x, m!.y] as [number, number]);
  for (let i = 0; i < xy.length; i += 2) {
    const fb = await e.forbidden(xy.slice(0, i));
    if (fb.some(([x, y]) => x === xy[i]![0] && y === xy[i]![1])) flags.push(`${i + 1}수 흑 금수`);
  }
  const endFb =
    xy.length % 2 === 0
      ? (await e.forbidden(xy)).map(([x, y]) => String.fromCharCode(65 + x) + (15 - y))
      : [];
  let prev: number | null = null;
  let endEv = 0;
  let endMate: number | null = null;
  for (let i = 4; i <= cells.length; i++) {
    const r = await q.search(cells.slice(0, i), i === cells.length ? nodes * 4 : nodes, 1);
    const v = blackView(r, i);
    const ev = v.mate !== null ? Math.sign(v.mate || (i % 2 ? 1 : -1)) * 10000 : v.ev;
    // 수 i 를 둔 쪽(i-1 번째 수: 짝수 인덱스=흑)에게 크게 불리하게 뒤집힌 수
    if (prev !== null && i < cells.length) {
      const mover = (i - 1) % 2 === 0 ? 1 : -1;
      if ((prev - ev) * mover > 4000)
        flags.push(`${i}수 ${g.moves.split(/\s+/)[i - 1]} (${prev}→${ev})`);
    }
    prev = ev;
    if (i === cells.length) {
      endEv = v.ev;
      endMate = v.mate;
    }
  }
  const want = g.result === "B" ? 1 : g.result === "W" ? -1 : 0;
  const got = endMate !== null ? Math.sign(endMate) : Math.abs(endEv) < 300 ? 0 : Math.sign(endEv);
  const ok = want === got || (endMate === null && want * endEv > 0);
  console.log(
    `${g.id} ${g.black}-${g.white} 기록 ${g.result} | 끝 국면 흑 기준 ev ${endEv}${endMate !== null ? ` mate ${endMate}` : ""} ${ok ? "맞음" : "확인 필요"}${endFb.length ? ` | 흑 차례 금수점 ${endFb.join(" ")}` : ""}${flags.length ? ` | 표시: ${flags.join(", ")}` : ""}`,
  );
}
await e.stop();
process.exit(0);
