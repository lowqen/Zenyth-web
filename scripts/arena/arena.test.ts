import { describe, expect, it } from "vitest";
import type { EnginePort } from "../../src/core/bots/engine-port";
import { seededRng } from "../../src/core/bots/rng";
import { heuristicCandidates } from "../../src/core/bots/heuristic";
import { Grid, colorToMove } from "../../src/core/bots/grid";
import { PASS, fromKey, isPass } from "../../src/core/model/move";
import { anchor, ratingCurve, shapeAnchor } from "./anchors";
import { fitElo, type Pairing } from "./elo";
import { playGame } from "./game";
import { moveLoss } from "./loss";
import { pairOf, plan } from "./plans";
import { choiceProbs } from "./policy-loss";

describe("Bradley-Terry", () => {
  it("정한 레이팅 차이와 흑 이점을 되찾는다", () => {
    const R: Record<string, number> = { a: 0, b: 120, c: 300 };
    const rng = seededRng(5);
    const games: Pairing[] = [];
    let pair = 0;
    for (const [x, y] of [
      ["a", "b"],
      ["b", "c"],
      ["a", "c"],
    ] as const)
      for (let k = 0; k < 2000; k++, pair++)
        for (const [black, white] of [
          [x, y],
          [y, x],
        ] as const) {
          const p = 1 / (1 + 10 ** (-(R[black]! - R[white]! + 60) / 400));
          games.push({ black, white, score: rng.next() < p ? 1 : 0, pair });
        }
    const f = fitElo(games, "a");
    for (const [x, y] of [
      ["b", "a"],
      ["c", "b"],
      ["c", "a"],
    ] as const) {
      const d = f.diff(x, y);
      expect(d.se).toBeLessThan(10);
      expect(Math.abs(d.elo - (R[x]! - R[y]!))).toBeLessThan(3.5 * d.se);
    }
    expect(Math.abs(f.blackAdvantage - 60)).toBeLessThan(3.5 * f.blackAdvantageSe);
  });

  it("전승이어도 끝나고, 쌍이 늘 1승 1패면 차이가 0 이다", () => {
    const win = Array.from({ length: 20 }, (_, k) => ({
      black: k % 2 ? "x" : "y",
      white: k % 2 ? "y" : "x",
      score: k % 2,
      pair: k >> 1,
    }));
    expect(fitElo(win, "y").rating.get("x")!).toBeGreaterThan(400);
    const even = win.map((g) => ({ ...g, score: 1 }));
    expect(fitElo(even, "y").rating.get("x")!).toBeCloseTo(0, 3);
  });
});

describe("앵커 · 대진표", () => {
  it("공칭 레이팅이 오르면 노드는 늘고 s 는 줄어든다(기보 구간 밖에서도)", () => {
    const bots = [1000, 1200, 1600, 1700, 1990, 2300, 2800].map((r) => anchor(r).bot.skill);
    for (let i = 1; i < bots.length; i++) {
      expect(bots[i]!.nodes).toBeGreaterThan(bots[i - 1]!.nodes);
      expect(bots[i]!.s).toBeLessThan(bots[i - 1]!.s);
    }
    expect(ratingCurve([0.1, -0.5, 0], 1000)).toBeCloseTo(Math.exp(0.1 + 1.5));
  });

  it("곡선 확인은 900판이고, 쌍은 개시가 같고 색만 바뀐다", () => {
    const g = plan("curve-check");
    expect(g.length).toBe(900);
    expect(new Set(g.map((x) => x.id)).size).toBe(900);
    for (let k = 0; k < g.length; k += 2) {
      expect(pairOf(g[k]!.id)).toBe(pairOf(g[k + 1]!.id));
      expect(g[k]!.opening).toEqual(g[k + 1]!.opening);
      expect(g[k]!.black).toBe(g[k + 1]!.white);
    }
  });
});

describe("한 판", () => {
  /** 모양 점수로 답하는 가짜 엔진. */
  const fake: EnginePort = {
    search(stones, { nbest }) {
      const moves = stones.map((s) => s.move);
      const grid = new Grid();
      moves.forEach((m, i) => {
        if (!isPass(m)) grid.set(m.x, m.y, colorToMove(i));
      });
      const c = heuristicCandidates(grid, colorToMove(moves.length), { limit: nbest });
      return Promise.resolve({ candidates: c, best: c[0]?.move ?? PASS });
    },
    forbidden: () => Promise.resolve([]),
  };
  it("끝까지 두고, 다시 두면 같은 수순이다", async () => {
    const spec = plan("smoke")[0]!;
    const a = await playGame(spec, fake);
    const b = await playGame(spec, fake);
    expect(a.moves).toEqual(b.moves);
    expect(a.moves.slice(0, spec.opening.length)).toEqual(spec.opening);
    expect(new Set(a.moves).size).toBe(a.moves.length);
  });

  it("남은 칸이 모두 흑의 금수면 비김으로 끝난다", async () => {
    const all = Array.from({ length: 225 }, (_, k) => fromKey(k, 15));
    const stuck: EnginePort = {
      search: () => Promise.resolve({ candidates: [], best: null }),
      forbidden: () => Promise.resolve(all),
    };
    const spec = { ...plan("curve-check")[0]!, opening: [112, 97, 110, 81] };
    const r = await playGame(spec, stuck);
    expect([r.score, r.moves.length]).toEqual([0.5, 4]);
  });
});

