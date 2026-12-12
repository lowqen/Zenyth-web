import { sameMove, type Move } from "../model/move";
import { tf } from "../model/pos-key";
import { COUNT, representative } from "../opening/opening26";
import { BOT_NODE_CAP, candidatesOf, placementsFor, type EnginePort } from "./engine-port";
import type { BotDefinition } from "./definition";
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
  const v = await evaluate(a.engine, a.moves);
  const gain = -v / EV_SCALE; // 바꾸면 얻는 색(방금 둔 색)의 이점
  const slope = T10_HUMAN.slope[band]!;
  // 엔진 평가가 크게 기울면 레이팅과 무관하게 따른다(누구나 알아보는 판).
  const p = Math.abs(gain) >= 3 ? (gain > 0 ? 0.97 : 0.03) : logistic(logit(base) + slope * gain);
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
 * 영역 안의 수(타라구치 2 ~ 5수). 엔진 후보 중 영역 안의 것만 남기고, 없으면 모양 점수로 영역 안 빈칸을 고른다.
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
  const r = await a.engine.search(placementsFor(a.moves), { nodes: OPENING_NODES, nbest: 12 });
  let cands: Candidate[] = candidatesOf(r).filter((c) => free(c.move));
  if (cands.length === 0) {
    cands = heuristicCandidates(grid, colorToMove(a.moves.length), { limit: 60 }).filter((c) =>
      free(c.move),
    );
  }
  if (cands.length === 0) return zoneCells(a.moves, n, size)[0]!;
  return cands[choose(cands.map(rawValue), a.bot, a.rng)]!.move;
}

/**
 * 후보 10개 내기(봇이 흑). 백이 그중 흑에게 가장 나쁜 것을 고를 테니 흑에게 좋은 수 열 개를 낸다 — 서로 대칭인
 * 것은 하나만. 낮은 봇은 Regan 무게로 뽑아 덜 좋은 수가 섞인다. 엔진 후보가 모자라면 모양 점수로 채운다.
 */
export async function botOffer(a: {
  bot: BotDefinition;
  engine: EnginePort;
  four: readonly Move[];
  rng: Rng;
  size?: number;
}): Promise<Move[]> {
  const size = a.size ?? 15;
  const r = await a.engine.search(placementsFor(a.four), { nodes: OPENING_NODES, nbest: 20 });
  const pool: Candidate[] = [];
  const add = (c: Candidate) => {
    if (
      offerAllowed(
        a.four,
        pool.map((p) => p.move),
        c.move,
        size,
      )
    )
      pool.push(c);
  };
  for (const c of candidatesOf(r)) add(c);
  const grid = Grid.fromMoves(a.four, size);
  if (pool.length < T10_OFFER + 4)
    for (const c of heuristicCandidates(grid, colorToMove(4), { limit: 40 }))
      add({ ...c, ev: (c.ev ?? 0) - 400 });
  const out: Move[] = [];
  const left = [...pool];
  while (out.length < T10_OFFER && left.length > 0) {
    const i = choose(left.map(rawValue), a.bot, a.rng);
    out.push(left[i]!.move);
    left.splice(i, 1);
  }
  // 그래도 모자라면(거의 없다) 천원 가까운 빈칸에서.
  for (const m of zoneCells(a.four, 99, size)) {
    if (out.length >= T10_OFFER) break;
    if (offerAllowed(a.four, out, m, size)) out.push(m);
  }
  return out;
}

/** 후보 하나 고르기(봇이 백). 후보마다 국면을 읽어 백에게 가장 좋은 것을 — 낮은 봇은 Regan 무게로. */
export async function botPick(a: {
  bot: BotDefinition;
  engine: EnginePort;
  four: readonly Move[];
  offers: readonly Move[];
  rng: Rng;
}): Promise<Move> {
  const values: number[] = [];
  for (const m of a.offers) values.push(await evaluate(a.engine, [...a.four, m], PICK_NODES));
  return a.offers[choose(values, a.bot, a.rng)]!;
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
