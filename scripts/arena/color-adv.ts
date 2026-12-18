/**
 * 흑백 이점 맞추기(docs/봇-대국-설계.md §8 4단계 P4). 판마다 `P(흑 점수) = logistic((R흑 − R백 + A) / 400)` 의 A 를 레이팅대마다
 * 맞추고, 오차는 대진 쌍(`pairOf`)을 한 묶음으로 본 샌드위치 추정이다(`free.ts` 와 같은 식).
 *
 * P4 규칙: 똑같은 수순의 판은 한 번만 세고, 95% 범위가 0 을 걸치면 0, 아니면 잰 값을 쓴다(`use`).
 */
import type { GameResult } from "./game";
import { pairOf } from "./plans";

export const BANDS: readonly [number, number][] = [
  [0, 1000],
  [1000, 1500],
  [1500, 2000],
  [2000, 2400],
  [2400, 9999],
];

const K = Math.LN10 / 400;
const logistic = (x: number) => 1 / (1 + Math.exp(-x));

export interface AdvRow {
  /** 흑 표시 레이팅 − 백 표시 레이팅. */
  d: number;
  /** 흑 점수 1 · 0.5 · 0. */
  score: number;
  /** 대진 쌍 번호(흑백을 바꾼 두 판이 한 묶음). */
  pair: number;
}

export interface AdvFit {
  /** 잰 A. 흑이 다 이겼거나 다 졌으면 `null`(그때는 `bound`). */
  measured: number | null;
  ci95: number | null;
  /** 흑이 다 이기면 95% 로 «A ≥ bound», 다 지면 «A ≤ bound». */
  bound?: number;
}

export function fitAdvantage(rows: readonly AdvRow[]): AdvFit {
  if (rows.length === 0) return { measured: null, ci95: null };
  const score = rows.reduce((s, r) => s + r.score, 0) / rows.length;
  const pairs = new Set(rows.map((r) => r.pair)).size;
  if (score >= 1 - 1e-9 || score <= 1e-9) {
    // 한쪽이 다 이겼다: 95% 로 «흑 점수 ≥ 0.05^(1/쌍 수)» 인 가장 작은 A(다 졌으면 부호를 뒤집어).
    const p = 0.05 ** (1 / pairs);
    const a = Math.round(Math.log(p / (1 - p)) / K);
    return { measured: null, ci95: null, bound: score > 0.5 ? a : -a };
  }
  let A = 0;
  for (let it = 0; it < 100; it++) {
    let g1 = 0;
    let h = 0;
    for (const r of rows) {
      const p = logistic(K * (r.d + A));
      g1 += (r.score - p) * K;
      h += p * (1 - p) * K * K;
    }
    const step = g1 / h;
    A += Math.max(-400, Math.min(400, step));
    if (Math.abs(step) < 1e-6) break;
  }
  let h = 0;
  const by = new Map<number, number>();
  for (const r of rows) {
    const p = logistic(K * (r.d + A));
    h += p * (1 - p) * K * K;
    by.set(r.pair, (by.get(r.pair) ?? 0) + (r.score - p) * K);
  }
  const v = [...by.values()].reduce((s, u) => s + u * u, 0) / (h * h);
  return { measured: Math.round(A), ci95: Math.round(1.96 * Math.sqrt(v)) };
}

/** P4 규칙으로 쓸 값: 95% 범위가 0 을 걸치면 0, 한쪽이 다 이겼으면 그 경계, 판이 없으면 0. */
export function useOf(f: AdvFit): number {
  if (f.measured === null) return f.bound ?? 0;
  return Math.abs(f.measured) <= f.ci95! ? 0 : f.measured;
}

/** 똑같은 판(흑 · 백 봇 · 개시 · 수순)은 처음 것만 남긴다. */
export function dedupe<T extends Pick<GameResult, "black" | "white" | "openingName" | "moves">>(
  games: readonly T[],
): T[] {
  const seen = new Set<string>();
  return games.filter((g) => {
    const k = `${g.black}|${g.white}|${g.openingName}|${g.moves.join(",")}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export interface AdvBand extends AdvFit {
  from: number;
  to: number;
  games: number;
  blackScore: number | null;
  use: number;
}

/** 레이팅대(두 봇 표시 레이팅의 평균)마다 A. `display` 는 봇 이름 → 표시 레이팅. */
export function advantageBands(
  games: readonly Pick<GameResult, "id" | "black" | "white" | "score">[],
  display: (bot: string) => number,
): AdvBand[] {
  return BANDS.map(([from, to]) => {
    const gs = games.filter((g) => {
      const m = (display(g.black) + display(g.white)) / 2;
      return m >= from && m < to;
    });
    const fit = fitAdvantage(
      gs.map((g) => ({
        d: display(g.black) - display(g.white),
        score: g.score,
        pair: pairOf(g.id),
      })),
    );
    const blackScore = gs.length ? gs.reduce((s, g) => s + g.score, 0) / gs.length : null;
    return { from, to, games: gs.length, blackScore, ...fit, use: useOf(fit) };
  });
}
