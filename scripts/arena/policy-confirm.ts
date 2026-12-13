/**
 * 중반 확인 읽기(`policy.ts` 의 `MID_GUARD`)를 `fit-skill.ts` 가 판 없이 맞추도록, 봇 후보 자료(`policy-score.ts`)의 국면마다
 * 모든 단계의 후보를 **두고 다시 읽은 값**을 모은다(배포 WASM, 봇과 같은 질의). 노드 수 여럿을 한 번에 읽어 속도와
 * 거르는 힘을 견줄 수 있다.
 *
 *   pnpm exec tsx scripts/arena/policy-confirm.ts --games work/arena/curve-check --policy work/arena/policy-dl,work/arena/policy-dl2 \
 *     [--nodes 4000,8000,12000] [--part 0/4] [--engines 8] [--out work/arena/confirm]
 *
 * 한 줄 = 한 국면: { id, i, v: { "<노드>": { "<칸>": 봇 쪽 값 } } }. 이어 돌릴 수 있다.
 */
import { appendFileSync, mkdirSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { candidatesOf, placementsFor } from "../../src/core/bots/engine-port";
import { rawValue } from "../../src/core/bots/values";
import { fromKey } from "../../src/core/model/move";
import { nativePort } from "../bot-native-port";
import type { GameResult } from "./game";
import { pairOf } from "./plans";
import type { PolicyRec } from "./policy-score";
import { pool, readLines, wasmEngine } from "./pool";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const NODES = opt("nodes", "4000,8000,12000").split(",").map(Number);
const [part, parts] = opt("part", "0/1").split("/").map(Number) as [number, number];
const out = resolve(opt("out", "work/arena/confirm"));
mkdirSync(out, { recursive: true });
const file = join(out, `confirm-${part}.jsonl`);

const files = (dir: string, re: RegExp) =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => re.test(f.split(/[\\/]/).pop()!))
    .map((f) => join(dir, f));
const games = new Map(
  files(resolve(opt("games")), /^games-\d+\.jsonl$/)
    .flatMap((f) => readLines<GameResult>(f))
    .map((g) => [g.id, g]),
);
/** 국면 → 모든 단계 후보의 칸. */
const cells = new Map<string, Set<number>>();
for (const d of opt("policy").split(","))
  for (const f of files(resolve(d), /^policy-\d+\.jsonl$/))
    for (const r of readLines<PolicyRec>(f)) {
      if (pairOf(r.id) % parts !== part) continue;
      const k = `${r.id}:${r.i}`;
      const set = cells.get(k) ?? new Set<number>();
      cells.set(k, set);
      for (const c of Object.values(r.a)) for (const [m] of c) set.add(m);
    }
const done = new Set(readLines<{ id: number; i: number }>(file).map((r) => `${r.id}:${r.i}`));
const todo = [...cells].filter(([k]) => !done.has(k));
console.log(
  `국면 ${cells.size}개 중 ${todo.length}개, 다시 읽기 ${todo.reduce((s, [, c]) => s + c.size, 0) * NODES.length}번`,
);

const t0 = Date.now();
let n = 0;
await pool(
  Number(opt("engines", String(availableParallelism()))),
  todo,
  () => wasmEngine(resolve(".")),
  async (e, [k, set]) => {
    const port = nativePort(e);
    const [id, i] = k.split(":").map(Number) as [number, number];
    const moves = games
      .get(id)!
      .moves.slice(0, i)
      .map((c) => fromKey(c, 15));
    const v: Record<string, Record<string, number>> = {};
    for (const nodes of NODES) {
      v[nodes] = {};
      for (const c of set) {
        const r = await port.search(placementsFor([...moves, fromKey(c, 15)]), { nodes, nbest: 1 });
        const reply = candidatesOf(r)[0];
        v[nodes]![c] = reply ? -rawValue(reply) : 0;
      }
    }
    appendFileSync(file, JSON.stringify({ id, i, v }) + "\n");
    if (++n % 200 === 0)
      console.log(`${n}/${todo.length} · ${((Date.now() - t0) / 60_000).toFixed(1)}분`);
  },
);
console.log(`끝 ${n}국면 · ${((Date.now() - t0) / 60_000).toFixed(1)}분`);
process.exit(0);
