/**
 * 봇이 실제로 고른 한 수 대신 **고를 확률 전체**로 손실 분포를 낸다(docs/봇-대국-설계.md §4.4 «수 번호 곡선 확인»).
 * 같은 국면 · 같은 엔진 후보에서 곡선을 켠 봇과 끈 봇을 나란히 재므로, 뽑기와 국면 차이의 잡음이 사라진다.
 * 지각 실수는 넣지 않는다(두 봇이 같다).
 */
import { reganWeights, skillAtPly } from "../../src/core/bots/select";
import type { Candidate } from "../../src/core/bots/values";
import { valuesWithVision } from "../../src/core/bots/vision";
import type { ArenaBot } from "./anchors";

/** 후보마다 이 봇이 고를 확률. 소수 시야는 두 정수 시야의 평균이다(판마다 하나로 정하는 것의 기댓값). */
export function choiceProbs(
  { bot, plyCurve }: ArenaBot,
  cands: readonly Candidate[],
  stones: number,
): number[] {
  const { s, c } = plyCurve ? skillAtPly(bot.skill.s, bot.skill.c, stones) : bot.skill;
  const v = bot.skill.vcfVision;
  const lo = v === null ? null : Math.floor(v);
  const up = v === null ? 0 : v - Math.floor(v);
  const at = (vision: number | null) => {
    const w = reganWeights(valuesWithVision(cands, vision), s, c);
    const z = w.reduce((a, b) => a + b, 0);
    return w.map((x) => x / z);
  };
  const p = at(lo);
  if (lo === null || up === 0) return p;
  const q = at(lo + 1);
  return p.map((x, i) => (1 - up) * x + up * q[i]!);
}
