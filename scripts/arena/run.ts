/**
 * 아레나 실행 — 대진표(`plans.ts`)의 한 몫을 엔진 여러 개로 나눠 두고, 바라면 봇이 둔 수를 기준 엔진으로 채점한다.
 *
 *   pnpm exec tsx scripts/arena/run.ts --plan ladder --part 0/8 --engines 4 --out work/arena/ladder
 *   … --score <네이티브 pbrain 1387d113> [--score-nodes 3000000]     채점만 더(판은 파일에서 읽는다)
 *   … --score <pbrain> --games-from work/arena/final                   다른 대진표가 둔 판에서 이 대진표의 판만 골라 채점
 *   … --score <pbrain> --score-bots 2477x5g,bot:yeou@… --score-plies 15-29   그 봇이 둘 차례 · 그 수 번호(0부터)만 채점
 *                                                                   (값을 쓰는 잣대만 볼 때 채점 시간을 줄인다)
 *   … --native <pbrain>                                             WASM 대신 네이티브로(개발 PC 에서 흐름만 볼 때)
 *   … --trace                                                       수마다의 판단을 trace-<몫>.jsonl 에 더(`game.ts` TraceRow)
 *
 * 대국 엔진은 앱이 쓰는 배포 WASM(`public/engine`, single-simd128)이다. 배포 글루가 Node 에서도 그대로 떠서
 * (`bench/sprt/wasm-pbrain.mjs`) 따로 빌드하지 않는다. V8 은 최적화 단계만 쓴다(`--no-liftoff`): AVX 없는 x64 에서
 * 기초 단계가 값을 틀리게 낸다(§2).
 *
 * 채점은 B1h 와 같은 잣대 · 순서(1차 훑기 → 본 채점 후보 6 → 후보 밖이면 둔 뒤 국면)라 사람 통계와 바로 견줄 수 있다.
 * 끝난 판은 한 줄씩 붙여, 멈춰도 이어서 돈다.
 */
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../../bench/sprt/engine.mjs";
import { DEFAULT_PARAMS, decidedByQuick, type PosRec } from "../b1h/common";
import { querier } from "../b1h/query";
import { nativePort } from "../bot-native-port";
import { playGame, type GameResult, type TraceRow } from "./game";
import { pairOf, plan } from "./plans";
import { WASM_FILE, pool, readLines, sha, wasmEngine } from "./pool";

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
const traceFile = args.includes("--trace") ? join(out, `trace-${part}.jsonl`) : null;
const specs = plan(name).filter((g) => pairOf(g.id) % parts === part);

export interface ScoreRec {
  id: number;
  p: PosRec[];
}

const t0 = Date.now();
const minutes = () => ((Date.now() - t0) / 60_000).toFixed(1);
const scoreExe = opt("score");
if (!scoreExe) {
  const native = opt("native");
  const wasm = join(ROOT, WASM_FILE);
  const done = new Set(readLines<GameResult>(gamesFile).map((g) => g.id));
  const todo = specs.filter((g) => !done.has(g.id));
  let moves = 0;
  await pool(
    slots,
    todo,
    () =>
      native
        ? new Engine({ name: "arena", cmd: resolve(native), cwd: dirname(resolve(native)) })
        : wasmEngine(ROOT),
    async (e, spec) => {
      const rows: TraceRow[] | undefined = traceFile ? [] : undefined;
      const r = await playGame(spec, nativePort(e), rows);
      moves += r.moves.length - spec.opening.length;
      if (traceFile) appendFileSync(traceFile, JSON.stringify({ id: r.id, t: rows }) + "\n");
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
  const from = opt("games-from");
  const want = new Set(specs.map((g) => g.id));
  const games = from
    ? (readdirSync(resolve(from), { recursive: true }) as string[])
        .filter((f) => /(^|[\\/])games-\d+\.jsonl$/.test(f))
        .flatMap((f) => readLines<GameResult>(join(resolve(from), f)))
        .filter((g) => want.has(g.id))
    : readLines<GameResult>(gamesFile);
  if (games.length < specs.length)
    throw new Error(`판이 모자라요: ${games.length}/${specs.length}`);
  const onlyBots = opt("score-bots")?.split(",").filter(Boolean);
  const [plyLo, plyHi] = (opt("score-plies") ?? "0-999").split("-").map(Number) as [number, number];
  const scored = (g: GameResult, i: number) =>
    i >= plyLo &&
    i <= plyHi &&
    (!onlyBots ||
      onlyBots.some((x) => {
        const bot = i % 2 === 0 ? g.black : g.white;
        // 명단 봇은 id 만 줘도 된다(`yeou` → `bot:yeou@…`).
        return bot === x || bot.startsWith(`bot:${x}@`);
      }));
  const done = new Set(readLines<ScoreRec>(scoresFile).map((g) => g.id));
  const todo = games.filter((g) => !done.has(g.id));
  let full = 0;
  await pool(
    slots,
    todo,
    () => new Engine({ name: "score", cmd: exe, cwd: dirname(exe) }),
    async (e, g) => {
      const q = querier(e);
      const rec: ScoreRec = { id: g.id, p: [] };
      for (let i = Math.max(P.minPly, g.opening.length); i < g.moves.length; i++) {
        if (!scored(g, i)) continue;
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
