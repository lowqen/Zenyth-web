/**
 * 내 렌주 레이팅 추정의 모의 시험(docs/봇-대국-설계.md §7.2 «검증» 1). 레이팅을 아는 «가상의 나»가 추천 봇과 둔다고
 * 보고, 95% 범위가 참값을 얼마나 덮는지 · 판수에 따라 오차가 어떻게 줄어드는지 잰다. CLI 는 `my-rating-sim.ts`,
 * 짧은 판은 `my-rating.test.ts` 가 돌린다.
 *
 * 세계 하나마다 봇의 «진짜» 레이팅을 표시 값에서 봇 측정 오차(`ratingCi`)와 척도 오차(모든 봇에 같은 몫)만큼 흔들고,
 * 판의 결과는 그 진짜 레이팅으로 뽑는다. 추정은 표시 값으로 한다 — 앱과 같다.
 */
import {
  estimate,
  recommend,
  scaleCi95,
  weighGames,
  type BotInfo,
  type MyGame,
} from "../../src/core/bots/my-rating";
import type { Rng } from "../../src/core/bots/rng";

const Q = Math.LN10 / 400;
const sig = (x: number) => 1 / (1 + Math.exp(-x));
export const SIM_SHA = "sim";
const DAY = 86_400_000;

export function normal(rng: Rng): number {
  const u = Math.max(1e-12, rng.next());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng.next());
}

export interface SimOutcome {
  truth: number;
  /** 묶음 이름으로 쓰는 처음 참값(`drift` 에서는 `truth` 와 다르다). */
  base?: number;
  games: number;
  rating: number;
  ci95: number;
  /** 척도를 참값으로 두고 판수 · 봇 몫만으로 낸 범위. */
  ci95NoScale: number;
  confirmed: boolean;
  /** 범위 말고 나머지 확정 조건(판 · 봇 수 · 가까운 봇 · 흑백)을 채웠나. */
  basics: boolean;
}

/**
 * 모형 밖의 사람(4단계 P6, §8 «4단계: 판단 규칙»).
 *  - `tau`: 앱 실력과 대회 실력의 차이 τ ~ N(0, `tau`). 앱에서는 참값 − τ 로 두고, 덮음은 참값(대회)으로 센다.
 *  - `tier`: 봇 구간(L · M · H)마다 N(0, `tau`) 만큼 다르게 강하다(구간을 표시 레이팅 1000 · 2000 으로 나눈다).
 *  - `drift`: 마지막 판까지 참값이 300 오른다(덮음은 그 시점의 참값으로).
 *  - `grind`: 추천을 따르지 않고 처음 고른 봇 하나만 둔다.
 */
export type Scenario = "base" | "tau" | "tier" | "drift" | "grind";

/**
 * 가상의 나 한 명. 처음 봇은 참값 ±300 안에서 아무거나, 그 뒤로는 다섯 판마다 추정을 다시 내 추천 셋 중 하나를 고른다.
 * 하루에 `perDay` 판, 색은 무작위, 규칙은 균형(흑백 이점 0). `checkpoints` 판수마다 추정을 남긴다.
 */
