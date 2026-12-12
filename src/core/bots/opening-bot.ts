import offersJson from "../../../content/bots/t10-offers.json";
import { sameMove, type Move } from "../model/move";
import { tf } from "../model/pos-key";
import { COUNT, representative } from "../opening/opening26";
import { BOT_NODE_CAP, candidatesOf, placementsFor, type EnginePort } from "./engine-port";
import type { BotDefinition } from "./definition";
import { fifthOptions, fiveGrade, tableMoves } from "./five-table";
import { Grid, colorToMove } from "./grid";
import { heuristicCandidates } from "./heuristic";
import { ratingOf } from "./levels";
import { sampleIndex, type Rng } from "./rng";
import { reganWeights } from "./select";
import { T10_OFFER, inZone, offerAllowed, zoneCells } from "./taraguchi";
import { EV_SCALE, rawValue, type Candidate } from "./values";

/**
 * 개시에서 봇이 판 바깥의 결정을 하는 법(docs/봇-대국-설계.md §7.1). Rapfi 는 협상 명령을 모르니 엔진의 평가로
 * 직접 정한다. 탐색은 `N_cap` 의 1/5(후보 10개를 고를 때는 1/10씩 열 번)이라 합쳐 한 수 시간 안팎이다(§4.3).
 *
 * 사람다운 잡음은 RenjuNet 타라구치-10 대국(24,531판)의 레이팅대별 값이다(`content/bots/human-stats.json` 의
 * `taraguchi10`, 시험이 같은 값인지 본다). 레이팅대는 1800 · 2100 · 2400 에서 나뉜다.
 */
export const T10_HUMAN = {
  /** n 수 뒤 교환한 비율(n = 1..5), 레이팅대 넷. */
  swapRate: [
    [0.261, 0.624, 0.783, 0.83],
    [0.32, 0.243, 0.129, 0.223],
    [0.339, 0.495, 0.339, 0.213],
    [0.456, 0.649, 0.672, 0.705],
    [0.268, 0.513, 0.539, 0.453],
  ],
  /** 5수 뒤 교환의 로지스틱 기울기(흑이 좋은 정도, 승률 로짓당). */
  slope: [-0.021, 0.133, 0.378, 0.968],
  /** 4수 뒤 후보 10개를 낸 판의 비율. */
  tenRate: [0.002, 0.0046, 0.0091, 0.025],
} as const;

const BAND_EDGES = [1800, 2100, 2400];
export const humanBand = (rating: number): number => BAND_EDGES.filter((e) => rating >= e).length;

const logit = (p: number) => Math.log(p / (1 - p));
const logistic = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * 유불리가 «누구나 알아보게» 벌어졌다고 보는 문턱(승률 로짓, 약 82%). 이보다 크면 교환과 후보 고르기는 레이팅과
 * 무관하게 유리한 쪽을 고른다 — 사람의 교환 기울기(낮은 대는 거의 0)가 이런 판까지 동전으로 만들지 않게.
 */
export const CLEAR_GAIN = 1.5;

/** 5수 국면의 표 값(흑 쪽 ev). 표에 없으면 null. */
const tableValue = (five: readonly Move[]): number | null => {
  const g = fiveGrade(five);
  return g === null ? null : GRADE_EV[g + 5]!;
};

/** 개시 결정에 쓰는 노드. */
export const OPENING_NODES = Math.round(BOT_NODE_CAP / 5);
export const PICK_NODES = Math.round(BOT_NODE_CAP / 10);

/** 둘 차례 쪽에서 본 국면의 값(ev). 모르면 0. */
export async function evaluate(
  engine: EnginePort,
  moves: readonly Move[],
  nodes = OPENING_NODES,
): Promise<number> {
  const r = await engine.search(placementsFor(moves), { nodes, nbest: 1 });
  const c = candidatesOf(r)[0];
  return c ? rawValue(c) : 0;
}

