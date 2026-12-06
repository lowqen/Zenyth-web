import { center, isPass, sameMove, type Move } from "../model/move";
import type { BotDefinition } from "./definition";
import { blindPlacements, candidatesOf, placementsFor, type EnginePort } from "./engine-port";
import { BLACK, EMPTY, Grid, colorToMove, opponentOf, type Color } from "./grid";
import { heuristicCandidates } from "./heuristic";
import type { Rng } from "./rng";
import { classifyThreat, lapseProbability, type ThreatClass, type ThreatInfo } from "./salience";
import { applyStyle, pick, reganWeights, type StyleFeatures } from "./select";
import {
  RENJU,
  fivePoints,
  makesFive,
  threatsAt,
  threatsIfPlaced,
  type FiveRule,
  type Threat,
} from "./shapes";
import { rawValue, type Candidate } from "./values";
import { valuesWithVision } from "./vision";

/**
 * 봇의 한 수(docs/봇-대국-설계.md §3.3). 순서:
 *   1. 바로 5 가 되면 둔다.
 *   2. 상대의 4 는 막는다 — 입문 봇은 정의의 `lapse.rates.four` 만큼 못 볼 수 있다.
 *   3. 후보: L 은 모양 점수, M · H 는 엔진(`YXNBEST`, 노드 상한).
 *   4. 지각 실수: 상대의 마지막 수가 위협을 만들었고(모양 또는 평가 급변) 판당 한도가 남았으면 확률로 «못 본 판»을
 *      엔진에 다시 묻는다(마지막 수 자리에 PASS). 봇의 4 를 막은 수는 놓치지 않는다.
 *   5. 승리 수순 시야 → Regan 선택 → 스타일 가중.
 *
 * 무작위는 모두 `rng` 하나에서 정해진 순서로 뽑는다. 같은 씨앗 + 같은 엔진 응답이면 같은 수다.
 * (WASM 엔진 응답 자체는 같은 노드에서도 갈릴 수 있다 — `scripts/joseki-facts.ts` 머리말의 측정.)
 */
export interface BotGameState {
  lapsesUsed: number;
  /** 지난 수에서 봇이 고른 수의 값(봇 쪽). 간접 위협(평가 급변)을 재는 데 쓴다. */
  lastValue: number | null;
}
export const newBotGameState = (): BotGameState => ({ lapsesUsed: 0, lastValue: null });

export type DecisionReason = "win" | "block" | "lost" | "select" | "lapse";

export interface BotDecision {
  move: Move;
  reason: DecisionReason;
  lapse: ThreatClass | null;
  /** 고른 수의 값(봇 쪽, 시야 처리 뒤). 모르면 null. */
  value: number | null;
  /** 사람처럼 기다릴 시간. 화면이 엔진 시간과 별개로 쓴다. */
  thinkMs: number;
  /** 무엇을 놓고 골랐나(로그 · 시험용). */
  considered: { move: Move; value: number; weight: number }[];
  state: BotGameState;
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

  // 지각 실수를 따질 수 있는가: 마지막 수가 있고, 판당 한도가 남았고, 그 수가 봇의 4 를 막은 수가 아니다.
  const threats = last ? threatsAt(grid, last, rule) : [];
  let mayLapse =
    last !== null && bot.tier !== "H" && state.lapsesUsed < lapse.perGame && lapse.scale > 0;
  if (mayLapse && last) {
    grid.set(last.x, last.y, EMPTY);
    if (makesFive(grid, last.x, last.y, me, rule)) mayLapse = false;
    grid.set(last.x, last.y, opp);
  }
  const roll = (info: ThreatInfo | null): boolean =>
    mayLapse && info !== null && rng.next() < lapseProbability(info, lapse);

  // 2. 상대의 4.
  const oppFive = fivePoints(grid, opp, rule);
  let lapseClass: ThreatClass | null = null;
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
      // 막을 자리가 모두 금수면 진 판이다 — 아래에서 평소처럼 고른다.
    }
  }

  // 3. 후보.
  const realCandidates = async (): Promise<Candidate[]> => {
    if (bot.tier === "L") {
      return heuristicCandidates(grid, me, { forbidden: await forbidden() });
    }
    const r = await engine.search(placementsFor(moves), { nodes: skill.nodes, nbest: skill.nbest });
    const c = candidatesOf(r);
    return c.length > 0 ? c : heuristicCandidates(grid, me, { forbidden: await forbidden() });
  };
  const blindCandidates = async (): Promise<Candidate[]> => {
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
    // 진짜 판에서 둘 수 있는 수만(빈칸 · 흑이면 진짜 판의 금수 아님).
    return c.filter(
      (x) => !isPass(x.move) && grid.isEmpty(x.move.x, x.move.y) && !isForbidden(x.move, ban),
    );
  };

  let cands: Candidate[];
  if (lapseClass === null) {
    cands = await realCandidates();
    // 4. 지각 실수(4 가 아닌 위협).
    if (bot.tier !== "L" || threats.length > 0) {
      const bestRaw = cands.length > 0 ? Math.max(...cands.map(rawValue)) : null;
      const swing =
        bot.tier === "M" && state.lastValue !== null && bestRaw !== null
          ? state.lastValue - bestRaw
          : null;
      const info = classifyThreat(threats, swing, lapse.swingThreshold);
      if (info && roll(info)) {
        const blind = await blindCandidates();
        if (blind.length > 0) {
          lapseClass = info.cls;
          cands = blind;
        }
      }
    }
  } else {
    const blind = await blindCandidates();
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
    if (cands.length === 0) throw new Error("chooseMove: 둘 곳이 없어요");
  }

  // 5. 시야 → Regan → 스타일.
  const values = valuesWithVision(cands, bot.tier === "L" ? null : skill.vcfVision);
  let weights = reganWeights(values, skill.s, skill.c);
  weights = applyStyle(weights, values, styleFeatures(grid, cands, me, rule), bot.style);
  const i = pick(weights, rng);
  const chosen = cands[i]!;
  state.lastValue = lapseClass === null && bot.tier !== "L" ? rawValue(chosen) : null;
  return done(
    {
      move: chosen.move,
      reason: lapseClass === null ? "select" : "lapse",
      lapse: lapseClass,
      value: values[i]!,
      considered: cands.map((c, k) => ({ move: c.move, value: values[k]!, weight: weights[k]! })),
    },
    threats.length,
  );
}
