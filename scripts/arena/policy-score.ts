/**
 * 끝난 아레나 판의 국면에서 노드 단계마다 봇이 «고를 수 있는 수»를 모두 채점한다. `fit-skill.ts` 가 여기에 s · c 를 맞춘다.
 *
 *   pnpm exec tsx scripts/arena/policy-score.ts --in <games·scores 폴더> --part 0/18 --out work/arena/policy \
 *     --levels 200x8,60000x6 --score <네이티브 pbrain 1387d113> [--prior <앞선 policy 폴더>] [--engines 4] \
 *     [--score-nodes 3000000]
 *
 * 1. 배포 WASM 에 단계(노드 x 후보 수)마다 물어 후보를 얻는다(앱 · 아레나와 같은 길).
 * 2. 기준 엔진의 본 채점 후보 6개에 없는 수는 둔 뒤 국면을 채점한다(`run.ts` 채점과 같은 순서).
 *    `--prior` 의 채점에 있는 수는 다시 채점하지 않는다.
 * 끝난 국면은 한 줄씩 붙여 이어 돈다.
 *
 * `--mid`: 중반(16 ~ 60수) 팽팽한 국면(채점 승률 25 ~ 75%)만 — 중반 확인 읽기의 «터짐»을 봇이 실제로 닿는 국면에서
 * 재려고(`fit-guard.ts --mid-in`, 2026-12-13).
 *
 * `--keep 1,0.5,0.3`: 단계(초반 5~14수 · 중반 15~29 · 그 뒤)마다 국면을 이 비율만 남긴다(판 번호 · 수 번호의 해시라 어느
 * 파트 · 다시 돌려도 같은 국면). 자유 렌주 · 타라구치-10 판도 같은 규칙이다 — 전수 조사 판(`deep`)을 맞춤 국면으로 쓸 때
 * 초반을 다 남기고 중 · 후반을 줄여 시간을 맞춘다(docs/봇-전수조사-2026-12-14.md §3 A). `--keep-losing` 이면 기준 엔진
 * 후보에 지는 수(−M)가 있는 국면은 비율과 상관없이 다 남긴다(숨은 위협 · 터짐을 맞추려고).
 */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../../bench/sprt/engine.mjs";
import { candidatesOf, placementsFor } from "../../src/core/bots/engine-port";
import { Grid } from "../../src/core/bots/grid";
import { fromKey, isPass, moveKey, sameMove } from "../../src/core/model/move";
import { EV_SCALE } from "../../src/core/bots/values";
import { mix32, type PosRec, type SearchRec } from "../b1h/common";
import { querier } from "../b1h/query";
import { nativePort } from "../bot-native-port";
import type { GameResult } from "./game";
import { bestValue } from "./loss";
import { pairOf } from "./plans";
import { WASM_FILE, pool, readLines, sha, wasmEngine } from "./pool";

