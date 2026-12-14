import { describe, expect, it } from "vitest";
import type { EnginePort, EngineSearchResult } from "./engine-port";
import { MID_GUARD, confirmPick } from "./policy";
import type { Rng } from "./rng";
import type { Candidate } from "./values";

const cands: Candidate[] = [
  { move: { x: 7, y: 7 }, ev: 100, mate: null },
  { move: { x: 8, y: 8 }, ev: 0, mate: null },
  { move: { x: 6, y: 6 }, ev: -50, mate: null },
];
const values = cands.map((c) => c.ev!);
const moves = Array.from({ length: 10 }, (_, k) => ({ x: k, y: 0 }));

/** 두고 다시 읽으면 상대 응수가 `reply[칸]`(값 또는 [값, 메이트])인 엔진. 물은 칸을 센다. */
function engineWith(reply: Record<string, number | [number, number]>) {
  const asked: string[] = [];
  const engine: EnginePort = {
    async search(stones): Promise<EngineSearchResult> {
      const m = stones.at(-1)!.move;
      const key = `${m.x},${m.y}`;
      asked.push(key);
      const r = reply[key] ?? 0;
      const [ev, mate] = Array.isArray(r) ? [null, r[1]] : [r, null];
      return { candidates: [{ move: { x: 0, y: 14 }, ev, mate }], best: null };
    },
    forbidden: async () => [],
  };
  return { engine, asked };
}
const fixed = (xs: number[]): Rng => {
  let k = 0;
  return { next: () => xs[k++ % xs.length]! };
};
const base = {
  moves,
  cands,
  values,
  weights: [1, 1, 1],
  nodes: MID_GUARD.nodes,
  own: false,
  vision: null,
};

describe("확인 읽기(confirmPick)", () => {
  it("최선을 골랐으면 엔진에 묻지 않는다", async () => {
    const { engine, asked } = engineWith({});
    const r = await confirmPick({
      ...base,
      first: 0,
      guard: { maxLoss: 1, keep: 0 },
      engine,
      rng: fixed([0.5]),
    });
    expect(r).toEqual({ i: 0, value: null });
    expect(asked).toEqual([]);
  });

  it("고른 수와 최선을 같은 노드로 두고 읽어 견준다", async () => {
    // 봇 값으로는 8,8 이 최선보다 0.5 로짓 나쁘지만, 두고 읽으면 최선 7,7 도 그만큼 나빠 손실이 없다.
    const { engine, asked } = engineWith({ "8,8": 300, "7,7": 300 });
    const r = await confirmPick({
      ...base,
      first: 1,
      guard: { maxLoss: 0.5, keep: 0 },
      engine,
      rng: fixed([0.99]),
    });
    expect(r).toEqual({ i: 1, value: -300 });
    expect(asked.sort()).toEqual(["7,7", "8,8"]);
  });

  it("한도를 넘으면 버리고 다시 고르고, 다 떨어지면 최선을 둔다(최선은 한 번만 읽는다)", async () => {
    const { engine, asked } = engineWith({ "8,8": 1000, "6,6": 1000, "7,7": -100 });
    const r = await confirmPick({
      ...base,
      weights: [1e-9, 1, 1],
      first: 1,
      guard: { maxLoss: 1.5, keep: 0 },
      engine,
      rng: fixed([0.99]),
    });
    expect(r).toEqual({ i: 0, value: 100 });
    expect(asked.filter((x) => x === "7,7")).toHaveLength(1);
    expect(asked.length).toBeLessThanOrEqual(1 + MID_GUARD.checks);
  });

  it("keep 확률이면 한도를 넘어도 둔다", async () => {
    const { engine } = engineWith({ "8,8": 1000 });
    const r = await confirmPick({
      ...base,
      first: 1,
      guard: { maxLoss: 1, keep: 0.3 },
      engine,
      rng: fixed([0.1]),
    });
    expect(r.i).toBe(1);
  });

  it("시야보다 긴 패배 수순은 봇이 모른다 — 봇 값으로 견준다", async () => {
    // 8,8 을 두면 상대가 11수(공격 6수)로 이긴다. 시야 4 인 봇은 모르고, 시야 8 인 봇은 안다.
    const reply = { "8,8": [0, 11] as [number, number], "7,7": -100 };
    const blind = await confirmPick({
      ...base,
      first: 1,
      guard: { maxLoss: 1, keep: 0 },
      vision: 4,
      engine: engineWith(reply).engine,
      rng: fixed([0.99]),
    });
    expect(blind.i).toBe(1);
    const sees = await confirmPick({
      ...base,
      first: 1,
      guard: { maxLoss: 1, keep: 0 },
      vision: 8,
      engine: engineWith(reply).engine,
      rng: fixed([0.99]),
    });
    expect(sees.i).not.toBe(1);
  });

  it("후보마다 충분히 읽은 봇은 다시 읽지 않고 봇 값으로 견준다", async () => {
    const { engine, asked } = engineWith({});
    const r = await confirmPick({
      ...base,
      values: [100, 0, -400],
      first: 2,
      guard: { maxLoss: 1, keep: 0 },
      own: true,
      engine,
      rng: fixed([0.99, 0.6]),
    });
    expect(asked).toEqual([]);
    expect(r.i).not.toBe(2);
    expect(r.value).toBeNull();
  });
});
