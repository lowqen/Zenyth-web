import adaptiveJson from "../../../content/bots/adaptive.json";
import type { BotDefinition, BotLine, LineEvent } from "./definition";
import { ENGINE_LEVELS, levelOf, ratingOf } from "./levels";
import type { Threat } from "./shapes";
import { EV_SCALE } from "./values";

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
  /** 봇 쪽 값(승률 로짓)이 이만큼 넘게 기울면 옮긴다. */
  swing: 1.5,
  /** 한 번 옮긴 뒤 이만큼 수(plies)가 지나야 또 옮긴다(봇 수 둘). */
  gapPlies: 4,
  /** 판 안에서 시작 단계에서 벗어날 수 있는 단계 수. */
  maxDrift: 3,
  /** 모양 점수 단계(L)의 기세: 지난 기세에 곱하는 값. */
  momentumDecay: 0.6,
} as const;

export interface AdaptState {
  /** 지금 두는 단계. */
  level: number;
  /** 이 판을 시작한 단계. */
  start: number;
  /** 마지막으로 옮긴 수 번호. */
  lastShift: number;
  /** 모양 점수 단계의 기세(봇의 강한 위협 − 상대의 강한 위협, 지난 값은 줄여 간다). */
  momentum: number;
  /** 봇 수마다의 단계(기록). */
  path: number[];
}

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

/** 판이 끝난 뒤 다음 판의 단계(추정이 없을 때 쓴다): 내가 이기면 한 단계 위, 지면 한 단계 아래. */
export function nextRemembered(b: AdaptiveBot, endLevel: number, humanScore: number): number {
  return clampTo(b, endLevel + (humanScore > 0.5 ? 1 : humanScore < 0.5 ? -1 : 0));
}

export const newAdaptState = (level: number): AdaptState => ({
  level,
  start: level,
  lastShift: -ADAPT.gapPlies,
  momentum: 0,
  path: [],
});

const strong = (ts: readonly Threat[]) =>
  ts.some((t) => t.kind === "openFour" || t.kind === "four" || (t.kind === "three" && !t.split));

/**
 * 봇이 한 수를 둔 뒤 상태를 옮긴다. 엔진 단계는 고른 수의 값(봇 쪽, 승률 로짓)을, 모양 점수 단계(L)는 값이 모양
 * 점수라 견줄 수 없어 «강한 위협을 누가 더 만들었나»의 기세를 본다.
 */
export function adaptStep(
  b: AdaptiveBot,
  st: AdaptState,
  a: {
    ply: number;
    /** 봇이 고른 수의 값(엔진 ev, 봇 쪽). 모르면 null. */
    value: number | null;
    humanThreats: readonly Threat[];
    botThreats: readonly Threat[];
  },
): AdaptState {
  const tier = levelOf(st.level).bot.tier;
  const momentum =
    st.momentum * ADAPT.momentumDecay +
    (strong(a.botThreats) ? 1 : 0) -
    (strong(a.humanThreats) ? 1 : 0);
  let signal: number | null;
  if (tier === "L") signal = momentum;
  else if (a.value === null) signal = null;
  else signal = Math.max(-5, Math.min(5, a.value / EV_SCALE));
  let level = st.level;
  let lastShift = st.lastShift;
  if (signal !== null && a.ply - st.lastShift >= ADAPT.gapPlies) {
    const want = signal >= ADAPT.swing ? level - 1 : signal <= -ADAPT.swing ? level + 1 : level;
    const bounded = Math.max(st.start - ADAPT.maxDrift, Math.min(st.start + ADAPT.maxDrift, want));
    const next = clampTo(b, bounded);
    if (next !== level) {
      level = next;
      lastShift = a.ply;
    }
  }
  return { ...st, level, lastShift, momentum, path: [...st.path, st.level] };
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
