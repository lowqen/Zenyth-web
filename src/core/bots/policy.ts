import { center, isPass, sameMove, type Move } from "../model/move";
import type { BotDefinition } from "./definition";
import { filterBlind, hiddenBlockedBot, nearBotLast } from "./blind";
import { bookMove } from "./book";
import { blindPlacements, candidatesOf, placementsFor, type EnginePort } from "./engine-port";
import { balancedMoves } from "./five-table";
import { BLACK, EMPTY, WHITE, Grid, colorToMove, opponentOf, type Color } from "./grid";
import { heuristicCandidates } from "./heuristic";
import type { Rng } from "./rng";
import { classifyThreat, lapseProbability, type ThreatClass, type ThreatInfo } from "./salience";
import { applyStyle, pick, reganWeights, type StyleFeatures } from "./select";
import {
  RENJU,
  fivePoints,
  threatsAt,
  threatsIfPlaced,
  type FiveRule,
  type Threat,
} from "./shapes";
import { EV_SCALE, rawValue, type Candidate } from "./values";
import { guardLosses, valuesWithVision } from "./vision";

/**
 * 봇의 한 수(docs/봇-대국-설계.md §3.3). 순서:
 *   1. 바로 5 가 되면 둔다.
 *   2. 상대의 4 는 막는다 — 입문 봇은 정의의 `lapse.rates.four` 만큼 못 볼 수 있다.
 *   3. 후보: L 은 모양 점수, M · H 는 엔진(`YXNBEST`, 노드 상한).
 *   4. 지각 실수: 상대의 마지막 수가 위협을 만들었고(모양 또는 평가 급변) 판당 한도가 남았으면 확률로 «못 본 판»을
 *      엔진에 다시 묻는다(마지막 수 자리에 PASS). 봇의 4 를 막은 수는 놓치지 않는다.
 *   5. 승리 수순 시야 → Regan 선택 → 스타일 가중.
 *
 * 북이 있는 봇은 2 와 3 사이에서, 상대의 마지막 수가 위협을 만들지 않았으면 북의 수를 둔다(§3.3 의 1). 그 앞에서
 * 엔진 봇(M · H)은 4 · 5수에 5수 유불리 표의 «정확히 동등»인 수를 먼저 본다(`five-table.ts`).
 *
 * 초반 가드(`OPENING_GUARD`): 북 밖 1 ~ 8수에서 엔진 봇은 돌에 붙여(백은 흑 돌에서 1칸) 최선 · 준최선만 둔다.
 * 2수(백의 첫 수)는 입문 봇도 흑 첫 돌에 붙인다.
 *
 * 무작위는 모두 `rng` 하나에서 정해진 순서로 뽑는다. 같은 씨앗 + 같은 엔진 응답이면 같은 수다.
 * (WASM 엔진 응답 자체는 같은 노드에서도 갈릴 수 있다 — `scripts/joseki-facts.ts` 머리말의 측정.)
 */
export interface BotGameState {
  lapsesUsed: number;
  /**
   * 이 판의 승리 수순 시야(정수). 정의의 `vcfVision` 이 3.4 면 판마다 40% 로 4, 아니면 3 이다(§4.4 «계단 없애기»).
   * 첫 엔진 수에서 정해 판이 끝날 때까지 쓴다.
   */
  vision?: number | null;
  /** 지난 수에서 봇이 고른 수의 값(봇 쪽). 간접 위협(평가 급변)을 재는 데 쓴다. */
  lastValue: number | null;
}
export const newBotGameState = (): BotGameState => ({ lapsesUsed: 0, lastValue: null });

/**
 * 간접 위협(평가 급변)을 잴 때 값의 한도. 메이트 값(±20000)이 그대로 들어가면 «이기던 판에서 조금 덜 이김»이
 * 급변으로 읽힌다. 1000 ev ≈ 로짓 5(승률 99.3%).
 */
const SWING_CLAMP = 1000;
const clampEv = (v: number) => Math.max(-SWING_CLAMP, Math.min(SWING_CLAMP, v));

