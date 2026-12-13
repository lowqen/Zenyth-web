import { describe, expect, it } from "vitest";
import type { EnginePort, EngineSearchResult } from "./engine-port";
import { MID_GUARD, midGuardPick } from "./policy";
import type { Rng } from "./rng";
import type { Candidate } from "./values";

const cands: Candidate[] = [
  { move: { x: 7, y: 7 }, ev: 100, mate: null },
  { move: { x: 8, y: 8 }, ev: 0, mate: null },
  { move: { x: 6, y: 6 }, ev: -50, mate: null },
];
const values = cands.map((c) => c.ev!);
const moves = Array.from({ length: 10 }, (_, k) => ({ x: k, y: 0 }));

/** 두고 다시 읽으면 상대 응수 값이 `reply[칸]` 인 엔진. 물은 횟수를 센다. */
function engineWith(reply: Record<string, number>) {
  const asked: string[] = [];
  const engine: EnginePort = {
    async search(stones): Promise<EngineSearchResult> {
      const m = stones.at(-1)!.move;
      const key = `${m.x},${m.y}`;
      asked.push(key);
      return {
        candidates: [{ move: { x: 0, y: 14 }, ev: reply[key] ?? 0, mate: null }],
        best: null,
      };
    },
    forbidden: async () => [],
  };
  return { engine, asked };
}
const fixed = (xs: number[]): Rng => {
  let k = 0;
  return { next: () => xs[k++ % xs.length]! };
};
const shallow = { nodes: 1585, nbest: 8 };

describe("중반 확인 읽기(midGuardPick)", () => {
  it("1순위를 골랐으면 엔진에 묻지 않는다", async () => {
    const { engine, asked } = engineWith({});
    const i = await midGuardPick({
      moves,
      cands,
      values,
      weights: [1, 1, 1],
      first: 0,
      guard: { maxLoss: 1, keep: 0 },
      skill: shallow,
      engine,
      rng: fixed([0.5]),
    });
    expect(i).toBe(0);
    expect(asked).toEqual([]);
  });

  it("다시 읽어 한도를 넘으면 버리고 다시 고른다(둘 다 떨어지면 1순위)", async () => {
    // 8,8 과 6,6 을 두면 상대가 +1000(봇 쪽 −1000): 최선 100 보다 5.5 로짓 나쁘다.
    const { engine, asked } = engineWith({ "8,8": 1000, "6,6": 1000 });
    const i = await midGuardPick({
      moves,
      cands,
      values,
      weights: [0, 1, 1].map((w, k) => (k === 0 ? 1e-9 : w)),
      first: 1,
      guard: { maxLoss: 1.5, keep: 0 },
      skill: shallow,
      engine,
      rng: fixed([0.99]),
    });
    expect(i).toBe(0);
    expect(asked.length).toBeLessThanOrEqual(MID_GUARD.checks);
  });

  it("한도 안이면 그대로 두고, keep 확률이면 넘어도 둔다", async () => {
    const ok = engineWith({ "8,8": -50 });
    expect(
      await midGuardPick({
        moves,
        cands,
        values,
        weights: [1, 1, 1],
        first: 1,
        guard: { maxLoss: 1, keep: 0 },
        skill: shallow,
        engine: ok.engine,
        rng: fixed([0.5]),
      }),
    ).toBe(1);
    const bad = engineWith({ "8,8": 1000 });
    expect(
      await midGuardPick({
        moves,
        cands,
        values,
        weights: [1, 1, 1],
        first: 1,
        guard: { maxLoss: 1, keep: 0.3 },
        skill: shallow,
        engine: bad.engine,
        rng: fixed([0.1]),
      }),
    ).toBe(1);
  });

  it("후보마다 충분히 읽은 봇은 다시 읽지 않고 봇 값으로 견준다", async () => {
    const { engine, asked } = engineWith({});
    const i = await midGuardPick({
      moves,
      cands,
      values: [100, 0, -400],
      weights: [1, 1, 1],
      first: 2,
      guard: { maxLoss: 1, keep: 0 },
      skill: { nodes: 50_000, nbest: 6 },
      engine,
      rng: fixed([0.99, 0.6]),
    });
    expect(asked).toEqual([]);
    expect(i).not.toBe(2);
  });
});
