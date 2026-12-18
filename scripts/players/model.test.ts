import { describe, expect, it } from "vitest";
import { seededRng } from "../../src/core/bots/rng";
import { fitPlayers, inverse, mqSd, type PlayerResult } from "./model";

/** 표준 정규(Box-Muller). */
const gauss = (rnd: () => number) =>
  Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());

describe("대회 선수 레이팅 모형", () => {
  it("결과가 없으면 근거들의 정밀도 가중 평균과 그 σ", () => {
    const [a] = fitPlayers(
      [
        [
          [1800, 100],
          [2000, 100],
        ],
      ],
      [],
    );
    expect(a!.R).toBeCloseTo(1900, 6);
    expect(a!.sd).toBeCloseTo(100 / Math.SQRT2, 6);
  });
  it("같은 두 선수가 한 판 두면 이긴 쪽이 오른 만큼 진 쪽이 내린다", () => {
    const [a, b] = fitPlayers([[[2000, 200]], [[2000, 200]]], [{ i: 0, j: 1, s: 1 }]);
    expect(a!.R - 2000).toBeCloseTo(2000 - b!.R, 6);
    expect(a!.R).toBeGreaterThan(2000);
    expect(a!.sd).toBeLessThan(200);
  });
  it("역행렬", () => {
    const A = [
      [4, 1, 0],
      [1, 3, 1],
      [0, 1, 2],
    ];
    const I = inverse(A);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        expect(A[i]!.reduce((s, v, k) => s + v * I[k]![j]!, 0)).toBeCloseTo(i === j ? 1 : 0, 9);
  });
  it("모의 대회(16명 풀리그, 사전값 반은 있음 · 수의 질 15판): 95% 범위가 참값을 약 95% 덮는다", () => {
    const rng = seededRng(15);
    const rnd = () => rng.next();
    const STYLE = 131;
    const KPOS = 2_862_000;
    let hit = 0;
    let n = 0;
    let sq = 0;
    for (let sim = 0; sim < 200; sim++) {
      const truth = Array.from({ length: 16 }, () => 1900 + 300 * gauss(rnd));
      const field = truth.reduce((s, x) => s + x, 0) / 16;
      const parts = truth.map((t, i) => {
        const ps: [number, number][] = [];
        // 반은 RenjuNet 사전값(±80), 나머지는 참가자 평균 ±350
        ps.push(i % 2 === 0 ? [t + 80 * gauss(rnd), 80] : [field, 350]);
        const pos = 120; // 15판 × 판당 약 8국면
        const sd = mqSd(pos, STYLE, KPOS);
        ps.push([t + sd * gauss(rnd), sd]);
        return ps;
      });
      const results: PlayerResult[] = [];
      for (let i = 0; i < 16; i++)
        for (let j = i + 1; j < 16; j++) {
          const p = 1 / (1 + 10 ** (-(truth[i]! - truth[j]!) / 400));
          results.push({ i, j, s: rnd() < p ? 1 : 0 });
        }
      fitPlayers(parts, results).forEach((f, i) => {
        n++;
        if (Math.abs(f.R - truth[i]!) <= 1.96 * f.sd) hit++;
        sq += (f.R - truth[i]!) ** 2;
      });
    }
    const cover = hit / n;
    expect(cover).toBeGreaterThan(0.92);
    expect(cover).toBeLessThan(0.98);
    expect(Math.sqrt(sq / n)).toBeLessThan(150);
  });
});