/**
 * n 수 뒤 교환할까. 고르는 쪽은 둘 차례를 쥔 봇이고, 바꾸면 방금 수를 둔 색을 갖는다. 교환 확률은
 * `logistic(logit(그 레이팅대의 교환 비율) + 기울기 × 바꾸면 얻는 색의 이점)` 이다 — 낮은 봇은 기울기가 0 에
 * 가까워 평가와 거의 무관하게, 높은 봇은 평가를 따라 바꾼다.
 */
export async function botWantsSwap(a: {
  bot: BotDefinition;
  engine: EnginePort;
  moves: readonly Move[];
  rng: Rng;
}): Promise<boolean> {
  const n = a.moves.length;
  const band = humanBand(ratingOf(a.bot));
  const base = T10_HUMAN.swapRate[Math.min(5, Math.max(1, n)) - 1]![band]!;
  // 5수 뒤는 표 값을 먼저(흑 쪽 = 방금 둔 색), 없으면 엔진.
  const table = n === 5 ? tableValue(a.moves) : null;
  const gain = table !== null ? table / EV_SCALE : -(await evaluate(a.engine, a.moves)) / EV_SCALE; // 바꾸면 얻는 색(방금 둔 색)의 이점
  const slope = T10_HUMAN.slope[band]!;
  // 크게 기울면 레이팅과 무관하게 따른다(누구나 알아보는 판).
  const p =
    Math.abs(gain) >= CLEAR_GAIN ? (gain > 0 ? 0.97 : 0.03) : logistic(logit(base) + slope * gain);
  return a.rng.next() < p;
}

/** 4수 뒤(교환 안 함) 후보 10개를 낼까. 사람은 거의 내지 않는다(레이팅대별 0.2 ~ 2.5%). */
export function botOffersTen(bot: BotDefinition, rng: Rng): boolean {
  const band = humanBand(ratingOf(bot));
  const p = T10_HUMAN.tenRate[band]! / (1 - T10_HUMAN.swapRate[3]![band]!);
  return rng.next() < p;
}

/** 봇의 Regan 선택 — 값이 높을수록(봇 쪽) 자주. */
function choose(values: readonly number[], bot: BotDefinition, rng: Rng): number {
  return sampleIndex(reganWeights(values, bot.skill.s, bot.skill.c), rng);
}

/**
 * 영역 안의 수(타라구치 2 ~ 5수). 상대가 다음 수 뒤에 색을 바꿀 수 있으니 «동등»을 찾는다(§7.1):
 *  1. 표 우선(엔진 봇): 5수 유불리 표의 줄 위에 남는 수 중 동등 줄기(`tableBalance`)에 가장 가까운 것.
 *  2. 표 밖이면 영역 안 엔진 후보 중 |값|이 0 에 가장 가까운 것. 입문(L)만 Regan 무게로 약한 잡음을 둔다.
 *  3. 엔진 후보가 없으면 모양 점수로 영역 안 빈칸.
 */
export async function botZoneMove(a: {
  bot: BotDefinition;
  engine: EnginePort;
  moves: readonly Move[];
  rng: Rng;
  size?: number;
}): Promise<Move> {
  const size = a.size ?? 15;
  const n = a.moves.length + 1;
  const grid = Grid.fromMoves(a.moves, size);
  const free = (m: Move) => grid.isEmpty(m.x, m.y) && inZone(m, n, size);
  if (a.bot.tier !== "L") {
    const eq = tableMoves(a.moves, free).moves;
    if (eq.length > 0) return eq[Math.min(eq.length - 1, Math.floor(a.rng.next() * eq.length))]!;
  }
  const r = await a.engine.search(placementsFor(a.moves), { nodes: OPENING_NODES, nbest: 12 });
  let cands: Candidate[] = candidatesOf(r).filter((c) => free(c.move));
  if (cands.length === 0) {
    cands = heuristicCandidates(grid, colorToMove(a.moves.length), { limit: 60 }).filter((c) =>
      free(c.move),
    );
  }
  if (cands.length === 0) return zoneCells(a.moves, n, size)[0]!;
  const level = cands.map((c) => -Math.abs(rawValue(c)));
  if (a.bot.tier === "L") return cands[choose(level, a.bot, a.rng)]!.move;
  return cands[level.indexOf(Math.max(...level))]!.move;
}

