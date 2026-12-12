import { beforeEach, describe, expect, it } from "vitest";
import { useGameStore } from "./gameStore";
import { useBoardStore } from "./boardStore";
import { useEvalHistory } from "./currentAnalysis";
import {
  buildSeries,
  evalAtOrBefore,
  showMarkers,
  splitRuns,
  monotonePath,
  swings,
  tickStep,
} from "./evalSeries";
import { useEngineStore } from "../../engine/engine-state";
import { isSameOrAncestorKey, move, positionKey, type Move } from "../../core/model/move";
import { EMPTY_SNAPSHOT } from "../../engine/engine-types";

/**
 * 보드 분석 — 엔진 없이 돌린다(`game.test.ts` 와 같은 기록기). 분석의 「정지」는 **지금 국면의** 최선수만 둔다.
 * 예전 [대국] | [분석] 탭 격리 시험은 [대국] 탭과 함께 걷었다(2026-12-12).
 */

let stops = 0;

const g = () => useGameStore.getState();
const stones = () => useBoardStore.getState().render.stones;

function fresh() {
  useEngineStore.setState({
    status: "idle",
    analyzing: false,
    owner: null,
    snapshot: EMPTY_SNAPSHOT,
    snapshotKey: null,
    send: () => {},
    stop: () => {
      stops++;
      useEngineStore.setState({ analyzing: false });
    },
  });
  useGameStore.setState({ showForbidden: false });
  g().newGame();
  stops = 0;
}

/** 엔진이 「지금 판」을 읽는 중이라고 꾸민다 — 최선수 `best`. */
function analysing(best: Move, key = positionKey(stones())) {
  useEngineStore.setState({
    status: "searching",
    analyzing: true,
    snapshot: { ...EMPTY_SNAPSHOT, bestMove: best, bestLine: [best] },
    snapshotKey: key,
  });
}

beforeEach(() => fresh());

describe("분석 정지 → 최선수 착수", () => {
  it("빈 판이면 엔진의 답을 기다리지 않고 천원(H8)", () => {
    fresh();
    useEngineStore.setState({ status: "searching", analyzing: true });
    expect(g().stopAnalysis({ playBest: true })).toEqual({ kind: "placed", cell: move(7, 7) });
    expect(stones()).toEqual([move(7, 7)]);
    expect(stops).toBe(1);
  });

  it("지금 국면의 BEST(PV 첫 수)를 둔다", () => {
    fresh();
    g().tap(move(7, 7));
    analysing(move(8, 6));
    expect(g().stopAnalysis({ playBest: true })).toEqual({ kind: "placed", cell: move(8, 6) });
    expect(stones()).toEqual([move(7, 7), move(8, 6)]);
    // 정지가 분석을 껐으므로 둔 뒤에 분석이 다시 붙지 않는다.
    expect(useEngineStore.getState().analyzing).toBe(false);
  });

  it("무른 직후 — 엔진의 답이 **뒤 국면**의 것이면 두지 않고 까닭을 말한다", () => {
    fresh();
    g().tap(move(7, 7));
    g().tap(move(8, 8));
    analysing(move(9, 9)); // 2수 국면의 답
    g().undoMove(); // 판은 1수 국면
    const r = g().stopAnalysis({ playBest: true });
    expect(r.kind).toBe("rejected");
    expect(stones()).toHaveLength(1);
    expect(stops).toBe(1);
  });

  it("설정이 꺼져 있으면 멈추기만", () => {
    fresh();
    g().tap(move(7, 7));
    analysing(move(8, 6));
    expect(g().stopAnalysis({ playBest: false })).toEqual({ kind: "stopped" });
    expect(stones()).toHaveLength(1);
  });

  it("분석 중이 아니었으면 두지 않는다", () => {
    fresh();
    expect(g().stopAnalysis({ playBest: true })).toEqual({ kind: "stopped" });
    expect(stones()).toHaveLength(0);
  });

  it("최선수가 금수 자리면 두지 않는다", () => {
    fresh();
    g().tap(move(7, 7));
    g().tap(move(0, 0));
    useBoardStore.getState().setForbidden([move(8, 6)]);
    analysing(move(8, 6));
    const r = g().stopAnalysis({ playBest: true });
    expect(r.kind).toBe("rejected");
    expect(stones()).toHaveLength(2);
  });

  it("리뷰 · 봇 대국이 엔진을 쥐고 있으면 멈추지도 두지도 않는다", () => {
    fresh();
    g().tap(move(7, 7));
    analysing(move(8, 6));
    useEngineStore.setState({ owner: "bot" });
    const r = g().stopAnalysis({ playBest: true });
    expect(r.kind).toBe("rejected");
    expect(stops).toBe(0);
    useEngineStore.setState({ owner: null });
  });
});

