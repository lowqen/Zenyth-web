import type { BotDefinition, LineEvent } from "./definition";
import type { DecisionReason } from "./policy";
import type { Rng } from "./rng";
import type { Threat } from "./shapes";
import { EV_SCALE } from "./values";

/**
 * 대국 중 말풍선(docs/봇-대국-설계.md §7 «대국 중»). 봇이 한 수를 두고 나서 무슨 말을 할지 정한다. 판단은 봇이 이미
 * 가진 것만 쓴다(엔진을 더 부르지 않는다): 봇이 고른 수의 값이 지난 수보다 크게 오르면 상대의 실수(`blunder`), 크게
 * 내리면 상대의 좋은 수(`goodMove`), 봇의 수가 4 · 열린 3 을 만들면 `threat`. L 봇은 값이 모양 점수라 견주지 않고,
 * 상대가 4 · 열린 3 을 만들었을 때 `goodMove` 로 본다.
 */

/** 값 비교의 한도(로짓). 메이트 값이 그대로 들어가 «조금 덜 이김»이 급변으로 읽히지 않게 자른다. */
const CLAMP = 5 * EV_SCALE;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));

/** 상대의 실수로 보는 오름(로짓)과 좋은 수로 보는 내림. */
export const BLUNDER_RISE = 1.2;
export const GOOD_DROP = 1.0;

/** 말과 말 사이에 적어도 이만큼 수가 지나야 한다(봇 수 셋). 판 시작 · 끝의 말은 따로다. */
export const LINE_GAP = 6;
/** 조건이 맞아도 이 확률로만 말한다. */
export const LINE_CHANCE = 0.6;

const strong = (ts: readonly Threat[]) =>
  ts.some((t) => t.kind === "openFour" || t.kind === "four" || (t.kind === "three" && !t.split));

export function lineEvent(a: {
  bot: BotDefinition;
  reason: DecisionReason;
  /** 봇이 고른 수의 값(봇 쪽), 지난 봇 수의 값. 모르면 null. */
  value: number | null;
  prevValue: number | null;
  /** 상대의 마지막 수가 만든 모양, 봇의 수가 만든 모양. */
  humanThreats: readonly Threat[];
  botThreats: readonly Threat[];
}): LineEvent | null {
  if (a.reason === "win" || a.reason === "book") return null;
  if (a.bot.tier !== "L" && a.value !== null && a.prevValue !== null) {
    const d = (clamp(a.value) - clamp(a.prevValue)) / EV_SCALE;
    if (d >= BLUNDER_RISE) return "blunder";
    if (d <= -GOOD_DROP) return "goodMove";
  } else if (a.bot.tier === "L" && strong(a.humanThreats)) return "goodMove";
  if (strong(a.botThreats)) return "threat";
  return null;
}

/** 그 상황의 봇 말 한 줄(화면 언어). 정의에 없으면 null — 부르는 쪽이 기본 문구를 쓴다. */
export function pickLine(
  bot: BotDefinition,
  ev: LineEvent,
  lang: "ko" | "en",
  rng: Rng,
): string | null {
  const ls = bot.lines[ev];
  if (!ls || ls.length === 0) return null;
  return ls[Math.min(ls.length - 1, Math.floor(rng.next() * ls.length))]![lang];
}
