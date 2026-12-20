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
 *     [--variant now|early|over1]   옮기는 규칙(`VARIANTS`). 판 번호 · 씨앗이 같아 규칙끼리 같은 판을 짝지어 견줘요.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADAPT,
  ADAPTIVE,
  adaptStep,
  adaptiveValue,
  adaptiveDefinition,
  nearestLevel,
  newAdaptState,
  nextRemembered,
  startLevel,
  type AdaptRules,
  type AdaptiveBot,
} from "../../src/core/bots/adaptive";
import { Grid, colorToMove } from "../../src/core/bots/grid";
import { levelOf, ratingOf } from "../../src/core/bots/levels";
import {
  NoMoveError,
  chooseMove,
  newBotGameState,
  withoutVision,
  type BotGameState,
} from "../../src/core/bots/policy";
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
/**
 * 옮기는 규칙(2026-12-19 알려진 문제 «적응형 첫 판»): `now` 는 앱의 규칙, `early` 는 문턱 1 → 0.5 로짓(약 62%)으로 판이
 * 기울기 전에 옮기기, `over1` 은 그에 더해 판 안에서 범위 밖 한 단계까지.
 */
const VARIANTS: Record<string, AdaptRules> = {
  now: ADAPT,
  early: { ...ADAPT, swing: 0.5 },
  over1: { ...ADAPT, swing: 0.5, overshoot: 1 },
  // 다음 판의 시작 단계(2026-12-20 셋째 판부터 두 묶음): 끝 단계 대신 시작 단계에서 · 한 판에 한 단계까지.
  start: { ...ADAPT, carry: "start" },
  step1: { ...ADAPT, carry: "step1" },
};
const RULES = VARIANTS[opt("variant") ?? "now"];
if (!RULES) throw new Error(`모르는 규칙: ${opt("variant")}`);
const out = resolve(opt("out") ?? "work/arena/adaptive");
mkdirSync(out, { recursive: true });
const file = join(out, `adaptive-${part}.jsonl`);

const openings = (
  JSON.parse(readFileSync(join(ROOT, "bench/sprt/openings-balanced.json"), "utf8")) as {
    openings: { name: string; moves: [number, number][] }[];
  }
).openings;

interface Spec {
  /** 판 번호(연속 판의 첫 판). 연속 판은 id, id + 1, … 이다. */
  id: number;
  bot: string;
  opp: number;
  start: "known" | "fresh";
  /** 첫 판에서 봇이 흑인가(판마다 바꾼다). */
  botBlack: boolean;
  /** 판마다의 개시. */
  openings: number[][];
}

export interface AdaptiveResult {
  id: number;
  bot: string;
  opp: number;
  start: "known" | "fresh";
  /** 연속 판에서 몇 번째 판인가(0부터). */
  game: number;
  botBlack: boolean;
  opening: number[];
  startLevel: number;
  /** 봇 쪽 점수. */
  botScore: number;
  /** 봇 수마다의 단계(둔 단계). */
  path: number[];
  /** 판이 끝났을 때의 단계(마지막 봇 수 뒤에 옮긴 것까지, 앱의 `g.adaptive.level`). */
  endLevel?: number;
  moves: number[];
}

/**
 * 적응형 봇마다 상대 단계 다섯(범위 아래 밖 · 아래 끝 · 가운데 · 위 끝 · 위 밖) × 시작 두 가지 × `PAIRS` 묶음. 한 묶음은
 * `SERIES` 판을 잇달아 둔다: 둘째 판부터는 앱처럼 지난 판의 끝 단계와 결과로 시작 단계를 정한다(`nextRemembered`).
 */
const SERIES = Number(opt("series") ?? 4);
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
          const ops = Array.from({ length: SERIES }, (_, g) =>
            openings[(p * SERIES + g) % openings.length]!.moves.map(([x, y]) => y * 15 + x),
          );
          out.push({ id, bot: b.id, opp, start, botBlack: p % 2 === 0, openings: ops });
          id += SERIES;
        }
  }
  return out;
}

async function play(
  s: Spec,
  game: number,
  startLevel: number,
  engine: ReturnType<typeof nativePort>,
): Promise<AdaptiveResult> {
  const b = ADAPTIVE.find((x) => x.id === s.bot) as AdaptiveBot;
  const oppDef = arenaBot(LEVELS[s.opp - 1]!.bot);
  const botBlack = game % 2 === 0 ? s.botBlack : !s.botBlack;
  let ad = newAdaptState(startLevel);
  const seeds = gameSeeds(s.id + game);
  const rngs = [seededRng(seeds[0]), seededRng(seeds[1])];
  const states: BotGameState[] = [newBotGameState(), newBotGameState()];
  const opening = s.openings[game]!;
  const moves: Move[] = opening.map((k) => fromKey(k, 15));
  const grid = Grid.fromMoves(moves, 15);
  const botSide = botBlack ? 0 : 1;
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
    states[k] = d.state;
    const n = moves.length;
    grid.set(d.move.x, d.move.y, colorToMove(n));
    moves.push(d.move);
    if (isBot) {
      const prev = ad.level;
      ad = adaptStep(b, ad, { ply: n, value: await adaptiveValue(prev, d, moves, engine) }, RULES);
      // 앱처럼 단계가 바뀌면 시야를 새 단계의 값으로 다시 뽑는다.
      if (ad.level !== prev) states[k] = withoutVision(states[k]!);
    }
    if (threatsAt(grid, d.move).some((t) => t.kind === "five")) {
      black = k === 0 ? 1 : 0;
      break;
    }
  }
  return {
    id: s.id + game,
    bot: s.bot,
    opp: s.opp,
    start: s.start,
    game,
    botBlack,
    opening,
    startLevel,
    botScore: botBlack ? black : 1 - black,
    path: ad.path,
    endLevel: ad.level,
    moves: moves.map((m) => moveKey(m, 15)),
  };
}

const all = specs().filter((g) => pairOf(g.id) % parts === part);
const done = new Map(readLines<AdaptiveResult>(file).map((g) => [g.id, g]));
const t0 = Date.now();
let games = 0;
await pool(
  slots,
  all,
  () => wasmEngine(ROOT),
  async (e, s) => {
    const b = ADAPTIVE.find((x) => x.id === s.bot) as AdaptiveBot;
    let level =
      s.start === "known"
        ? nearestLevel(b, ratingOf(levelOf(s.opp).bot))
        : startLevel(b, null, null);
    for (let g = 0; g < SERIES; g++) {
      const r = done.get(s.id + g) ?? (await play(s, g, level, nativePort(e)));
      if (!done.has(r.id)) {
        appendFileSync(file, JSON.stringify(r) + "\n");
        games++;
      }
      // 앱: 지난 판의 끝 단계와 사람 쪽 결과로 다음 판의 시작 단계(`nextRemembered`).
      level = nextRemembered(
        b,
        { start: r.startLevel, level: r.endLevel ?? r.path.at(-1) ?? r.startLevel },
        1 - r.botScore,
        RULES,
      );
    }
  },
);
console.log(`적응형 ${games}판 · ${((Date.now() - t0) / 60_000).toFixed(1)}분`);
process.exit(0);