/**
 * 초반 가드. 북 밖 초반(봇이 두는 수가 `plies` 번째 이하)에서 엔진 봇(M · H)은 돌에 붙여 두고, 최선 · 준최선만 둔다.
 *
 *  - **거리**: 백은 흑 돌에서 체비쇼프 `whiteDist`(1, 직접 · 간접 붙임) 안, 흑은 아무 돌에서 `blackDist` 안.
 *  - **손실**: 엔진 1순위(`nodes`, 봇 탐색이 얕을 때만 따로 묻는다)와 거리 안 후보 중 봇 값이 좋은 것을 합쳐
 *    `probe` 개를 **두고 다시 읽어**(`nodes`, nbest 1) 그중 최선보다 `maxLoss`(승률 로짓) 넘게 나쁜 수는 고르지
 *    않는다. 문턱을 통과한 수는 `confirmNodes` 로 한 번 더 읽어 두 값 중 나쁜 쪽으로 다시 견준다. 고른 수의 값도
 *    다시 읽은 값이다.
 *  - 거리 안 엔진 후보가 없으면 거리 안 빈칸을 모양 점수로 채워 같은 방법으로 읽는다.
 *
 * 왜 다시 읽나(2026-12-13 진단): 8 ~ 14단계의 탐색(1.6 ~ 6.6천 노드, 후보 8 ~ 16개를 한 번에 — multipv)은 후보마다
 * 수백 노드뿐이라, 실제로 1 ~ 2.5 로짓 잃는 수를 «손실 0»으로 보곤 했다. 그래서 «거리 2 · 손실 1» 가드를 통과해
 * 2수가 2칸 떨어지고(8 ~ 12단계 2수의 75 ~ 100%), 4 · 6수가 크게 잃었다. 두고 읽은 값(1.2만 노드)은 같은 국면을
 * 4만 노드로 두고 읽은 값과 대개 0.3 로짓 안에서 맞는다(대칭인 수끼리도 0.6 까지는 어긋난다 — 엔진 잡음의 바닥).
 *
 * 입문(L)과 드문 수를 즐기는 북 봇(온도 음수, `미로`)은 빼고, 지각 실수 수도 건드리지 않는다. 2수의 붙임만은 입문도
 * 지킨다(`secondMoveGuardOn`).
 *
 * 북의 수(사람 기보)도 이 구간에서는 엔진에 한 번 물어, `bookMaxLoss` 넘게 잃으면 버리고 엔진 선택으로 간다. 나무는
 * 개시 규칙(RIF · 타라구치)으로 둔 판이 대부분이라, 자유 렌주에서는 바로 지는 수가 섞여 있었다.
 */
export const OPENING_GUARD = {
  plies: 8,
  whiteDist: 1,
  blackDist: 2,
  maxLoss: 0.3,
  probe: 4,
  nodes: 12_000,
  /** 손실 문턱을 통과한 수를 한 번 더 두고 읽는 노드 — 두 값 중 나쁜 쪽을 쓴다. */
  confirmNodes: 20_000,
  bookMaxLoss: 2,
} as const;

/** 드문 수를 즐기는 북 봇(온도 음수, `미로`)이 아니다. */
const plainOpener = (bot: BotDefinition) => (bot.book?.temperature ?? 1) >= 0;

export const openingGuardOn = (bot: BotDefinition, plies: number): boolean =>
  plies < OPENING_GUARD.plies && bot.tier !== "L" && plainOpener(bot);

/** 2수(백의 첫 수)를 흑 첫 돌에 붙이는가 — 입문 포함, `미로` 만 뺀다. */
export const secondMoveGuardOn = (bot: BotDefinition, plies: number): boolean =>
  plies === 1 && plainOpener(bot);

const cheb = (a: Move, b: Move) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** 초반 가드의 거리 조건. 백은 흑 돌에 붙이고, 흑은 아무 돌 가까이. 빈 판은 어디든. */
export function openingNear(moves: readonly Move[], m: Move): boolean {
  if (moves.length === 0) return true;
  if (colorToMove(moves.length) === WHITE)
    return moves.some((p, k) => k % 2 === 0 && cheb(p, m) <= OPENING_GUARD.whiteDist);
  return moves.some((p) => cheb(p, m) <= OPENING_GUARD.blackDist);
}

