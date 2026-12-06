import type { LapseParams } from "./definition";
import type { Threat } from "./shapes";

/**
 * 눈에 띄는 정도(docs/봇-대국-설계.md §3.4). 상대의 마지막 수가 만든 위협을 종류로 나누고,
 * 그 종류 · 대각선 · 여러 줄 여부로 «못 볼 확률»을 정한다.
 */
export type ThreatClass = "four" | "openThree" | "splitThree" | "indirect";

export interface ThreatInfo {
  cls: ThreatClass;
  diagonal: boolean;
  /** 위협이 생긴 줄 수. 2 이상이면 «한 수로 두 줄». */
  lines: number;
  /** 봇의 직전 수 근처에서 생겼나(눈에 더 잘 띈다). */
  near?: boolean;
}

/**
 * 마지막 수의 위협을 분류한다. 모양이 없어도 평가가 `swingThreshold` 이상 기울었으면 간접 위협이다.
 * 아무것도 아니면 `null` — 그 수에서는 지각 실수를 따지지 않는다.
 */
export function classifyThreat(
  threats: readonly Threat[],
  swing: number | null,
  swingThreshold: number,
): ThreatInfo | null {
  const fours = threats.filter((t) => t.kind === "four" || t.kind === "openFour");
  const threes = threats.filter((t) => t.kind === "three");
  const lines = fours.length + threes.length;
  if (fours.length > 0) return { cls: "four", diagonal: fours.every((t) => t.diagonal), lines };
  if (threes.length > 0) {
    const open = threes.filter((t) => !t.split);
    const main = open.length > 0 ? open : threes;
    return {
      cls: open.length > 0 ? "openThree" : "splitThree",
      diagonal: main.every((t) => t.diagonal),
      lines,
    };
  }
  if (swing !== null && swing >= swingThreshold)
    return { cls: "indirect", diagonal: false, lines: 0 };
  return null;
}

export function lapseProbability(info: ThreatInfo, p: LapseParams): number {
  let q = p.rates[info.cls] * p.scale;
  if (info.diagonal) q *= p.diagonalFactor;
  if (info.lines >= 2) q *= p.multiFactor;
  if (info.near) q *= p.nearFactor;
  return Math.min(0.95, Math.max(0, q));
}
