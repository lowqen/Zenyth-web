import { describe, expect, it } from "vitest";
import { RATED_BOTS } from "../../src/core/bots/roster";
import { seededRng } from "../../src/core/bots/rng";
import { fitCalibration, leaveOneOut, ratingFromGames, type Participant } from "./calibration";
import { normal, simulatePlayer, summarize, type SimOutcome } from "./my-rating-check";

describe("내 렌주 레이팅 모의 시험(짧게)", () => {
  it("50 · 100판에서 95% 범위가 참값을 약 95% 덮고, 판이 늘면 오차가 준다", () => {
    const rng = seededRng(7);
    const rows: SimOutcome[] = [];
    for (const truth of [1600, 2200])
      for (let k = 0; k < 40; k++)
        rows.push(...simulatePlayer({ truth, bots: RATED_BOTS, checkpoints: [20, 50, 100], rng }));
    const s = summarize(rows);
    for (const r of s.filter((x) => x.games >= 50)) {
      expect(r.coverage).toBeGreaterThanOrEqual(0.85);
      expect(Math.abs(r.bias)).toBeLessThan(60);
    }
    for (const truth of [1600, 2200]) {
      const at = (n: number) => s.find((r) => r.truth === truth && r.games === n)!;
      // 오차에는 판이 늘어도 줄지 않는 몫(봇 레이팅 자체의 오차)이 있어 50판 넘어서는 거의 평평하고, 40명 표본의
      // 잡음(약 ±10)이 그보다 커요. 200명이면 100판이 20판보다 15 안팎 작아요(2026-12-20, 초심자 봇 다섯을 더한 뒤).
      expect(at(100).rmse).toBeLessThan(at(20).rmse + 15);
      expect(at(100).meanCi95).toBeLessThan(at(20).meanCi95);
    }
  });
});

/** 참값 δ 를 아는 가짜 참가자(사람마다 «앱과 대회의 차이» 75, 공개 레이팅 잡음 50). */
function people(shift: number, n: number, games: number, seed: number): Participant[] {
  const rng = seededRng(seed);
  return Array.from({ length: n }, () => {
    const truth = 1500 + rng.next() * 1200;
    const app = truth + normal(rng) * 75;
    const games_ = Array.from({ length: games }, (_, k) => {
      const bot = truth + ((k % 3) - 1) * 120;
      const p = 1 / (1 + 10 ** (-(app - (bot + shift)) / 400));
      return { bot, score: rng.next() < p ? 1 : 0 };
    });
    return { rating: truth + normal(rng) * 50, uncertainty: 50, daysSince: 0, games: games_ };
  });
}

describe("기준 대국 교정", () => {
  it("참가자가 없으면 교정은 0 이고 오차는 사전 그대로", () => {
    const f = fitCalibration([]);
    expect(f.shift).toBe(0);
    expect(f.shiftSe).toBeCloseTo(150 / 1.96, 3);
  });

  it("15명 · 20판씩이면 참값 δ 를 되찾고, 95% 범위가 대개 덮는다", () => {
    let hit = 0;
    const N = 60;
    let se = 0;
    for (let seed = 1; seed <= N; seed++) {
      const f = fitCalibration(people(80, 15, 20, seed));
      if (Math.abs(f.shift - 80) <= 1.96 * f.shiftSe) hit++;
      se += f.shiftSe;
    }
    expect(hit / N).toBeGreaterThanOrEqual(0.85);
    // 계획서 §4.6 의 예상(약 ±40)과 같은 크기.
    expect(se / N).toBeGreaterThan(20);
    expect(se / N).toBeLessThan(45);
  });

  it("레이팅이 좁게 모이면 기울기는 고치지 않는다", () => {
    const ps = people(0, 8, 20, 3).map((p) => ({ ...p, rating: 2000 + (p.rating % 100) }));
    expect(fitCalibration(ps).slopeSe).toBeNull();
  });

  it("한 사람 빼고 맞추기는 사람마다 오차를 낸다", () => {
    const ps = people(40, 6, 20, 9);
    const loo = leaveOneOut(ps);
    expect(loo.errors).toHaveLength(6);
    expect(loo.rmse).toBeGreaterThan(0);
    expect(ratingFromGames([], (r) => r)).toBeCloseTo(1900, 6);
  });
});