/** 거리 안 빈칸(엔진 후보가 하나도 거리 안에 없을 때). 모양 점수 순. */
function nearCells(grid: Grid, moves: readonly Move[], me: Color, ban: readonly Move[]) {
  return heuristicCandidates(grid, me, { forbidden: ban, limit: 64 }).filter((c) =>
    openingNear(moves, c.move),
  );
}

/**
 * 초반 가드를 적용한 후보 · 값 · 막음. 거리 안 후보를 `probe` 개까지 두고 다시 읽어 값을 바꾸고, 최선보다 `maxLoss`
 * 넘게 나쁜 수를 막는다. 후보는 거리 안에서 읽은 것만 남는다.
 */
export async function openingGuard(a: {
  moves: readonly Move[];
  grid: Grid;
  me: Color;
  cands: readonly Candidate[];
  values: readonly number[];
  banned: readonly boolean[] | null;
  engine: EnginePort;
  forbidden: readonly Move[];
  /** 봇 탐색의 노드 · 후보 수. 후보마다 `nodes` 넘게 읽었으면 엔진 1순위를 따로 묻지 않는다. */
  skill: { nodes: number; nbest: number };
}): Promise<{ cands: Candidate[]; values: number[]; banned: boolean[] }> {
  const order = a.cands
    .map((c, k) => ({ c, v: a.values[k]!, k }))
    .filter((x) => !a.banned?.[x.k] && openingNear(a.moves, x.c.move))
    .sort((x, y) => y.v - x.v)
    .map((x) => x.c);
  // 봇 탐색이 얕으면 진짜 최선이 상위 후보에서 빠질 수 있다 — 그러면 남은 것 중 «최선»이 0.6 로짓 잃는 수였다
  // (WASM, h8 i9 h7 h9 g9 뒤 g7 · 최선 i7). 엔진 1순위를 `nodes` 로 한 번 물어 읽을 후보 맨 앞에 둔다.
  if (a.skill.nodes / Math.max(1, a.skill.nbest) < OPENING_GUARD.nodes) {
    const r = await a.engine.search(placementsFor(a.moves), {
      nodes: OPENING_GUARD.nodes,
      nbest: 1,
    });
    const top = candidatesOf(r)[0];
    if (
      top &&
      !isPass(top.move) &&
      a.grid.isEmpty(top.move.x, top.move.y) &&
      !a.forbidden.some((f) => sameMove(f, top.move)) &&
      openingNear(a.moves, top.move)
    ) {
      const rest = order.filter((c) => !sameMove(c.move, top.move));
      order.splice(0, order.length, top, ...rest);
    }
  }
  let pool = order.slice(0, OPENING_GUARD.probe);
  // 엔진 후보가 거리 안에 없으면 모양 점수 칸 — 그 값은 엔진 값과 눈금이 달라 하나뿐이어도 두고 다시 읽는다.
  const engineValued = pool.length > 0;
  if (pool.length === 0)
    pool = nearCells(a.grid, a.moves, a.me, a.forbidden).slice(0, OPENING_GUARD.probe);
  if (pool.length === 0) {
    // 거리 안에 둘 곳이 없다(판 가장자리의 금수 등) — 가드 없이 원래대로.
    return {
      cands: [...a.cands],
      values: [...a.values],
      banned: a.cands.map((_, k) => a.banned?.[k] ?? false),
    };
  }
  const values: number[] = [];
  for (const c of pool) {
    if (pool.length === 1 && engineValued) {
      values.push(rawValue(c));
      break;
    }
    const r = await a.engine.search(placementsFor([...a.moves, c.move]), {
      nodes: OPENING_GUARD.nodes,
      nbest: 1,
    });
    const reply = candidatesOf(r)[0];
    // 상대 응수가 없으면(판이 끝남 — 초반엔 거의 없다) 봇 값 그대로.
    values.push(reply ? -rawValue(reply) : rawValue(c));
  }
  // 통과한 수를 더 깊게 한 번 더 읽어 나쁜 쪽 값을 쓴다(2026-12-13). 1.2만 노드에서 반복이 덜 끝나 반박을 못 본 수가
  // 통과했다: h8 i9 h7 h9 g9 뒤 g7 은 1 ~ 1.2만 노드에서 −2.00, 1.4 ~ 2.4만 노드에서 −2.83, 최선 i7 은 줄곧 −1.93(WASM).
  if (pool.length > 1) {
    const top = Math.max(...values);
    for (let k = 0; k < pool.length; k++) {
      if ((top - values[k]!) / EV_SCALE > OPENING_GUARD.maxLoss) continue;
      const r = await a.engine.search(placementsFor([...a.moves, pool[k]!.move]), {
        nodes: OPENING_GUARD.confirmNodes,
        nbest: 1,
      });
      const reply = candidatesOf(r)[0];
      if (reply) values[k] = Math.min(values[k]!, -rawValue(reply));
    }
  }
  const best = Math.max(...values);
  return {
    cands: pool.map((c, k) => ({ move: c.move, ev: values[k]!, mate: null })),
    values,
    banned: values.map((v) => (best - v) / EV_SCALE > OPENING_GUARD.maxLoss),
  };
}

