import { describe, expect, it } from "vitest";
import { positionsValid } from "./nodeCapPositions";
import { nodeCap, percentile } from "./nodeCap";

describe("N_cap", () => {
  it("95번째 백분위로 느린 국면에 맞춘다", () => {
    const v = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(v, 0.95)).toBe(19);
    // 20개 중 19번째로 느린 국면이 노드당 0.04ms → 2초에 50,000
    const s = v.map((i) => ({ nodes: 30_000, ms: i <= 18 ? 600 : i === 19 ? 1200 : 3000 }));
    expect(nodeCap(s, 15_000)).toBe(50_000);
  });
  it("일찍 끝난 국면은 빼고, 남는 것이 없으면 null", () => {
    expect(nodeCap([{ nodes: 10, ms: 50 }], 15_000)).toBeNull();
    expect(
      nodeCap(
        [
          { nodes: 10, ms: 50 },
          { nodes: 20_000, ms: 1000 },
        ],
        15_000,
      ),
    ).toBe(40_000);
  });
  it("측정 국면은 겹치는 돌이 없는 실제 수순이다", () => {
    expect(positionsValid()).toBe(true);
  });
});
