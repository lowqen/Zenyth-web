import { describe, expect, it } from "vitest";
import { Grid } from "../../src/core/bots/grid";
import { seededRng } from "../../src/core/bots/rng";
import { EV_SCALE } from "../../src/core/bots/values";
import { pick, reganWeights } from "../../src/core/bots/select";
import { DEFAULT_PARAMS, decidedByQuick, type SearchRec } from "./common";
import { canonicalLine, logistic, swapDeciders } from "./game-stats";
import { LOSS_EDGES, estimator, lossBin, lossCurve } from "./rating-from-loss";
import { fitRegan, logProb, type ChoiceSet } from "./regan-fit";
import { shapeResponse } from "./response";

describe("Regan 맞춤", () => {
  const rng = seededRng(7);
  const n = 20_000;
  const m = 6;
  const set: ChoiceSet = {
    n,
    m,
    delta: new Float32Array(n * m),
    chosen: new Uint8Array(n),
    cluster: Int32Array.from({ length: n }, (_, i) => i % 400),
  };
  // 봇이 실제로 쓰는 선택 함수(select.ts)로 수를 뽑아, 같은 모형을 되찾는지 본다.
  for (let i = 0; i < n; i++) {
    const v = Array.from({ length: m }, (_, j) => (j === 0 ? 0 : -EV_SCALE * 3 * rng.next()));
    set.chosen[i] = pick(reganWeights(v, 0.35, 0.6), rng);
    v.forEach((x, j) => (set.delta[i * m + j] = -x / EV_SCALE));
  }
  it("봇 선택 함수로 만든 자료에서 s · c 를 되찾는다", () => {
    const f = fitRegan(set);
    expect(f.converged).toBe(true);
    expect(Math.abs(Math.log(f.s / 0.35))).toBeLessThan(4 * f.seLnS);
    expect(Math.abs(Math.log(f.c / 0.6))).toBeLessThan(4 * f.seLnC);
    expect(f.seLnS).toBeLessThan(0.1);
  });
  it("logProb 는 reganWeights 의 확률과 같고 빈 후보(NaN)를 무시한다", () => {
    const w = reganWeights([0, -100, -300], 0.35, 0.6);
    const p = w[1]! / w.reduce((a, b) => a + b, 0);
    expect(logProb([0, 0.5, 1.5, NaN], 0, 4, 1, 0.35, 0.6)).toBeCloseTo(Math.log(p), 10);
  });
});

describe("손실 분포 → 레이팅", () => {
  it("구간 경계", () => {
    expect(lossBin(0)).toBe(0);
    expect(lossBin(0.05)).toBe(1);
    expect(lossBin(0.5)).toBe(4);
    expect(lossBin(99)).toBe(LOSS_EDGES.length - 1);
  });
  it("두 구간을 섞은 분포는 그 사이 레이팅이 된다", () => {
    const a = [500, 10, 60, 80, 90, 80, 70, 50, 40, 20];
    const b = [700, 10, 70, 70, 60, 40, 25, 15, 7, 3];
    const est = estimator(lossCurve([1800, 2600], [a, b]));
    expect(est(a)).toBeCloseTo(1800, -2);
    expect(est(b)).toBeCloseTo(2600, -2);
    const mid = est(a.map((x, i) => Math.sqrt(x * b[i]!)));
    expect(mid).toBeGreaterThan(2100);
    expect(mid).toBeLessThan(2300);
  });
});

describe("타라구치 · 오프닝", () => {
  it("교환이 없으면 고르는 쪽은 그 수를 두지 않은 사람이다", () => {
    expect(swapDeciders("-----").map((d) => d.decider)).toEqual([1, 0, 1, 0, 1]);
  });
  it("교환을 거꾸로 푼다", () => {
    // 끝의 흑(0)이 5수 뒤에 바꿔서 흑이 됐다 — 고른 사람은 0.
    const d = swapDeciders("----R");
    expect(d[4]).toEqual({ move: 5, swapped: true, decider: 0 });
    expect(d.slice(0, 4).map((x) => x.decider)).toEqual([0, 1, 0, 1]);
  });
  it("대칭인 수순은 같은 꼴이 되고, 앞부분을 잘라도 같다", () => {
    const line = [112, 97, 83, 100, 126];
    const turn = (c: number) => (14 - (c % 15)) * 15 + ((c / 15) | 0);
    expect(canonicalLine(line.map(turn))).toEqual(canonicalLine(line));
    expect(canonicalLine(line).slice(0, 3)).toEqual(canonicalLine(line.slice(0, 3)));
  });
  it("로지스틱 맞춤", () => {
    const rng = seededRng(3);
    const d = Array.from({ length: 20_000 }, () => {
      const x = 4 * rng.next() - 2;
      return { x, y: rng.next() < 1 / (1 + Math.exp(-0.3 - 0.9 * x)) ? 1 : 0 };
    });
    const f = logistic(d);
    expect(f.intercept).toBeCloseTo(0.3, 0);
    expect(Math.abs(f.slope! - 0.9)).toBeLessThan(4 * f.slopeSe!);
  });
});

describe("1차 훑기의 결판 판정", () => {
  const rec = (ev: number | null, mate: number | null): SearchRec => ({
    c: [[0, ev, mate]],
    d: 0,
    n: 0,
    b: 0,
  });
  it("승패 수순은 결판이고, -M0(JSON 에서는 0)도 그렇다", () => {
    expect(decidedByQuick(rec(null, 3), DEFAULT_PARAMS)).toBe(true);
    expect(decidedByQuick(rec(null, -0), DEFAULT_PARAMS)).toBe(true);
    const saved = JSON.parse(JSON.stringify(rec(null, -0))) as SearchRec;
    expect(saved.c[0]![2]).toBe(0);
    expect(decidedByQuick(saved, DEFAULT_PARAMS)).toBe(true);
    expect(decidedByQuick(rec(0, null), DEFAULT_PARAMS)).toBe(false);
  });
});

describe("위협 응수 판정", () => {
  const grid = (black: [number, number][], white: [number, number][]) => {
    const g = new Grid(15);
    for (const [x, y] of black) g.set(x, y, 1);
    for (const [x, y] of white) g.set(x, y, 2);
    return g;
  };
  it("열린 3 을 막으면 neutral, 먼 곳에 두면 아니다", () => {
    const g = grid([[5, 7], [6, 7], [7, 7]], [[3, 3], [11, 11]]); // prettier-ignore
    const last = { x: 7, y: 7 };
    const block = shapeResponse(g, last, 2, { x: 8, y: 7 }, { x: 11, y: 11 });
    expect(block).toMatchObject({ cls: "openThree", neutral: true, diagonal: false });
    expect(shapeResponse(g, last, 2, { x: 1, y: 13 }, null).neutral).toBe(false);
  });
  it("한쪽이 막힌 4 를 막지 않으면 neutral 이 아니다", () => {
    const g = grid([[5, 7], [6, 7], [7, 7], [8, 7]], [[4, 7], [0, 0]]); // prettier-ignore
    const r = shapeResponse(g, { x: 8, y: 7 }, 2, { x: 0, y: 1 }, null);
    expect(r).toMatchObject({ cls: "four", openFour: false, neutral: false });
  });
});