/**
 * 중반 확인 읽기(`skill.midGuard`, 2026-12-13 체감 진단). 초반 가드가 끝난 뒤(`plies` 수부터) 엔진 1순위가 아닌 수를
 * 고르면 그 수를 두고 `nodes` 로 다시 읽는다. 봇의 최선 값보다 `maxLoss` 넘게 나쁘면 `keep` 확률로만 두고, 아니면 그 수를
 * 빼고 다시 고른다. 확인은 수마다 `checks` 번까지이고, 다 떨어지면 1순위를 둔다.
 *
 * 왜(진단): 15 ~ 17단계는 중반(16 ~ 60수)에 팽팽한 국면을 한 수에 승률 5% 아래로 만드는 비율이 같은 레이팅 사람의
 * 두 배였다(24% · 13%). 그 수의 절반은 봇 눈에 0.5 ~ 2 로짓 «조금 나쁜 수»였다 — 후보 6 ~ 8개를 한 번에 읽어(multipv)
 * 1순위 밖의 값이 거칠다. 사람이 중반에 판을 터뜨리는 만큼(`keep` · `maxLoss`, `fit-guard.ts` 가 맞춤)만 남긴다.
 *
 * 기기 시간: 봇 탐색이 후보마다 `ownNodes` 넘게 읽었으면(5만 노드 · 후보 6) 다시 읽지 않고 봇 값으로 견준다. 그 밖에는
 * 수마다 최대 `checks` × `nodes`(A16 초당 약 3.3만 노드에서 약 0.25초)이고, 1순위를 고르면 0 이다. 확인 4,000노드는
 * 8,000노드와 맞춤 결과가 거의 같아(2026-12-13) 싼 쪽을 골랐다.
 */
export const MID_GUARD = {
  plies: OPENING_GUARD.plies,
  nodes: 4_000,
  checks: 2,
  ownNodes: 6_000,
} as const;

/** 거르는 값의 한도(승률 로짓 5). 메이트 값끼리의 차이로 «더 빨리 짐»을 손실로 읽지 않게. */
const GUARD_CLAMP = 1000;
const guardClamp = (v: number) => Math.max(-GUARD_CLAMP, Math.min(GUARD_CLAMP, v));

export async function midGuardPick(a: {
  moves: readonly Move[];
  cands: readonly Candidate[];
  values: readonly number[];
  weights: readonly number[];
  first: number;
  guard: { maxLoss: number; keep: number };
  skill: { nodes: number; nbest: number };
  engine: EnginePort;
  rng: Rng;
}): Promise<number> {
  let top = -1;
  for (let k = 0; k < a.values.length; k++)
    if (a.weights[k]! > 0 && (top < 0 || a.values[k]! > a.values[top]!)) top = k;
  if (top < 0) return a.first;
  const own = a.skill.nodes / Math.max(1, a.skill.nbest) >= MID_GUARD.ownNodes;
  const w = [...a.weights];
  let i = a.first;
  for (let check = 0; check < MID_GUARD.checks; check++) {
    if (i === top) return i;
    let v = a.values[i]!;
    if (!own) {
      const r = await a.engine.search(placementsFor([...a.moves, a.cands[i]!.move]), {
        nodes: MID_GUARD.nodes,
        nbest: 1,
      });
      const reply = candidatesOf(r)[0];
      if (reply) v = -rawValue(reply);
    }
    if ((guardClamp(a.values[top]!) - guardClamp(v)) / EV_SCALE <= a.guard.maxLoss) return i;
    if (a.rng.next() < a.guard.keep) return i;
    w[i] = 0;
    if (!w.some((x) => x > 0)) return top;
    i = pick(w, a.rng);
  }
  return i === top ? i : top;
}

