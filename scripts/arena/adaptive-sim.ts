/**
 * 적응형 봇 모의 대국(2026-12-14 전수 조사, docs/봇-대국-설계.md §6 «적응형 봇»). 아레나 고리(`playBotGame`)는 판 안에서
 * 정의를 바꾸지 못해서, 앱의 대국 흐름(`playStore.ts`)과 같은 순서로 따로 둔다: 봇이 둘 때마다 그 단계의 정의
 * (`adaptiveDefinition`)로 고르고, 봇 상태(지각 실수 한도 · 시야 · 급변 기준값)는 단계가 바뀌어도 이어 쓰고, 둔 뒤
 * `adaptStep` 으로 단계를 옮긴다. 상대는 «사람» 대신 고정 세기의 엔진 단계다.
 *
 * 적응형 봇마다 상대 단계 다섯(범위 아래 밖 · 아래 끝 · 가운데 · 위 끝 · 위 밖)과 균형 개시 20쌍씩, 시작 단계 두 가지
 * (상대 레이팅을 아는 «추정 있음» = 가장 가까운 단계, «처음» = 범위 가운데).
 *
 *   pnpm exec tsx scripts/arena/adaptive-sim.ts --part 0/4 --engines 8 --out work/arena/adaptive
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADAPTIVE,
  adaptStep,
  adaptiveDefinition,
  nearestLevel,
  newAdaptState,
  type AdaptiveBot,
} from "../../src/core/bots/adaptive";
import { Grid, colorToMove } from "../../src/core/bots/grid";
import { levelOf, ratingOf } from "../../src/core/bots/levels";
import { NoMoveError, chooseMove, newBotGameState } from "../../src/core/bots/policy";
import { seededRng } from "../../src/core/bots/rng";
import { threatsAt } from "../../src/core/bots/shapes";
import { fromKey, moveKey, type Move } from "../../src/core/model/move";
import { nativePort } from "../bot-native-port";
import { arenaBot } from "./anchors";
import { gameSeeds } from "./game";
import { LEVELS } from "./levels";
import { pairOf } from "./plans";
import { pool, readLines, wasmEngine } from "./pool";

const args = process.argv.slice(2);
const opt = (k: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const [part, parts] = (opt("part") ?? "0/1").split("/").map(Number) as [number, number];
const slots = Number(opt("engines") ?? 0) || availableParallelism();
const PAIRS = Number(opt("pairs") ?? 20);
const out = resolve(opt("out") ?? "work/arena/adaptive");
mkdirSync(out, { recursive: true });
const file = join(out, `adaptive-${part}.jsonl`);

const openings = (
  JSON.parse(readFileSync(join(ROOT, "bench/sprt/openings-balanced.json"), "utf8")) as {
    openings: { name: string; moves: [number, number][] }[];
  }
).openings;

interface Spec {
  id: number;
  bot: string;
  opp: number;
  start: "known" | "fresh";
  botBlack: boolean;
  opening: number[];
}

export interface AdaptiveResult extends Spec {
  startLevel: number;
  /** 봇 쪽 점수. */
  botScore: number;
  /** 봇 수마다의 단계(둔 단계). */
  path: number[];
  moves: number[];
}

function specs(): Spec[] {
  const out: Spec[] = [];
  let id = 5_000_000;
  for (const b of ADAPTIVE) {
    const [lo, hi] = b.levels;
    const opps = [lo - 1, lo, Math.round((lo + hi) / 2), hi, hi + 1].filter(
      (n) => n >= 1 && n <= LEVELS.length,
    );
    for (const opp of opps)
      for (const start of ["known", "fresh"] as const)
        for (let p = 0; p < PAIRS; p++) {
          const o = openings[p % openings.length]!.moves.map(([x, y]) => y * 15 + x);
          out.push({ id: id++, bot: b.id, opp, start, botBlack: true, opening: o });
          out.push({ id: id++, bot: b.id, opp, start, botBlack: false, opening: o });
        }
  }
  return out;
}

async function play(s: Spec, engine: ReturnType<typeof nativePort>): Promise<AdaptiveResult> {
  const b = ADAPTIVE.find((x) => x.id === s.bot) as AdaptiveBot;
  const oppDef = arenaBot(LEVELS[s.opp - 1]!.bot);
  const startLevel =
    s.start === "known"
      ? nearestLevel(b, ratingOf(levelOf(s.opp).bot))
      : Math.round((b.levels[0] + b.levels[1]) / 2);
  let ad = newAdaptState(startLevel);
  const seeds = gameSeeds(s.id);
  const rngs = [seededRng(seeds[0]), seededRng(seeds[1])];
  const states = [newBotGameState(), newBotGameState()];
  const moves: Move[] = s.opening.map((k) => fromKey(k, 15));
  const grid = Grid.fromMoves(moves, 15);
  const botSide = s.botBlack ? 0 : 1;
  let black = 0.5;
  while (moves.length < 225) {
    const k = moves.length % 2;
    const isBot = k === botSide;
    const def = isBot ? adaptiveDefinition(b, ad.level) : oppDef;
    let d;
    try {
      d = await chooseMove({ moves, bot: def, rng: rngs[k]!, engine, state: states[k]! });
    } catch (e) {
      if (e instanceof NoMoveError) break;
      throw e;
    }
    const last = moves.at(-1);
    const humanThreats = last ? threatsAt(grid, last) : [];
    states[k] = d.state;
    const n = moves.length;
    grid.set(d.move.x, d.move.y, colorToMove(n));
    moves.push(d.move);
    if (isBot)
      ad = adaptStep(b, ad, {
        ply: n,
        value: d.value,
        humanThreats,
        botThreats: threatsAt(grid, d.move),
      });
    if (threatsAt(grid, d.move).some((t) => t.kind === "five")) {
      black = k === 0 ? 1 : 0;
      break;
    }
  }
  return {
    ...s,
    startLevel,
    botScore: s.botBlack ? black : 1 - black,
    path: ad.path,
    moves: moves.map((m) => moveKey(m, 15)),
  };
}

const all = specs().filter((g) => pairOf(g.id) % parts === part);
const done = new Set(readLines<AdaptiveResult>(file).map((g) => g.id));
const todo = all.filter((g) => !done.has(g.id));
const t0 = Date.now();
await pool(
  slots,
  todo,
  () => wasmEngine(ROOT),
  async (e, s) => {
    const r = await play(s, nativePort(e));
    appendFileSync(file, JSON.stringify(r) + "\n");
  },
);
console.log(`적응형 ${todo.length}판 · ${((Date.now() - t0) / 60_000).toFixed(1)}분`);
process.exit(0);