const SIZE = 15;
const args = process.argv.slice(2);
const opt = (k: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const [part, parts] = (opt("part") ?? "0/1").split("/").map(Number) as [number, number];
const slots = Number(opt("engines") ?? 0) || availableParallelism();
const nodes = Number(opt("score-nodes") ?? 3_000_000);
const src = resolve(opt("in")!);
const out = resolve(opt("out") ?? "work/arena/policy");
const MID = args.includes("--mid");
const KEEP = (opt("keep") ?? "1,1,1").split(",").map(Number) as [number, number, number];
const KEEP_LOSING = args.includes("--keep-losing");
const kept = (id: number, p: PosRec) =>
  (KEEP_LOSING && p.f!.c.some((c) => (c[2] ?? 0) < 0)) ||
  mix32(mix32(20261214, id), p.i) / 2 ** 32 < KEEP[p.i < 15 ? 0 : p.i < 30 ? 1 : 2];
const exe = resolve(opt("score")!);
mkdirSync(out, { recursive: true });

/** 한 국면: 노드 단계마다의 후보와, 본 채점 후보 밖인 수의 둔 뒤 채점. */
export interface PolicyRec {
  id: number;
  i: number;
  /** 단계(`노드x후보 수`) → 후보 [칸, ev, mate]. */
  a: Record<string, SearchRec["c"]>;
  /** 칸 → 둔 뒤 국면의 채점. */
  ch: Record<string, SearchRec>;
}

/** 이 파트가 맡는 판인가. */
const mine = (id: number) => pairOf(id) % parts === part;
const HEAD = /^\{"id":(\d+)[,}]/;

/**
 * 아티팩트를 받은 그대로의 하위 폴더도 읽는다. `keep` 이 있으면 줄 머리의 `{"id":N` 만 보고 거른 뒤에 푼다. 파트마다
 * 모든 파트의 판 · 채점(국면마다의 탐색 기록)을 통째로 풀던 것이 메모리와 시간의 대부분이었다. 머리가 그 꼴이 아닌
 * 줄은 풀어서 거른다(결과는 같다).
 */
const read = <T extends { id: number }>(
  prefix: string,
  from = src,
  keep?: (id: number) => boolean,
): T[] =>
  (readdirSync(from, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith(prefix) && f.endsWith(".jsonl"))
    .sort()
    .flatMap((f) => {
      const out: T[] = [];
      for (const l of readFileSync(join(from, f), "utf8").split("\n")) {
        if (!l) continue;
        const head = keep ? HEAD.exec(l) : null;
        if (head && !keep!(Number(head[1]))) continue;
        const r = JSON.parse(l) as T;
        if (!keep || keep(r.id)) out.push(r);
      }
      return out;
    });

interface Job {
  id: number;
  p: PosRec;
  moves: number[];
}
const games = new Map(read<GameResult>("games-", src, mine).map((g) => [g.id, g]));
const jobs: Job[] = [];
for (const s of read<{ id: number; p: PosRec[] }>("scores-", src, mine)) {
  const g = games.get(s.id)!;
  for (const p of s.p) {
    const b = bestValue(p);
    if (b === null) continue;
    if (MID) {
      const w = 1 / (1 + Math.exp(-b / EV_SCALE));
      if (p.i < 16 || p.i >= 60 || w < 0.25 || w > 0.75) continue;
    }
    if (!kept(s.id, p)) continue;
    jobs.push({ id: s.id, p, moves: g.moves });
  }
}
const askFile = join(out, `ask-${part}.jsonl`);
const outFile = join(out, `policy-${part}.jsonl`);
const key = (r: { id: number; i: number }) => `${r.id}:${r.i}`;
const t0 = Date.now();
const minutes = () => ((Date.now() - t0) / 60_000).toFixed(1);

type Ask = Pick<PolicyRec, "id" | "i" | "a">;
const asked = new Map(readLines<Ask>(askFile).map((r) => [key(r), r]));
const levels = opt("levels")!
  .split(",")
  .map((name) => {
    const m = /^(\d+)x(\d+)$/.exec(name);
    if (!m) throw new Error(`단계는 200x8 꼴이에요: ${name}`);
    return { name, nodes: Number(m[1]), nbest: Number(m[2]) };
  });
await pool(
  slots,
  jobs.filter((j) => !asked.has(key({ id: j.id, i: j.p.i }))),
  () => wasmEngine(ROOT),
  async (e, j) => {
    const port = nativePort(e);
    const moves = j.moves.slice(0, j.p.i).map((c) => fromKey(c, SIZE));
    const grid = Grid.fromMoves(moves, SIZE);
    const ban = j.p.i % 2 === 0 ? await port.forbidden(moves) : [];
    const rec: Ask = { id: j.id, i: j.p.i, a: {} };
    for (const { name, nodes, nbest } of levels) {
      const res = await port.search(placementsFor(moves), { nodes, nbest });
      rec.a[name] = candidatesOf(res)
        .filter(
          ({ move: m }) => !isPass(m) && grid.isEmpty(m.x, m.y) && !ban.some((b) => sameMove(b, m)),
        )
        .map((c) => [moveKey(c.move, SIZE), c.ev, c.mate]);
    }
    asked.set(key(rec), rec);
    appendFileSync(askFile, JSON.stringify(rec) + "\n");
  },
);
console.log(`후보 ${jobs.length}국면 · ${minutes()}분`);

const done = new Set(readLines<PolicyRec>(outFile).map(key));
const prior = new Map(
  opt("prior")
    ? read<PolicyRec>("policy-", resolve(opt("prior")!), mine).map((r) => [key(r), r.ch])
    : [],
);
let children = 0;
await pool(
  slots,
  jobs.filter((j) => !done.has(key({ id: j.id, i: j.p.i }))),
  () => new Engine({ name: "score", cmd: exe, cwd: dirname(exe) }),
  async (e, j) => {
    const q = querier(e);
    const rec: PolicyRec = { ...asked.get(key({ id: j.id, i: j.p.i }))!, ch: {} };
    const known = new Set(j.p.f!.c.map((c) => c[0]));
    for (const cell of new Set(Object.values(rec.a).flatMap((c) => c.map((x) => x[0])))) {
      if (known.has(cell)) continue;
      const old = prior.get(key(rec))?.[cell];
      if (old) rec.ch[cell] = old;
      else if (cell === j.moves[j.p.i] && j.p.ch) rec.ch[cell] = j.p.ch;
      else {
        rec.ch[cell] = await q.search([...j.moves.slice(0, j.p.i), cell], nodes, 1);
        children++;
      }
    }
    appendFileSync(outFile, JSON.stringify(rec) + "\n");
  },
);
writeFileSync(
  join(out, `policy-meta-${part}.json`),
  JSON.stringify({
    bot: sha(join(ROOT, WASM_FILE)),
    score: sha(exe),
    levels: levels.map((l) => l.name),
    nodes,
  }) + "\n",
);
console.log(`채점 ${jobs.length}국면 · 둔 뒤 ${children}국면 · ${minutes()}분`);
process.exit(0);
