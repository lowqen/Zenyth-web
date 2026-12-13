import { sampleIndex, type Rng } from "../../src/core/bots/rng";
import { reganWeights } from "../../src/core/bots/select";

/** 고른 값들의 평균 손실(그중 가장 좋은 것과의 차). */
export const meanLoss = (v: readonly number[]): number => {
  const best = Math.max(...v);
  return v.reduce((s, x) => s + (best - x), 0) / v.length;
};

/**
 * 봇이 바탕(`offerPool`)에서 Regan 무게로 `take` 개를 하나씩 뽑을 때의 평균 손실을 `draws` 번 뽑아 평균한다
 * (`t10-offers.ts`, docs/봇-대국-설계.md §7.1). `values` 는 봇이 보는 값, `xs` 는 같은 수의 채점 값이다.
 *
 * **예전과 비트 단위로 같다.** Regan 무게는 칸마다 (값, 남은 것 중 최댓값, s, c) 로만 정해지므로, 뽑은 칸이 최댓값이
 * 아니면 남은 칸의 무게는 그대로다. 그때는 그 칸만 지우고, 최댓값을 뽑았을 때만 다시 센다. 예전에는 뽑을 때마다
 * 객체 배열을 새로 만들고 무게를 모두 다시 셌다(표본마다 16 × 400 × 10번).
 */
export function meanDrawLoss(
  values: readonly number[],
  xs: readonly number[],
  s: number,
  c: number,
  take: number,
  draws: number,
  rng: Rng,
): number {
  const w0 = reganWeights(values, s, c);
  const best0 = values.length > 0 ? Math.max(...values) : NaN;
  let acc = 0;
  for (let d = 0; d < draws; d++) {
    const lv = values.slice();
    const lx = xs.slice();
    let w = w0.slice();
    let best = best0;
    const got: number[] = [];
    while (got.length < take && lv.length > 0) {
      const i = sampleIndex(w, rng);
      got.push(lx[i]!);
      const removed = lv[i]!;
      lv.splice(i, 1);
      lx.splice(i, 1);
      w.splice(i, 1);
      // 최댓값(또는 NaN 이 섞인 값)이 빠졌다 — 남은 것의 무게가 바뀐다.
      if (!(removed < best) && lv.length > 0) {
        w = reganWeights(lv, s, c);
        best = Math.max(...lv);
      }
    }
    acc += meanLoss(got);
  }
  return acc / draws;
}