describe("형세 그래프 · 무르기 정리", () => {
  it("국면 키는 수순이다 — 앞 국면은 뒤 국면의 머리다", () => {
    const a = positionKey([move(7, 7)]);
    const b = positionKey([move(7, 7), move(8, 8)]);
    expect(isSameOrAncestorKey(a, b)).toBe(true);
    expect(isSameOrAncestorKey("", b)).toBe(true);
    // 무른 판에서 뒤 국면의 값은 쓰지 않는다.
    expect(isSameOrAncestorKey(b, a)).toBe(false);
    // 「112」는 「11」로 시작하지만 다른 수다 — 쉼표까지 맞아야 머리다.
    expect(isSameOrAncestorKey("11", "112")).toBe(false);
  });

  it("엔진이 평가를 내면 그 국면의 키로 적힌다", () => {
    const key = positionKey([move(7, 7)]);
    const view = { blackPct: 61, blackEval: 40, mate: null };
    useEngineStore.setState({ evalView: view, evalKey: key });
    expect(useEvalHistory.getState().byKey.get(key)).toEqual(view);
  });

  it("대국처럼 한 수 걸러 평가가 있어도 한 줄로 잇는다 — 축만 남던 그래프", () => {
    const v = (blackPct: number) => ({ blackPct, blackEval: null, mate: null });
    // 사람(흑) 차례는 비고 엔진(백) 차례만 평가가 있다: 1 · 3 · 5수.
    const points = [null, v(80), null, v(30), null, v(25), null];
    const s = buildSeries(points);
    expect(s).toEqual([
      { ply: 1, pct: 80 },
      { ply: 3, pct: 30 },
      { ply: 5, pct: 25 },
    ]);
    expect(showMarkers(s)).toBe(true);
    // 읽지 않은 6수의 값은 그 앞의 5수 값이다(몇 수째의 값인지 함께).
    expect(evalAtOrBefore(points, 6)).toEqual({ view: v(25), ply: 5 });
    expect(evalAtOrBefore(points, 0)).toBeNull();
  });

  it("평가가 없으면 점도 없고, 많으면 점 표시를 그리지 않는다", () => {
    expect(buildSeries([null, null])).toEqual([]);
    expect(showMarkers([])).toBe(false);
    const many = Array.from({ length: 40 }, (_, i) => ({
      blackPct: 50 + i,
      blackEval: 0,
      mate: null,
    }));
    expect(showMarkers(buildSeries(many))).toBe(false);
  });

  it("그래프의 한 점을 누르면 그 수로 간다 — 앞뒤 모두", () => {
    fresh();
    for (const m of [move(7, 7), move(8, 8), move(9, 9)]) g().tap(m);
    g().gotoPly(1);
    expect(stones()).toHaveLength(1);
    g().gotoPly(3);
    expect(stones()).toHaveLength(3);
    g().gotoPly(0);
    expect(stones()).toHaveLength(0);
  });
});

describe("형세 그래프의 셈(앱 R3)", () => {
  const P = (ply: number, pct: number) => ({ ply, pct });

  it("두 수 넘게 떨어진 점 사이는 빈 구간 — 한 수 걸러 선 대국 점은 이어 긋는다", () => {
    const { runs, gaps } = splitRuns([P(1, 50), P(3, 55), P(5, 60), P(12, 40), P(13, 45)]);
    expect(runs.map((r) => r.map((p) => p.ply))).toEqual([
      [1, 3, 5],
      [12, 13],
    ]);
    expect(gaps.map(([a, b]) => [a.ply, b.ply])).toEqual([[5, 12]]);
  });

  it("단조 곡선은 이웃한 두 값 밖으로 나가지 않는다", () => {
    const pts = [
      { x: 0, y: 10 },
      { x: 10, y: 90 },
      { x: 20, y: 90 },
      { x: 30, y: 10 },
    ];
    const d = monotonePath(pts);
    const ys = [...d.matchAll(/,(-?[\d.]+)/g)].map((m) => Number(m[1]));
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(10 - 1e-6);
      expect(y).toBeLessThanOrEqual(90 + 1e-6);
    }
  });

  it("15%p 넘게 움직인 수만 큰 변화", () => {
    expect(swings([P(1, 50), P(2, 60), P(3, 80), P(4, 70)]).map((p) => p.ply)).toEqual([3]);
  });

  it("눈금 간격은 수가 늘면 넓어진다", () => {
    expect([tickStep(20), tickStep(60), tickStep(150)]).toEqual([5, 10, 20]);
  });
});