describe("채점 → 손실", () => {
  const f = (c: [number, number | null, number | null][]) => ({ c, d: 10, n: 1, b: c[0]![0] });
  const q = f([[1, 0, null]]);
  it("후보 안 · 후보 밖 · 결판 · 외길", () => {
    const c: [number, number | null, number | null][] = [
      [1, 100, null],
      [2, 0, null],
      [3, null, 0],
    ];
    expect(moveLoss({ i: 9, q, f: f(c) }, 2, 0)).toBeCloseTo(0.5);
    expect(moveLoss({ i: 9, q, f: f(c) }, 3, 0)).toBeCloseTo((100 + 1000) / 200);
    expect(moveLoss({ i: 9, q, f: f(c), ch: f([[5, 40, null]]) }, 4, 10)).toBeCloseTo(130 / 200);
    expect(
      moveLoss(
        {
          i: 9,
          q,
          f: f([
            [1, 700, null],
            [2, 690, null],
          ]),
        },
        2,
        0,
      ),
    ).toBeNull();
    expect(
      moveLoss(
        {
          i: 9,
          q,
          f: f([
            [1, 300, null],
            [2, -200, null],
          ]),
        },
        2,
        0,
      ),
    ).toBeNull();
    expect(moveLoss({ i: 9, q }, 2, 0)).toBeNull();
  });
});

describe("선택 확률 채점", () => {
  const cands = [
    { move: { x: 7, y: 7 }, ev: 100, mate: null },
    { move: { x: 8, y: 7 }, ev: 20, mate: null },
    { move: { x: 9, y: 7 }, ev: null, mate: 9 },
  ];
  it("확률의 합은 1 이고, 소수 시야는 두 정수 시야를 섞은 값이다", () => {
    const a = anchor(1700);
    const at = (vcfVision: number) =>
      choiceProbs({ ...a, bot: { ...a.bot, skill: { ...a.bot.skill, vcfVision } } }, cands, 10);
    const [lo, hi, mid] = [at(4), at(5), at(4.25)];
    expect(mid.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 10);
    expect(hi[2]!).toBeGreaterThan(lo[2]!);
    mid.forEach((x, i) => expect(x).toBeCloseTo(0.75 * lo[i]! + 0.25 * hi[i]!, 10));
  });
  it("곡선은 초반에 최선을 덜, 끝에 더 고르게 한다(대조군은 수 번호와 무관)", () => {
    const two = cands.slice(0, 2);
    const on = [10, 40].map((n) => choiceProbs(anchor(2300), two, n)[0]!);
    const off = [10, 40].map((n) => choiceProbs(anchor(2300, true), two, n)[0]!);
    expect(on[1]!).toBeGreaterThan(on[0]!);
    expect(off[1]!).toBe(off[0]!);
  });
});

describe("L 앵커 · 사다리", () => {
  it("공칭 레이팅이 낮을수록 s 와 지각 실수가 크다", () => {
    const k = [250, 400, 700, 1000].map((r) => shapeAnchor(r).bot.skill);
    for (let i = 1; i < k.length; i++) {
      expect(k[i]!.s).toBeLessThan(k[i - 1]!.s);
      expect(k[i]!.lapse.rates.openThree).toBeLessThan(k[i - 1]!.lapse.rates.openThree);
    }
    expect(k[3]!.lapse.rates.four).toBe(0);
  });
  it("사다리의 판 번호는 겹치지 않고, 쌍은 같은 개시를 흑백 바꿔 둔다", () => {
    const g = plan("ladder");
    expect(new Set(g.map((x) => x.id)).size).toBe(g.length);
    for (let i = 0; i < g.length; i += 2) {
      expect(pairOf(g[i]!.id)).toBe(pairOf(g[i + 1]!.id));
      expect([g[i]!.black, g[i]!.opening]).toEqual([g[i + 1]!.white, g[i + 1]!.opening]);
    }
  });
});
