import tableJson from "../../../content/bots/five-table.json";
import type { Move } from "../model/move";
import { keyOf } from "../model/pos-key";
import { parseLine } from "./opening-data";

/**
 * 5수 유불리 표(`content/bots/five-table.json`, 원본 `opening_evals.txt`)를 봇이 읽는 법(docs/봇-대국-설계.md §3.3).
 * 등급은 흑 기준(+5 흑승 … 0 동등 … −5 백승)이고, 국면 키(8대칭)로 찾아 수순만 다른 같은 국면도 한 줄이 덮는다.
 *
 * 4수 국면의 등급은 «표에 실린 5수 가운데 흑에게 가장 좋은 것»이다. 표는 눈에 띄는 5수만 싣기도 하니 참고값이다.
 */
const ROWS = (tableJson as unknown as { rows: [string, number][] }).rows;
const SIZE = 15;

let five: Map<string, number> | null = null;
let four: Map<string, number> | null = null;

function index(): { five: Map<string, number>; four: Map<string, number> } {
  if (five && four) return { five, four };
  five = new Map();
  four = new Map();
  for (const [line, grade] of ROWS) {
    const m = parseLine(line, SIZE);
    const k = keyOf(m, SIZE);
    if (five.has(k)) continue;
    five.set(k, grade);
    // 흑 돌(0 · 2 · 4번째) 하나를 빼면 그 5수의 4수 국면이다 — 수순이 아니라 돌 집합이라 셋 다 부모가 된다.
    const blacks = [m[0]!, m[2]!, m[4]!];
    const whites = [m[1]!, m[3]!];
    for (let i = 0; i < 3; i++) {
      const rest = blacks.filter((_, j) => j !== i);
      const pk = keyOf([rest[0]!, whites[0]!, rest[1]!, whites[1]!], SIZE);
      four.set(pk, Math.max(four.get(pk) ?? -99, grade));
    }
  }
  return { five, four };
}

/** 다섯 수 국면의 등급. 표에 없으면 `null`. */
export function fiveGrade(moves: readonly Move[]): number | null {
  if (moves.length !== 5) return null;
  return index().five.get(keyOf(moves, SIZE)) ?? null;
}

/** 네 수 국면에서 흑이 표의 5수로 얻을 수 있는 가장 좋은 등급. 표에 실린 5수가 없으면 `null`. */
export function fourGrade(moves: readonly Move[]): number | null {
  if (moves.length !== 4) return null;
  return index().four.get(keyOf(moves, SIZE)) ?? null;
}

const empty = (moves: readonly Move[], m: Move) => !moves.some((p) => p.x === m.x && p.y === m.y);

/** 네 수 국면에서 표에 실린 5수(판 위 좌표)와 등급. */
export function fifthOptions(
  fourMoves: readonly Move[],
  ok: (m: Move) => boolean = () => true,
): { move: Move; grade: number }[] {
  const out: { move: Move; grade: number }[] = [];
  if (fourMoves.length !== 4 || fourGrade(fourMoves) === null) return out;
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const m = { x, y };
      if (!empty(fourMoves, m) || !ok(m)) continue;
      const g = fiveGrade([...fourMoves, m]);
      if (g !== null) out.push({ move: m, grade: g });
    }
  return out;
}

/**
 * 5수까지 «정확히 동등»으로 가는 수(§3.3 «5수 표로 동등 두기»). 봇이 둘 차례일 때만:
 *  - 5수(흑): 표에서 등급 0 인 5수.
 *  - 4수(백): 그 4수 뒤 흑이 표의 5수로 얻는 가장 좋은 등급이 0 인 4수.
 * 그런 수가 없으면 빈 목록이다(정책은 보통대로 이어 간다). `ok` 는 둘 수 있는 칸(영역 · 금수)을 거른다.
 */
export function balancedMoves(
  moves: readonly Move[],
  ok: (m: Move) => boolean = () => true,
): Move[] {
  if (moves.length === 4)
    return fifthOptions(moves, ok).flatMap((o) => (o.grade === 0 ? [o.move] : []));
  if (moves.length !== 3) return [];
  const out: Move[] = [];
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const m = { x, y };
      if (empty(moves, m) && ok(m) && fourGrade([...moves, m]) === 0) out.push(m);
    }
  return out;
}
