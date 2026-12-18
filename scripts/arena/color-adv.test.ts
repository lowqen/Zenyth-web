import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { seededRng } from "../../src/core/bots/rng";
import { BANDS, advantageBands, dedupe, fitAdvantage, useOf, type AdvRow } from "./color-adv";

/** 참값 A 로 흑백을 바꾼 쌍을 만든다(비김 없음). */
function synth(A: number, pairs: number, gap: number, seed = 1): AdvRow[] {
  const rnd = seededRng(seed);
  const p = (d: number) => 1 / (1 + 10 ** (-(d + A) / 400));
  const rows: AdvRow[] = [];
  for (let k = 0; k < pairs; k++) {
    rows.push({ d: gap, score: rnd.next() < p(gap) ? 1 : 0, pair: k });
    rows.push({ d: -gap, score: rnd.next() < p(-gap) ? 1 : 0, pair: k });
  }
  return rows;
}

describe("P4 흑백 이점 맞추기", () => {
  it("참값을 95% 범위 안에서 되찾는다", () => {
    for (const A of [0, 150, 350]) {
      const f = fitAdvantage(synth(A, 2000, 60, A + 7));
      expect(Math.abs(f.measured! - A)).toBeLessThanOrEqual(f.ci95!);
      expect(f.ci95!).toBeLessThan(60);
    }
  });
  it("95% 범위가 0 을 걸치면 0, 아니면 잰 값", () => {
    expect(useOf({ measured: 20, ci95: 30 })).toBe(0);
    expect(useOf({ measured: -30, ci95: 30 })).toBe(0);
    expect(useOf({ measured: 45, ci95: 30 })).toBe(45);
    expect(useOf({ measured: null, ci95: null })).toBe(0);
  });
  it("흑이 다 이기면 경계(≥), 다 지면 음의 경계(≤)", () => {
    const win = fitAdvantage(
      Array.from({ length: 40 }, (_, i) => ({ d: 0, score: 1, pair: i >> 1 })),
    );
    expect(win.measured).toBeNull();
    expect(win.bound).toBeGreaterThan(0);
    expect(useOf(win)).toBe(win.bound);
    const lose = fitAdvantage(
      Array.from({ length: 40 }, (_, i) => ({ d: 0, score: 0, pair: i >> 1 })),
    );
    expect(lose.bound).toBe(-win.bound!);
  });
  it("똑같은 수순은 한 번만 센다", () => {
    const g = (black: string, moves: number[]) => ({
      black,
      white: "w",
      openingName: "free",
      moves,
    });
    expect(dedupe([g("a", [1, 2]), g("a", [1, 2]), g("a", [1, 3]), g("b", [1, 2])])).toHaveLength(
      3,
    );
  });
  it("레이팅대는 두 봇 표시 레이팅의 평균으로 나눈다", () => {
    const R: Record<string, number> = { lo: 900, mid: 1100, hi: 2500 };
    const games = [
      { id: 0, black: "lo", white: "mid", score: 1 }, // 평균 1000 → 1000~1500
      { id: 1, black: "mid", white: "lo", score: 0 },
      { id: 2, black: "lo", white: "lo", score: 1 }, // 900 → 0~1000
      { id: 4, black: "hi", white: "hi", score: 1 }, // 2500 → 2400~
    ];
    const bands = advantageBands(games, (n) => R[n]!);
    expect(bands.map((b) => b.games)).toEqual([1, 2, 0, 0, 1]);
    expect(bands[2]!.use).toBe(0);
    expect(bands[2]!.blackScore).toBeNull();
  });
});

describe("앱이 읽는 color-advantage.json", () => {
  const file = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../content/bots/color-advantage.json", import.meta.url)),
      "utf8",
    ),
  ) as Record<string, { bands: { from: number; to: number; use: number }[] }> & { status: string };
  it("세 가지 모두 같은 레이팅대이고 use 가 숫자다", () => {
    expect(["pending", "p4"]).toContain(file.status);
    for (const k of ["free", "swapFirst", "t10"]) {
      expect(file[k]!.bands.map((b) => [b.from, b.to])).toEqual(BANDS);
      for (const b of file[k]!.bands) expect(Number.isFinite(b.use)).toBe(true);
    }
  });
});