/** 5수 표 등급(흑 기준 −5 ~ +5)을 흑 쪽 ev 로. ±5 는 승패에 가까운 큰 값이다. */
export const GRADE_EV: readonly number[] = [
  -3000, -1200, -600, -300, -120, 0, 120, 300, 600, 1200, 3000,
];

export interface OfferOption {
  move: Move;
  /** 봇이 보는 값(흑 쪽 ev). */
  value: number;
  /** 5수 유불리 표에서 온 값인가. */
  table: boolean;
}

/**
 * 후보 10개를 고를 바탕(봇이 흑). 서로 대칭인 수는 하나만:
 *  1. 5수 유불리 표에 실린 5수, 등급이 높은 것부터(사람이 정리한 값이라 엔진보다 먼저 믿는다).
 *  2. 엔진 후보(`YXNBEST 20`, `OPENING_NODES`).
 *  3. 모자라면 모양 점수(엔진 후보보다 400 낮게 친다).
 */
export async function offerPool(
  engine: EnginePort,
  four: readonly Move[],
  size = 15,
): Promise<OfferOption[]> {
  const pool: OfferOption[] = [];
  const add = (move: Move, value: number, table: boolean) => {
    if (
      offerAllowed(
        four,
        pool.map((p) => p.move),
        move,
        size,
      )
    )
      pool.push({ move, value, table });
  };
  for (const o of fifthOptions(four).sort((x, y) => y.grade - x.grade))
    add(o.move, GRADE_EV[o.grade + 5]!, true);
  const r = await engine.search(placementsFor(four), { nodes: OPENING_NODES, nbest: 20 });
  for (const c of candidatesOf(r)) add(c.move, rawValue(c), false);
  const grid = Grid.fromMoves(four, size);
  if (pool.length < T10_OFFER + 4)
    for (const c of heuristicCandidates(grid, colorToMove(4), { limit: 40 }))
      add(c.move, (c.ev ?? 0) - 400, false);
  return pool;
}

/**
 * 제시 후보를 고르는 Regan 의 s(레이팅대 넷) — RenjuNet 타라구치-10 대국에서 사람이 실제로 낸 10개(`alt`)의 질에
 * 맞춘 값이다(`content/bots/t10-offers.json`, `scripts/b1h/t10-offers.ts`). c 는 1.5.
 */
export const OFFER_S: readonly number[] = (offersJson as { bands: { s: number }[] }).bands.map(
  (b) => b.s,
);
export const OFFER_C = 1.5;

/** 바탕에서 10개를 고른다(되돌려 넣지 않고). */
export function pickOffers(pool: readonly OfferOption[], s: number, rng: Rng): Move[] {
  const out: Move[] = [];
  const left = [...pool];
  while (out.length < T10_OFFER && left.length > 0) {
    const i = sampleIndex(
      reganWeights(
        left.map((p) => p.value),
        s,
        OFFER_C,
      ),
      rng,
    );
    out.push(left[i]!.move);
    left.splice(i, 1);
  }
  return out;
}

/**
 * 후보 10개 내기(봇이 흑). 백이 그중 흑에게 가장 나쁜 것을 고를 테니 흑에게 좋은 수를 낸다 — 바탕은 5수 표를 먼저
 * 쓰고(`offerPool`), 고르는 잡음은 그 레이팅대 사람이 낸 10개의 질에 맞춘다(`OFFER_S`).
 */