export type DecisionReason = "win" | "block" | "lost" | "select" | "lapse" | "book";

export interface BotDecision {
  move: Move;
  reason: DecisionReason;
  lapse: ThreatClass | null;
  /** 고른 수의 값(봇 쪽, 시야 처리 뒤). 모르면 null(M · H 가 모양 점수로 고른 때도). */
  value: number | null;
  /** 사람처럼 기다릴 시간. 화면이 엔진 시간과 별개로 쓴다. */
  thinkMs: number;
  /** 무엇을 놓고 골랐나(로그 · 시험용). */
  considered: { move: Move; value: number; weight: number }[];
  state: BotGameState;
}

/** 둘 곳이 없다 — 판이 찼거나 남은 칸이 모두 흑의 금수. 부르는 쪽이 비김으로 끝낸다. */
export class NoMoveError extends Error {
  constructor() {
    super("chooseMove: 둘 곳이 없어요");
    this.name = "NoMoveError";
  }
}

export interface ChooseArgs {
  /** 지금까지의 수순(흑부터). PASS 는 없다. */
  moves: readonly Move[];
  bot: BotDefinition;
  rng: Rng;
  engine: EnginePort;
  state: BotGameState;
  rule?: FiveRule;
  size?: number;
}

const THREAT_WEIGHT: Record<Threat["kind"], number> = {
  five: 1.5,
  openFour: 1,
  four: 0.6,
  three: 0.5,
};
function threatScore(ts: readonly Threat[]): number {
  let s = 0;
  for (const t of ts) s += t.kind === "three" && t.split ? 0.3 : THREAT_WEIGHT[t.kind];
  return Math.min(1.5, s);
}

/**
 * 금수 함정(백의 스타일): 그 수를 둔 뒤 흑의 금수 자리 중, 백이 방금 만든 4 · 3 을 막을 자리에 있는 것과 그 수 가까이
 * (체비쇼프 거리 2 안)에 있는 것을 센다. 금수 판단은 엔진이 한다(§3.1 의 1).
 */
export function trapScore(grid: Grid, move: Move, ban: readonly Move[], rule: FiveRule): number {
  if (ban.length === 0) return 0;
  const g = grid.clone();
  g.set(move.x, move.y, WHITE);
  const defense = threatsAt(g, move, rule).flatMap((t) => t.points);
  const onDefense = ban.some((b) => defense.some((p) => sameMove(p, b)));
  const near = ban.filter(
    (b) => Math.max(Math.abs(b.x - move.x), Math.abs(b.y - move.y)) <= 2,
  ).length;
  return Math.min(1.5, (onDefense ? 1 : 0) + 0.25 * Math.min(2, near));
}

function styleFeatures(
  g: Grid,
  cands: readonly Candidate[],
  me: Color,
  rule: FiveRule,
): StyleFeatures[] {
  const c = center(g.size);
  const half = Math.max(1, g.size >> 1);
  return cands.map(({ move }) => ({
    attack: threatScore(threatsIfPlaced(g, move, me, rule)),
    defense: threatScore(threatsIfPlaced(g, move, opponentOf(me), rule)),
    center: 1 - Math.max(Math.abs(move.x - c.x), Math.abs(move.y - c.y)) / half,
  }));
}

