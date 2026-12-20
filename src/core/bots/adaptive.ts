import adaptiveJson from "../../../content/bots/adaptive.json";
import type { BotDefinition, BotLine, LineEvent } from "./definition";
import { ENGINE_LEVELS, levelOf, ratingOf } from "./levels";
import type { Move } from "../model/move";
import { candidatesOf, placementsFor, type EnginePort } from "./engine-port";
import { EV_SCALE, rawValue } from "./values";

/**
 * 적응형 봇(docs/봇-대국-설계.md §6). 세기는 엔진 단계(이미 잰 정의)를 그대로 빌린다. 판 안에서는 봇이 크게 이기고
 * 있으면 한 단계 느슨하게, 지고 있으면 한 단계 세게 옮기고, 판이 끝나면 다음 판의 시작 단계를 내 추정 레이팅에 맞춘다.
 * 세기가 판 안에서 변하니 레이팅을 재지 않고 «내 렌주 레이팅 추정»에도 넣지 않는다(§7.2).
 */
export interface AdaptiveBot {
  id: string;
  version: number;
  name: { ko: string; en: string };
  color: string;
  /** 옮겨 다닐 엔진 단계의 범위(양 끝 포함). */
  levels: [number, number];
  blurb: BotLine;
  lines: Partial<Record<LineEvent, BotLine[]>>;
}

export const ADAPTIVE: readonly AdaptiveBot[] = (adaptiveJson as unknown as { bots: AdaptiveBot[] })
  .bots;

export const adaptiveBot = (id: string): AdaptiveBot | undefined =>
  ADAPTIVE.find((b) => b.id === id);

/** 옮기는 규칙. */
export const ADAPT = {
  /**
   * 봇 쪽 값(승률 로짓)이 이만큼 넘게 기울면 옮긴다. 2026-12-15 final-fix 에서 1.5 → 1(약 73%): 1.5 는 이미 판이 기운
   * 뒤라 첫 판에 상대가 범위 끝 쪽이면 따라가지 못했다(재조사 적응형: 메아리 대 17단계 첫 판 10%).
   */
  swing: 1,
  /** 한 번 옮긴 뒤 이만큼 수(plies)가 지나야 또 옮긴다(봇 수 하나, 2026-12-15 final-fix 에서 4 → 2). */
  gapPlies: 2,
  /**
   * 판 안에서 시작 단계에서 벗어날 수 있는 단계 수. 위아래 같은 폭이고 범위 끝에서 줄어든다(`driftOf`): 범위 끝에서
   * 시작하면 한쪽으로만 옮겨져, 위 끝에서는 이길 때 약해지기만 하고(물결 12 · 메아리 17 셋째 판 10~20%), 아래 끝에서는
   * 질 때 세지기만 했다(새싹 1 셋째 판 83~85%, 재조사 2026-12-15).
   */
  maxDrift: 3,
  /**
   * 모양 점수 단계(L)의 판세를 읽는 엔진 노드. 봇 값이 모양 점수라, 둔 뒤 국면을 엔진에 짧게 물어 봇 쪽 값을 낸다
   * (2026-12-14 전수 조사 §2.8: 예전의 «누가 강한 위협을 더 만들었나»는 지는 쪽이 막으며 만든 3 · 4 를 이기는
   * 것으로 읽어, 새싹이 지고 있을 때 오히려 약해졌다).
   */
  evalNodes: 2_000,
  /**
   * 판 안에서 범위 밖으로 더 갈 수 있는 단계 수(엔진 단계 1~25 안). 0 이면 범위를 넘지 않아요. 모의 시험에서 규칙을 견줄
   * 때만 바꿔요(`adaptive-sim.ts --variant`).
   */
  overshoot: 0,
  /**
   * 다음 판의 시작 단계(내 추정이 없을 때, `nextRemembered`). `end`: 지난 판의 끝 단계 ± 1(결과). `start`: 지난 판의 시작
   * 단계 ± 1. `step1`: 시작 단계에서 (끝 − 시작 + 결과) 쪽으로 한 단계까지. 앱은 `end`. 2026-12-20 셋을 견줬지만(실행
   * 50579795941) 범위 끝 상대의 셋째 판부터 두 묶음을 함께 고친 규칙이 없어 그대로 뒀다(원인은 느린 수렴, 설계 §8).
   */
  carry: "end" as "end" | "start" | "step1",
} as const;

/** 옮기는 규칙의 손잡이(`ADAPT` 와 같은 꼴). 모의 시험이 다른 값을 견줄 때 넘겨요. */
export interface AdaptRules {
  swing: number;
  gapPlies: number;
  maxDrift: number;
  overshoot: number;
  carry: "end" | "start" | "step1";
}

export interface AdaptState {
  /** 지금 두는 단계. */
  level: number;
  /** 이 판을 시작한 단계. */
  start: number;
  /** 마지막으로 옮긴 수 번호. */
  lastShift: number;
  /** 봇 수마다의 단계(기록). */
  path: number[];
}

/** 판 안에서 둘 수 있는 단계의 끝: 범위에 `overshoot` 를 더하고 엔진 단계 안으로 자른 것. */
const reachOf = (b: AdaptiveBot, rules: AdaptRules): [number, number] => [
  Math.max(1, b.levels[0] - rules.overshoot),
  Math.min(ENGINE_LEVELS.length, b.levels[1] + rules.overshoot),
];