export async function botOffer(a: {
  bot: BotDefinition;
  engine: EnginePort;
  four: readonly Move[];
  rng: Rng;
  size?: number;
}): Promise<Move[]> {
  const size = a.size ?? 15;
  const pool = await offerPool(a.engine, a.four, size);
  const out = pickOffers(pool, OFFER_S[humanBand(ratingOf(a.bot))]!, a.rng);
  // 그래도 모자라면(거의 없다) 천원 가까운 빈칸에서.
  for (const m of zoneCells(a.four, 99, size)) {
    if (out.length >= T10_OFFER) break;
    if (offerAllowed(a.four, out, m, size)) out.push(m);
  }
  return out;
}

/**
 * 후보 하나 고르기(봇이 백). 후보마다 값(백 쪽)을 매긴다 — 표에 있으면 표, 없으면 엔진. 가장 좋은 것보다
 * `CLEAR_GAIN` 넘게 나쁜 후보는 고르지 않고, 백이 크게 유리한 후보가 있으면 그것을 둔다. 그 밖은 Regan 무게로.
 */
export async function botPick(a: {
  bot: BotDefinition;
  engine: EnginePort;
  four: readonly Move[];
  offers: readonly Move[];
  rng: Rng;
}): Promise<Move> {
  const values: number[] = [];
  for (const m of a.offers) {
    const t = tableValue([...a.four, m]);
    values.push(t !== null ? -t : await evaluate(a.engine, [...a.four, m], PICK_NODES));
  }
  const best = Math.max(...values);
  if (best / EV_SCALE >= CLEAR_GAIN) return a.offers[values.indexOf(best)]!;
  const masked = values.map((v) => ((best - v) / EV_SCALE > CLEAR_GAIN ? -Infinity : v));
  const w = reganWeights(masked, a.bot.skill.s, a.bot.skill.c).map((x, k) =>
    masked[k] === -Infinity ? 0 : x,
  );
  return a.offers[sampleIndex(w, a.rng)]!;
}

/**
 * RIF 개시(첫 세 수를 흑을 쥔 쪽이 놓는다)의 봇 몫 — 26주형 중 하나를 그 레이팅대 사람이 둔 빈도로 뽑고, 여덟
 * 대칭 중 하나로 돌린다(`human-openings.json` 의 `openings26`, 시험이 같은 값인지 본다). 레이팅대는 위와 같다.
 */
// prettier-ignore
export const OPENING26_FREQ: Readonly<Record<string, readonly number[]>> = {
  d1: [461, 869, 972, 998], d2: [147, 736, 1026, 1297], d3: [298, 2718, 5321, 2899],
  d4: [1081, 961, 1067, 929], d5: [41, 435, 1370, 1106], d6: [1191, 2280, 1427, 595],
  d7: [75, 677, 1198, 771], d8: [245, 1314, 2506, 1555], d9: [318, 1217, 1909, 921],
  d10: [41, 480, 917, 528], d11: [452, 3142, 3824, 2133], d12: [41, 403, 760, 442],
  d13: [29, 251, 609, 654], i1: [595, 2022, 1860, 712], i2: [202, 789, 842, 916],
  i3: [368, 926, 1223, 652], i4: [78, 438, 1012, 853], i5: [87, 1374, 2691, 886],
  i6: [1544, 2526, 1612, 899], i7: [641, 1044, 1079, 799], i8: [101, 1035, 1794, 945],
  i9: [213, 730, 1233, 851], i10: [88, 777, 1715, 741], i11: [276, 1509, 3003, 961],
  i12: [73, 702, 1436, 734], i13: [38, 192, 254, 309],
};

export function botRifOpening(bot: BotDefinition, rng: Rng, size = 15): Move[] {
  const band = humanBand(ratingOf(bot));
  const names = Array.from({ length: COUNT }, (_, i) => (i < 13 ? `d${i + 1}` : `i${i - 12}`));
  const w = names.map((n) => OPENING26_FREQ[n]?.[band] ?? 1);
  const pickIndex = sampleIndex(w, rng);
  const t = Math.floor(rng.next() * 8);
  return representative(pickIndex).map((m) => tf(t, size, m));
}

export const isOffered = (offers: readonly Move[], m: Move): boolean =>
  offers.some((o) => sameMove(o, m));
