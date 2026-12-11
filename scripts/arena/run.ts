/**
 * 아레나 실행 — 대진표(`plans.ts`)의 한 몫을 엔진 여러 개로 나눠 두고, 바라면 봇이 둔 수를 기준 엔진으로 채점한다.
 *
 *   pnpm exec tsx scripts/arena/run.ts --plan curve-check --part 0/16 --engines 4 --out work/arena/curve-check
 *   … --score <네이티브 pbrain 1387d113> [--score-nodes 3000000]     채점만 더(판은 파일에서 읽는다)
 *   … --native <pbrain>                                             WASM 대신 네이티브로(개발 PC 에서 흐름만 볼 때)
 *
 * 대국 엔진은 앱이 쓰는 배포 WASM(`public/engine`, single-simd128)이다. 배포 글루가 Node 에서도 그대로 떠서
 * (`bench/sprt/wasm-pbrain.mjs`) 따로 빌드하지 않는다. V8 은 최적화 단계만 쓴다(`--no-liftoff`): AVX 없는 x64 에서
 * 기초 단계가 값을 틀리게 낸다(§2).
 *
 * 채점은 B1h 와 같은 잣대 · 순서(1차 훑기 → 본 채점 후보 6 → 후보 밖이면 둔 뒤 국면)라 사람 통계와 바로 견줄 수 있다.
 * 끝난 판은 한 줄씩 붙여, 멈춰도 이어서 돈다.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../../bench/sprt/engine.mjs";
import { DEFAULT_PARAMS, decidedByQuick, type PosRec } from "../b1h/common";
import { querier } from "../b1h/query";
import { nativePort } from "../bot-native-port";
import { playGame, type GameResult } from "./game";
import { pairOf, plan } from "./plans";

const args = process.argv.slice(2);
const opt = (k: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const name = opt("plan")!;
const [part, parts] = (opt("part") ?? "0/1").split("/").map(Number) as [number, number];
const slots = Number(opt("engines") ?? 0) || availableParallelism();
const out = resolve(opt("out") ?? `work/arena/${name}`);
mkdirSync(out, { recursive: true });
const gamesFile = join(out, `games-${part}.jsonl`);
const scoresFile = join(out, `scores-${part}.jsonl`);
const specs = plan(name).filter((g) => pairOf(g.id) % parts === part);

export interface ScoreRec {
  id: number;
  p: PosRec[];
}

/** 끊긴 마지막 줄은 버린다. */
function readLines<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  const rows: T[] = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    if (!l) continue;
    try {
      rows.push(JSON.parse(l) as T);
    } catch {
      /* 끊긴 줄 */
    }
  }
  writeFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  return rows;
}

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** 일을 엔진 `slots` 개로 나눠 돌린다. 엔진이 죽으면 새로 띄워 두 번까지 다시 한다. */
async function pool<T>(
  jobs: T[],
  mk: () => Engine,
  work: (e: Engine, job: T) => Promise<void>,
): Promise<void> {
  const queue = [...jobs];
  const one = async () => {
    let e: Engine | null = null;
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
      for (let attempt = 0; ; attempt++) {
        try {
          if (!e) {
            e = mk();
            await e.start({ boardSize: 15, rule: 4 });
          }
          await work(e, job);
          break;
        } catch (err) {
          await e?.stop().catch(() => {});
          e = null;
          if (attempt >= 2) throw err;
          console.error(`  다시: ${String((err as Error).message)}`);
        }
      }
    }
    await e?.stop();
  };
  await Promise.all(Array.from({ length: Math.min(slots, jobs.length) }, one));
}

const t0 = Date.now();
const minutes = () => ((Date.now() - t0) / 60_000).toFixed(1);
const scoreExe = opt("score");
if (!scoreExe) {
  const native = opt("native");
  const wasm = join(ROOT, "public/engine/rapfi-single-simd128.wasm");
  const done = new Set(readLines<GameResult>(gamesFile).map((g) => g.id));
  const todo = specs.filter((g) => !done.has(g.id));
  let moves = 0;
  await pool(
    todo,
    () =>
      native
        ? new Engine({ name: "arena", cmd: resolve(native), cwd: dirname(resolve(native)) })
        : new Engine({
            name: "arena",
            cmd: process.execPath,
            args: [
              "--no-liftoff",
              join(ROOT, "bench/sprt/wasm-pbrain.mjs"),
              "--variant",
              "single-simd128",
            ],
            cwd: ROOT,
          }),
    async (e, spec) => {
      const r = await playGame(spec, nativePort(e));
      moves += r.moves.length - spec.opening.length;
      appendFileSync(gamesFile, JSON.stringify(r) + "\n");
    },
  );
  writeFileSync(
    join(out, `meta-${part}.json`),
    JSON.stringify({
      plan: name,
      engine: sha(native ? resolve(native) : wasm),
      node: process.version,
    }),
  );
  console.log(`대국 ${todo.length}판 · ${moves}수 · ${minutes()}분`);
} else {
  const exe = resolve(scoreExe);
  const P = { ...DEFAULT_PARAMS, nodes: Number(opt("score-nodes") ?? 3_000_000) };
  const games = readLines<GameResult>(gamesFile);
  if (games.length < specs.length)
    throw new Error(`판이 모자라요: ${games.length}/${specs.length}`);
  const done = new Set(readLines<ScoreRec>(scoresFile).map((g) => g.id));
  const todo = games.filter((g) => !done.has(g.id));
  let full = 0;
  await pool(
    todo,
    () => new Engine({ name: "score", cmd: exe, cwd: dirname(exe) }),
    async (e, g) => {
      const q = querier(e);
      const rec: ScoreRec = { id: g.id, p: [] };
      for (let i = Math.max(P.minPly, g.opening.length); i < g.moves.length; i++) {
        const pre = g.moves.slice(0, i);
        const pr: PosRec = { i, q: await q.search(pre, P.quickNodes, 2) };
        if (!decidedByQuick(pr.q, P)) {
          full++;
          pr.f = await q.search(pre, P.nodes, P.nbest);
          if (!pr.f.c.some((c) => c[0] === g.moves[i]))
            pr.ch = await q.search(g.moves.slice(0, i + 1), P.nodes, 1);
        }
        rec.p.push(pr);
      }
      appendFileSync(scoresFile, JSON.stringify(rec) + "\n");
    },
  );
  writeFileSync(
    join(out, `score-meta-${part}.json`),
    JSON.stringify({ engine: sha(exe), nodes: P.nodes }),
  );
  console.log(`채점 ${todo.length}판 · 본 채점 ${full}국면 · ${minutes()}분`);
}
process.exit(0);
