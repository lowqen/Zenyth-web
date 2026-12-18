/**
 * 옮겨 적은 대회 기보 채점 — B1h 와 같은 엔진 · 설정(네이티브 pbrain, 본 채점 300만 노드 · 후보 6)으로 모든 국면을 본다.
 * 판이 적어서 국면 하나를 일 하나로 나눠 코어를 다 쓴다. 깊이 확인으로 결판나지 않은 국면은 모두 네 배 노드(dp)도 본다.
 *
 *   pnpm exec tsx scripts/players/score-games.ts --in work/am15/moves.jsonl --engine work/b1h/engine/pbrain-rapfi.exe \
 *     --out work/am15/score [--engines 8] [--nodes 3000000] [--from 1]
 *
 * 입력(jsonl, 한 줄에 한 판): { id, moves: "h8 i9 …" } — 이름은 넣지 않는다. 출력: out/pos.jsonl(국면마다, 이어 돌리기용)과
 * out/games.jsonl({ id, p: PosRec[] }, arena 채점과 같은 꼴). 같은 국면 · 같은 노드면 늘 같은 값이라 끊겨도 이어서 돈다.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Engine } from "../../bench/sprt/engine.mjs";
import { fromLabel, moveKey } from "../../src/core/model/move";
import { pool, readLines } from "../arena/pool";
import { DEFAULT_PARAMS, decidedByQuick, type PosRec } from "../b1h/common";
import { querier } from "../b1h/query";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const P = { ...DEFAULT_PARAMS, nodes: Number(opt("nodes", "3000000")) };
const from = Number(opt("from", "1"));
const slots = Number(opt("engines", String(availableParallelism())));
const out = resolve(opt("out"));
const exe = resolve(opt("engine"));
mkdirSync(out, { recursive: true });
const posFile = join(out, "pos.jsonl");

const games = readLines<{ id: string; moves: string }>(resolve(opt("in"))).map((g) => {
  const mv = g.moves
    .trim()
    .split(/\s+/)
    .map((t) => fromLabel(t));
  if (mv.some((m) => !m)) throw new Error(`${g.id}: 읽을 수 없는 칸`);
  return { id: g.id, cells: mv.map((m) => moveKey(m!)) };
});
type Job = { id: string; cells: number[]; i: number };
const key = (id: string, i: number) => `${id}#${i}`;
const done = new Set(readLines<{ id: string; r: PosRec }>(posFile).map((x) => key(x.id, x.r.i)));
const jobs: Job[] = games.flatMap((g) =>
  Array.from({ length: g.cells.length - from }, (_, k) => ({
    id: g.id,
    cells: g.cells,
    i: from + k,
  })),
);
// 수가 긴 판부터 섞어 끝나는 때를 고르게: 국면은 독립이라 순서는 결과에 영향이 없다.
const todo = jobs.filter((j) => !done.has(key(j.id, j.i))).sort((a, b) => b.i - a.i);
const t0 = Date.now();
let n = 0;
console.log(`국면 ${jobs.length}개 · 남은 ${todo.length}개 · 엔진 ${slots}개 · ${P.nodes} 노드`);
await pool(
  slots,
  todo,
  () => new Engine({ name: "score", cmd: exe, cwd: dirname(exe) }),
  async (e, j) => {
    const q = querier(e);
    const pre = j.cells.slice(0, j.i);
    const r: PosRec = { i: j.i, q: await q.search(pre, P.quickNodes, 2) };
    if (!decidedByQuick(r.q, P)) {
      r.f = await q.search(pre, P.nodes, P.nbest);
      if (!r.f.c.some((c) => c[0] === j.cells[j.i]))
        r.ch = await q.search(j.cells.slice(0, j.i + 1), P.nodes, 1);
      r.dp = await q.search(pre, P.nodes * 4, P.nbest);
    }
    appendFileSync(posFile, JSON.stringify({ id: j.id, r }) + "\n");
    if (++n % 100 === 0)
      console.log(`  ${n}/${todo.length} · ${((Date.now() - t0) / 60000).toFixed(1)}분`);
  },
);
const byGame = new Map<string, PosRec[]>();
for (const x of readLines<{ id: string; r: PosRec }>(posFile)) {
  const a = byGame.get(x.id) ?? [];
  if (!a.some((p) => p.i === x.r.i)) a.push(x.r);
  byGame.set(x.id, a);
}
writeFileSync(
  join(out, "games.jsonl"),
  games
    .map((g) => JSON.stringify({ id: g.id, p: (byGame.get(g.id) ?? []).sort((a, b) => a.i - b.i) }))
    .join("\n") + "\n",
);
writeFileSync(
  join(out, "meta.json"),
  JSON.stringify({ nodes: P.nodes, deep: P.nodes * 4, nbest: P.nbest, from }),
);
console.log(`끝: ${jobs.length}국면 · ${((Date.now() - t0) / 60000).toFixed(1)}분`);
process.exit(0);