export async function chooseMove(a: ChooseArgs): Promise<BotDecision> {
  const { moves, bot, rng, engine } = a;
  const rule = a.rule ?? RENJU;
  const size = a.size ?? 15;
  if (moves.some(isPass)) throw new Error("chooseMove: 실제 수순에는 PASS 가 없어요");
  const grid = Grid.fromMoves(moves, size);
  const me = colorToMove(moves.length);
  const opp = opponentOf(me);
  const last = moves.length > 0 ? moves[moves.length - 1]! : null;
  const skill = bot.skill;
  const lapse = skill.lapse;
  const state = { ...a.state };

  let forbiddenCache: Promise<Move[]> | null = null;
  const forbidden = (): Promise<Move[]> => {
    if (me !== BLACK) return Promise.resolve([]);
    forbiddenCache ??= engine.forbidden(moves);
    return forbiddenCache;
  };
  const isForbidden = (m: Move, list: readonly Move[]) => list.some((f) => sameMove(f, m));
  const done = (d: Omit<BotDecision, "thinkMs" | "state">, threatCount: number): BotDecision => {
    const f = Math.min(1, 0.25 + 0.2 * Math.min(3, threatCount) + 0.35 * rng.next());
    const thinkMs = Math.round(bot.think.minMs + (bot.think.maxMs - bot.think.minMs) * f);
    return { ...d, thinkMs, state };
  };

  // 1. 바로 5.
  const myFive = fivePoints(grid, me, rule);
  if (myFive.length > 0) {
    state.lastValue = null;
    return done({ move: myFive[0]!, reason: "win", lapse: null, value: null, considered: [] }, 0);
  }

  // 지각 실수를 따질 수 있는가: 마지막 수가 있고, 판당 한도가 남았고, 그 수가 봇의 3 · 4 를 막은 돌이 아니다
  // (지우면 봇이 이미 막힌 공격을 이어 간다 — blind.ts 의 1).
  const threats = last ? threatsAt(grid, last, rule) : [];
  const botLast = moves.length >= 2 ? moves[moves.length - 2]! : null;
  const near = last ? nearBotLast(threats, last, botLast) : false;
  const mayLapse =
    last !== null &&
    bot.tier !== "H" &&
    state.lapsesUsed < lapse.perGame &&
    lapse.scale > 0 &&
    !hiddenBlockedBot(grid, last, me, rule);
  const roll = (info: ThreatInfo | null): boolean =>
    mayLapse && info !== null && rng.next() < lapseProbability({ ...info, near }, lapse);

  // 2. 상대의 4.
  const oppFive = fivePoints(grid, opp, rule);
  let lapseClass: ThreatClass | null = null;
  /** 상대의 4 를 막을 자리가 모두 금수 — 무엇을 두어도 진다(엔진의 `-M0`). */
  let dead = false;
  if (oppFive.length > 0) {
    const fours = threats.filter((t) => t.kind === "four" || t.kind === "openFour");
    const info: ThreatInfo = {
      cls: "four",
      diagonal: fours.length > 0 && fours.every((t) => t.diagonal),
      lines: fours.length,
    };
    if (roll(info)) lapseClass = "four";
    else {
      const ban = await forbidden();
      const blocks = oppFive.filter((m) => !isForbidden(m, ban));
      if (blocks.length > 0) {
        state.lastValue = null;
        return done(
          {
            move: blocks[0]!,
            reason: oppFive.length >= 2 ? "lost" : "block",
            lapse: null,
            value: null,
            considered: [],
          },
          threats.length,
        );
      }
      dead = true;
    }
  }

  // 5수 표로 동등 두기(§3.3): 엔진 봇이 4 · 5수를 둘 차례면 표에서 «정확히 동등»으로 가는 수를 둔다.
  // 표에 그런 수가 없으면 난수를 쓰지 않고 지나간다(균형 개시 다섯 수 뒤에서 시작하는 아레나 판은 그대로다).
  if (
    bot.tier !== "L" &&
    lapseClass === null &&
    !dead &&
    threats.length === 0 &&
    (moves.length === 3 || moves.length === 4)
  ) {
    const ban = await forbidden();
    const eq = balancedMoves(moves, (m) => !isForbidden(m, ban));
    if (eq.length > 0) {
      state.lastValue = null;
      const mv = eq[Math.min(eq.length - 1, Math.floor(rng.next() * eq.length))]!;
      return done({ move: mv, reason: "book", lapse: null, value: null, considered: [] }, 0);
    }
  }

  // 3. 후보. 엔진 후보는 진짜 판에 대고 검증한다 — 버려진 YXBOARD 같은 사고로 엔진이 다른 판을 읽었으면
  // 돌이 있는 칸이 올 수 있다(한 번 다시 묻고, 그래도 없으면 모양 점수로).
  // 이미 진 판(`dead`)은 엔진에 묻지 않는다: 생각 없이 구석 칸 `0,0` 만 내고 값도 주지 않는다(네이티브 실측).
  let shapeOnly = bot.tier === "L" || dead;
  const playable = (c: Candidate, ban: readonly Move[]) =>
    !isPass(c.move) && grid.isEmpty(c.move.x, c.move.y) && !isForbidden(c.move, ban);
  const realCandidates = async (): Promise<Candidate[]> => {
    const ban = await forbidden();
    if (shapeOnly) return heuristicCandidates(grid, me, { forbidden: ban });
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await engine.search(placementsFor(moves), {
        nodes: skill.nodes,
        nbest: skill.nbest,
      });
      const c = candidatesOf(r).filter((x) => playable(x, ban));
      if (c.length > 0) return c;
    }
    shapeOnly = true;
    return heuristicCandidates(grid, me, { forbidden: ban });
  };
  /** 초반 북 확인에서 이미 읽은 진짜 후보(다시 묻지 않는다). */
  let prefetched: Candidate[] | null = null;
  // 북: 상대가 위협을 만들지 않은 개시 국면.
  if (bot.book && lapseClass === null && !dead && threats.length === 0) {
    const ban = await forbidden();
    const b = bookMove({
      book: bot.book,
      rating: bot.rating ?? bot.target,
      moves,
      rng,
      blocked: (m) => isForbidden(m, ban),
    });
    // 2수는 흑 첫 돌에 붙인다 — 북이 먼 수를 내면 버린다(`미로` 는 드문 수가 개성이라 그대로).
    let ok = b !== null && !(secondMoveGuardOn(bot, moves.length) && !openingNear(moves, b.move));
    if (b && openingGuardOn(bot, moves.length)) {
      prefetched = await realCandidates();
      if (!shapeOnly && prefetched.length > 0) {
        const best = Math.max(...prefetched.map(rawValue));
        const r = await engine.search(placementsFor([...moves, b.move]), {
          nodes: skill.nodes,
          nbest: 1,
        });
        const reply = candidatesOf(r)[0];
        if (reply && (best + rawValue(reply)) / EV_SCALE > OPENING_GUARD.bookMaxLoss) ok = false;
      }
    }
    if (b && ok) {
      state.lastValue = null;
      return done({ move: b.move, reason: "book", lapse: null, value: null, considered: [] }, 0);
    }
  }

  const blindCandidates = async (real: readonly Candidate[] | null): Promise<Candidate[]> => {
    if (!last) return [];
    const ban = await forbidden();
    let c: Candidate[];
    if (bot.tier === "L") {
      const g2 = grid.clone();
      g2.set(last.x, last.y, EMPTY);
      c = heuristicCandidates(g2, me, { forbidden: ban, limit: 24 });
    } else {
      const r = await engine.search(blindPlacements(moves), {
        nodes: skill.nodes,
        nbest: skill.nbest,
      });
      c = candidatesOf(r);
    }
    return filterBlind(c, { grid, me, hidden: last, rule, forbidden: ban, real });
  };

  let cands: Candidate[];
  if (lapseClass === null) {
    cands = prefetched ?? (await realCandidates());
    // 4. 지각 실수(4 가 아닌 위협).
    if (!dead && (bot.tier !== "L" || threats.length > 0)) {
      const bestRaw = cands.length > 0 ? Math.max(...cands.map(rawValue)) : null;
      const swing =
        bot.tier === "M" && state.lastValue !== null && bestRaw !== null
          ? state.lastValue - clampEv(bestRaw)
          : null;
      const info = classifyThreat(threats, swing, lapse.swingThreshold);
      if (info && roll(info)) {
        const blind = await blindCandidates(cands);
        if (blind.length > 0) {
          lapseClass = info.cls;
          cands = blind;
          shapeOnly = bot.tier === "L";
        }
      }
    }
  } else {
    const blind = await blindCandidates(null);
    if (blind.length > 0) cands = blind;
    else {
      lapseClass = null;
      cands = await realCandidates();
    }
  }
  if (lapseClass !== null) state.lapsesUsed++;

  if (cands.length === 0) {
    // 판이 가득 찼거나 둘 곳이 없다 — 남은 빈칸 아무 데나(정의상 거의 오지 않는다).
    const ban = await forbidden();
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        if (grid.isEmpty(x, y) && !isForbidden({ x, y }, ban))
          cands.push({ move: { x, y }, ev: 0, mate: null });
    if (cands.length === 0) throw new NoMoveError();
  }

  // 5. 시야 → Regan → 스타일.
  if (state.vision === undefined) {
    const v = skill.vcfVision;
    state.vision =
      v === null || Number.isInteger(v) ? v : Math.floor(v) + (rng.next() < v % 1 ? 1 : 0);
  }
  let values = valuesWithVision(cands, bot.tier === "L" ? null : state.vision);
  // 패배 가드(`skill.lossGuard`): 안전한 수가 있으면 본 패배를 고르지 않고, 진 판에서는 오래 버틴다.
  let banned: boolean[] | null = null;
  if (skill.lossGuard && bot.tier !== "L" && !shapeOnly)
    ({ values, banned } = guardLosses(cands, values, state.vision));
  if (lapseClass === null && !shapeOnly && !dead && openingGuardOn(bot, moves.length)) {
    ({ cands, values, banned } = await openingGuard({
      moves,
      grid,
      me,
      cands,
      values,
      banned,
      engine,
      forbidden: await forbidden(),
      skill,
    }));
  } else if (lapseClass === null && secondMoveGuardOn(bot, moves.length)) {
    // 입문(L) · 모양 점수로 고르는 2수: 흑 첫 돌에 붙인 후보만(없으면 붙인 빈칸을 모양 점수로).
    const near = cands.map((c) => openingNear(moves, c.move));
    if (!near.some(Boolean)) {
      const extra = nearCells(grid, moves, me, await forbidden());
      if (extra.length > 0) {
        cands = extra;
        values = valuesWithVision(cands, null);
        banned = null;
      }
    } else {
      const both = near.map((n, k) => !n || (banned?.[k] ?? false));
      if (!both.every(Boolean)) banned = both;
    }
  }
  let weights = reganWeights(values, skill.s, skill.c);
  const features = styleFeatures(grid, cands, me, rule);
  if (bot.style.trap !== 0 && me === WHITE) {
    // 손실이 작아 스타일이 닿는 후보만 엔진에 묻는다.
    const best = Math.max(...values);
    for (let k = 0; k < cands.length; k++) {
      if ((best - values[k]!) / EV_SCALE > bot.style.window || banned?.[k]) continue;
      const mv = cands[k]!.move;
      features[k]!.trap = trapScore(grid, mv, await engine.forbidden([...moves, mv]), rule);
    }
  }
  weights = applyStyle(weights, values, features, bot.style);
  if (banned) weights = weights.map((w, k) => (banned[k] ? 0 : w));
  let i = pick(weights, rng);
  if (
    skill.midGuard &&
    bot.tier !== "L" &&
    lapseClass === null &&
    !shapeOnly &&
    !dead &&
    moves.length >= MID_GUARD.plies
  )
    i = await midGuardPick({
      moves,
      cands,
      values,
      weights,
      first: i,
      guard: skill.midGuard,
      skill,
      engine,
      rng,
    });
  const chosen = cands[i]!;
  state.lastValue = lapseClass === null && !shapeOnly ? clampEv(rawValue(chosen)) : null;
  return done(
    {
      move: chosen.move,
      reason: lapseClass === null ? "select" : "lapse",
      lapse: lapseClass,
      value: shapeOnly && bot.tier !== "L" ? null : values[i]!,
      considered: cands.map((c, k) => ({ move: c.move, value: values[k]!, weight: weights[k]! })),
    },
    threats.length,
  );
}