/** 시작 단계에서 위아래로 옮길 수 있는 폭: `maxDrift` 와 (범위 + `overshoot`) 끝까지의 거리 중 작은 것. */
export const driftOf = (b: AdaptiveBot, start: number, rules: AdaptRules = ADAPT): number => {
  const [lo, hi] = reachOf(b, rules);
  return Math.max(0, Math.min(rules.maxDrift, start - lo, hi - start));
};

const clampTo = (b: AdaptiveBot, n: number) =>
  Math.max(b.levels[0], Math.min(b.levels[1], Math.round(n)));

/** 이 레이팅에 가장 가까운 단계(범위 안). */
export function nearestLevel(b: AdaptiveBot, rating: number): number {
  let best = b.levels[0];
  for (let n = b.levels[0]; n <= b.levels[1]; n++)
    if (
      Math.abs(ratingOf(levelOf(n).bot) - rating) < Math.abs(ratingOf(levelOf(best).bot) - rating)
    )
      best = n;
  return best;
}

/**
 * 판의 시작 단계: 내 추정 레이팅이 있으면 그 근처, 없으면 지난 판이 남긴 단계, 그것도 없으면 범위 가운데.
 */
export function startLevel(
  b: AdaptiveBot,
  estimate: number | null,
  remembered: number | null,
): number {
  if (estimate !== null) return nearestLevel(b, estimate);
  if (remembered !== null) return clampTo(b, remembered);
  return clampTo(b, (b.levels[0] + b.levels[1]) / 2);
}

/**
 * 판이 끝난 뒤 다음 판의 단계(추정이 없을 때 쓴다): 내가 이기면 위, 지면 아래. 어디서 옮기는지는 `rules.carry`.
 */
export function nextRemembered(
  b: AdaptiveBot,
  st: Pick<AdaptState, "start" | "level">,
  humanScore: number,
  rules: AdaptRules = ADAPT,
): number {
  const r = humanScore > 0.5 ? 1 : humanScore < 0.5 ? -1 : 0;
  if (rules.carry === "start") return clampTo(b, st.start + r);
  if (rules.carry === "step1")
    return clampTo(b, st.start + Math.max(-1, Math.min(1, st.level - st.start + r)));
  return clampTo(b, st.level + r);
}

export const newAdaptState = (level: number): AdaptState => ({
  level,
  start: level,
  lastShift: -ADAPT.gapPlies,
  path: [],
});

/**
 * 판세 신호(봇 쪽 값): 엔진 단계는 고른 수의 값(확인 읽기로 다시 읽었으면 그 값), 모양 점수 단계(L)는 둔 뒤 국면을
 * 엔진에 `evalNodes` 로 물은 값. `after` 는 봇의 수까지 둔 수순이다.
 */
export async function adaptiveValue(
  level: number,
  decision: { value: number | null; reason: string },
  after: readonly Move[],
  engine: EnginePort,
): Promise<number | null> {
  if (levelOf(level).bot.tier !== "L") return decision.value;
  if (decision.reason === "win") return null;
  const r = await engine.search(placementsFor(after), { nodes: ADAPT.evalNodes, nbest: 1 });
  const reply = candidatesOf(r)[0];
  return reply ? -rawValue(reply) : null;
}

/** 봇이 한 수를 둔 뒤 상태를 옮긴다. 판세 신호(`adaptiveValue`)가 크게 기울면 한 단계 느슨하게 · 세게. */
export function adaptStep(
  b: AdaptiveBot,
  st: AdaptState,
  a: {
    ply: number;
    /** 판세 신호(`adaptiveValue`, 엔진 ev 봇 쪽). 모르면 null. */
    value: number | null;
  },
  rules: AdaptRules = ADAPT,
): AdaptState {
  const signal = a.value === null ? null : Math.max(-5, Math.min(5, a.value / EV_SCALE));
  let level = st.level;
  let lastShift = st.lastShift;
  if (signal !== null && a.ply - st.lastShift >= rules.gapPlies) {
    const want = signal >= rules.swing ? level - 1 : signal <= -rules.swing ? level + 1 : level;
    const d = driftOf(b, st.start, rules);
    const [lo, hi] = reachOf(b, rules);
    const next = Math.max(lo, Math.min(hi, Math.max(st.start - d, Math.min(st.start + d, want))));
    if (next !== level) {
      level = next;
      lastShift = a.ply;
    }
  }
  return { ...st, level, lastShift, path: [...st.path, st.level] };
}

/** 그 단계의 엔진 정의에 적응형 봇의 이름 · 색 · 말을 입힌 것. 세기 칸은 단계 그대로다. */
export function adaptiveDefinition(b: AdaptiveBot, level: number): BotDefinition {
  const base = levelOf(level).bot;
  return {
    ...base,
    id: b.id,
    version: b.version,
    name: b.name,
    color: b.color,
    category: "adaptive",
    lines: b.lines,
    blurb: b.blurb,
  };
}

/** 범위 양 끝 단계의 레이팅(목록에 «변동 lo ~ hi» 로 보인다). */
export function adaptiveRange(b: AdaptiveBot): [number, number] {
  return [ratingOf(levelOf(b.levels[0]).bot), ratingOf(levelOf(b.levels[1]).bot)];
}

/** 정의 검사(시험용): 범위가 단계 안이고 비어 있지 않다. */
export function adaptiveIssues(b: AdaptiveBot): string[] {
  const out: string[] = [];
  const [lo, hi] = b.levels;
  if (!(lo >= 1 && hi <= ENGINE_LEVELS.length && lo < hi))
    out.push(`${b.id}: levels 범위가 이상해요`);
  if (!/^#[0-9a-fA-F]{6}$/.test(b.color)) out.push(`${b.id}: color`);
  return out;
}
