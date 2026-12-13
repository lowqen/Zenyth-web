import { describe, expect, it } from "vitest";
import { sampleIndex, seededRng } from "../../src/core/bots/rng";
import { reganWeights } from "../../src/core/bots/select";
import { meanDrawLoss, meanLoss } from "./offer-draws";

/** 예전 `t10-offers.ts` 의 고리 그대로(뽑을 때마다 무게를 모두 다시 센다). */
function before(
  values: number[],
  xs: number[],
  s: number,
  c: number,
  take: number,
  draws: number,
  seed: number,
): number {
  const rng = seededRng(seed);
  let acc = 0;
  for (let d = 0; d < draws; d++) {
    const left = values.map((v, k) => ({ v, x: xs[k]! }));
    const got: number[] = [];
    while (got.length < take && left.length > 0) {
      const i = sampleIndex(
        reganWeights(
          left.map((p) => p.v),
          s,
          c,
        ),
        rng,
      );
      got.push(left[i]!.x);
      left.splice(i, 1);
    }
    acc += meanLoss(got);
  }
  return acc / draws;
}

describe("T10 제시 뽑기의 평균 손실", () => {
  it("예전 고리와 비트 단위로 같다(값 겹침 · 최댓값 여럿 · 바탕이 뽑을 수보다 적음 포함)", () => {
    const S = [0.02, 0.05, 0.1, 0.3, 1, 3, 12];
    let seed = 11;
    const r = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    for (let t = 0; t < 120; t++) {
      const n = 1 + Math.floor(r() * 24);
      const values = Array.from({ length: n }, () =>
        r() < 0.2 ? 100 : Math.round((r() - 0.5) * 900),
      );
      const xs = Array.from({ length: n }, () => (r() - 0.5) * 4);
      const take = 1 + Math.floor(r() * 12);
      for (const s of S) {
        const a = before(values, xs, s, 1.3, take, 30, t + 1);
        const b = meanDrawLoss(values, xs, s, 1.3, take, 30, seededRng(t + 1));
        expect(Object.is(a, b)).toBe(true);
      }
    }
  });
});
