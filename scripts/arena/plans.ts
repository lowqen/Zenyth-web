/** 아레나 대진표. 이름 하나가 판 목록 하나이고, 판 번호로 작업을 나눈다(같은 쌍은 늘 같은 작업). */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { GameSpec } from "./game";

const openings = (
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../bench/sprt/openings-balanced.json", import.meta.url)),
      "utf8",
    ),
  ) as { openings: { name: string; moves: [number, number][] }[] }
).openings;

/** 두 봇을 균형 개시에서 흑백 바꿔 `pairs` 쌍. 판 번호 2k · 2k+1 이 한 쌍이다. */
function match(a: string, b: string, pairs: number, from: number): GameSpec[] {
  return Array.from({ length: pairs }, (_, p) => {
    const o = openings[p % openings.length]!;
    const spec = (id: number, black: string, white: string): GameSpec => ({
      id,
      black,
      white,
      opening: o.moves.map(([x, y]) => y * 15 + x),
      openingName: o.name,
    });
    return [spec(from + 2 * p, a, b), spec(from + 2 * p + 1, b, a)];
  }).flat();
}

/** §4.4 «수 번호 곡선 확인»의 앵커. */
export const CURVE_CHECK = [1200, 1700, 2300] as const;

export function plan(name: string): GameSpec[] {
  switch (name) {
    case "curve-check":
      return CURVE_CHECK.flatMap((r, k) => match(`${r}`, `${r}-flat`, 150, k * 1000));
    case "smoke":
      return CURVE_CHECK.flatMap((r, k) => match(`${r}`, `${r}-flat`, 1, 900_000 + k * 10));
    default:
      throw new Error(`모르는 대진표: ${name}`);
  }
}

export const pairOf = (id: number): number => id >> 1;