export function simulatePlayer(a: {
  truth: number;
  bots: readonly BotInfo[];
  checkpoints: readonly number[];
  rng: Rng;
  perDay?: number;
  /** 척도를 흔들지 않는다(척도 몫 없이 견줄 때). */
  noScale?: boolean;
  scenario?: Scenario;
  /** `tau` · `tier` 의 1σ. */
  tau?: number;
}): SimOutcome[] {
  const perDay = a.perDay ?? 3;
  const sc = a.scenario ?? "base";
  const tau = a.tau ?? 75;
  const offset = sc === "tau" ? normal(a.rng) * tau : 0;
  const tierOff = [0, 1, 2].map(() => (sc === "tier" ? normal(a.rng) * tau : 0));
  const tierOf = (r: number) => (r < 1000 ? 0 : r < 2000 ? 1 : 2);
  const shift = a.noScale ? 0 : (normal(a.rng) * scaleCi95(a.truth)) / 1.96;
  const real = new Map(
    a.bots.map((b) => [b.id, b.rating + (normal(a.rng) * b.ci95) / 1.96 + shift]),
  );
  const lookup = (id: string) => a.bots.find((b) => b.id === id);
  const games: MyGame[] = [];
  const out: SimOutcome[] = [];
  const last = Math.max(...a.checkpoints);
  const start = Date.UTC(2026, 0, 1);
  const first = a.bots.filter((b) => Math.abs(b.rating - a.truth) <= 300);
  let pick = first[Math.floor(a.rng.next() * first.length)] ?? a.bots[0]!;
  let recs: BotInfo[] = [];
  /** n 번째 판의 참값(대회 척도). */
  const truthAt = (n: number) => a.truth + (sc === "drift" ? (300 * n) / last : 0);
  for (let n = 1; n <= last; n++) {
    if (sc !== "grind" && n > 1 && (n - 1) % 5 === 0) {
      const e = estimate(games, lookup, SIM_SHA, start + n * DAY);
      if (e) recs = recommend(e.rating, a.bots, weighGames(games, lookup, SIM_SHA).counted);
    }
    if (recs.length) pick = recs[Math.floor(a.rng.next() * recs.length)]!;
    const app = truthAt(n) - offset + tierOff[tierOf(pick.rating)]!;
    const p = sig((app - real.get(pick.id)!) * Q);
    const date = start + Math.floor((n - 1) / perDay) * DAY + (n % perDay) * 60_000;
    games.push({
      date,
      botId: pick.id,
      botVersion: pick.version,
      engineSha: SIM_SHA,
      rule: "taraguchi10",
      opening: null,
      humanColor: a.rng.next() < 0.5 ? "black" : "white",
      score: a.rng.next() < p ? 1 : 0,
      mode: "challenge",
      hints: 0,
      undos: 0,
      moves: [n],
    });
    if (a.checkpoints.includes(n)) {
      const now = date + DAY;
      const e = estimate(games, lookup, SIM_SHA, now)!;
      const e0 = estimate(games, lookup, SIM_SHA, now, () => 0)!;
      out.push({
        truth: truthAt(n),
        base: a.truth,
        games: n,
        rating: e.rating,
        ci95: a.noScale ? e0.ci95 : e.ci95,
        ci95NoScale: e0.ci95,
        confirmed: e.confirmed,
        basics:
          e.counted >= 10 &&
          e.distinctBots >= 5 &&
          e.nearBots >= 3 &&
          e.colors.black > 0 &&
          e.colors.white > 0,
      });
    }
  }
  return out;
}

export interface CoverageRow {
  truth: number;
  games: number;
  n: number;
  coverage: number;
  bias: number;
  rmse: number;
  meanCi95: number;
  confirmed: number;
  /** 확정된(숫자를 보여 주는) 추정만의 덮음. 확정이 없으면 null. */
  coverageConfirmed: number | null;
}

export function summarize(rows: readonly SimOutcome[]): CoverageRow[] {
  const key = (r: SimOutcome) => `${r.base ?? r.truth}|${r.games}`;
  const groups = new Map<string, SimOutcome[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return [...groups.values()].map((g) => {
    const err = g.map((r) => r.rating - r.truth);
    return {
      truth: g[0]!.base ?? g[0]!.truth,
      games: g[0]!.games,
      n: g.length,
      coverage: g.filter((r) => Math.abs(r.rating - r.truth) <= r.ci95).length / g.length,
      bias: err.reduce((s, e) => s + e, 0) / g.length,
      rmse: Math.sqrt(err.reduce((s, e) => s + e * e, 0) / g.length),
      meanCi95: g.reduce((s, r) => s + r.ci95, 0) / g.length,
      confirmed: g.filter((r) => r.confirmed).length / g.length,
      coverageConfirmed: (() => {
        const c = g.filter((r) => r.confirmed);
        return c.length
          ? c.filter((r) => Math.abs(r.rating - r.truth) <= r.ci95).length / c.length
          : null;
      })(),
    };
  });
}
