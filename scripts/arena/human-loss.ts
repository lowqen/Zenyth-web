/**
 * 사람 기보(B1h, `content/bots/human-stats.json`)의 손실 분포를 봇과 견주는 공용 조각. 노드별 s 맞추기(`fit-skill.ts`)와
 * 사람 척도 환산(`scale.ts`)이 같이 쓴다.
 *
 * 국면 단계(초반 · 중반 · 끝)마다 손실 구간의 로그 비율을 레이팅의 2차식으로 매끄럽게 한다. 자료가 얇은 1700 아래에서
 * 레이팅대마다 튀는 것을 줄이려는 것이다. 봇 국면은 수 번호 구간마다 사람 기보의 비율로 무게를 준다(봇의 긴 비김 판 몇
 * 개가 끝 단계를 다 차지하지 않게).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sum } from "../b1h/bands";
import { LOSS_EDGES, logpAt, type LossCurve } from "../b1h/rating-from-loss";
import { PHASES } from "./loss";

/** 사람 기보(채점에 쓴 국면)의 수 번호 구간별 국면 수. B1h 특징 파일에서 센 값이다. */
export const PLY_EDGES = [5, 8, 11, 15, 20, 25, 30, 40, 50, 60, 80, 226];
export const HUMAN_PLY = [
  52464, 80128, 131078, 165327, 146555, 116441, 168908, 109404, 69596, 68195, 31889,
];
export const plyBin = (ply: number): number =>
  PLY_EDGES.findIndex((_, i) => ply < PLY_EDGES[i + 1]!);

export const human = JSON.parse(readFileSync(resolve("content/bots/human-stats.json"), "utf8")) as {
  scoring: { childOffset: number };
  bands: { rating: number; phaseHist: number[][] }[];
  validation: {
    blocks: {
      games: number;
      positionsPerBlock: number;
      lossDistribution: { bias: number; rmse: number };
    }[];
  };
};
/** 사람 레이팅대의 평균 레이팅 — 자료가 닿는 범위. */
export const centers = human.bands.map((b) => b.rating);

function solve(A: number[][], b: number[]): number[] {
  const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < b.length; c++)
    for (let r = 0; r < b.length; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let j = c; j <= b.length; j++) M[r]![j]! -= f * M[c]![j]!;
    }
  return M.map((r, i) => r[b.length]! / r[i]!);
}

/** 구간마다 로그 비율을 레이팅의 2차식으로. 50점 격자(900~3300)에 펴 둔다. `at` 은 레이팅대마다 평균 레이팅이다. */
export function smooth(hist: number[][], at0: readonly number[] = centers): LossCurve {
  const basis = (R: number) => {
    const x = (R - 2200) / 400;
    return [1, x, x * x];
  };
  const coef = LOSS_EDGES.map((_, b) => {
    const A = [0, 1, 2].map(() => [0, 0, 0]);
    const y = [0, 0, 0];
    hist.forEach((row, i) => {
      const f = basis(at0[i]!);
      const w = row[b]! + 0.5;
      const l = Math.log(w / (sum(row) + 0.5 * row.length));
      f.forEach((u, p) => {
        y[p]! += w * u * l;
        f.forEach((v, q) => (A[p]![q]! += w * u * v));
      });
    });
    return solve(A, y);
  });
  const at: number[] = [];
  const logp: number[][] = [];
  for (let R = 900; R <= 3300; R += 50) {
    const l = coef.map((k) => sum(basis(R).map((v, i) => v * k[i]!)));
    const z = Math.log(sum(l.map(Math.exp)));
    at.push(R);
    logp.push(l.map((v) => v - z));
  }
  return { centers: at, logp };
}

/** 단계마다 사람 손실 곡선. */
export const curves: LossCurve[] = PHASES.map((_, h) =>
  smooth(human.bands.map((b) => b.phaseHist[h]!)),
);

/**
 * 세 단계의 손실 구간 수(무게를 준 값)를 함께 놓고 가장 그럴듯한 레이팅. 단계마다 따로 내려면 `phase` 를 준다.
 */
export function jointEstimator(lo = 1000, hi = 3200, step = 5, cs: readonly LossCurve[] = curves) {
  const grid: { R: number; lp: number[][] }[] = [];
  for (let R = lo; R <= hi; R += step) grid.push({ R, lp: cs.map((c) => logpAt(c, R)) });
  return (t: readonly (readonly number[])[], phase?: number): number => {
    let best = -Infinity;
    let at = lo;
    for (const g of grid) {
      let ll = 0;
      t.forEach((h, q) => {
        if (phase !== undefined && q !== phase) return;
        h.forEach((v, b) => v && (ll += v * g.lp[q]![b]!));
      });
      if (ll > best) {
        best = ll;
        at = g.R;
      }
    }
    return at;
  };
}
