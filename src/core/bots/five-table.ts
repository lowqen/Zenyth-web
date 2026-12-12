import tableJson from "../../../content/bots/five-table.json";
import type { Move } from "../model/move";
import { keyOf } from "../model/pos-key";
import { parseLine } from "./opening-data";

/**
 * 5수 유불리 표(`content/bots/five-table.json`, 원본 `opening_evals.txt`)를 봇이 읽는 법(docs/봇-대국-설계.md §3.3).
 * 등급은 흑 기준(+5 흑승 … 0 동등 … −5 백승)이고, 국면 키(8대칭)로 찾아 수순만 다른 같은 국면도 한 줄이 덮는다.
 *
 * 4수 국면의 등급은 «표에 실린 5수 가운데 흑에게 가장 좋은 것»이다. 표는 눈에 띄는 5수만 싣기도 하니 참고값이다.
 * 4수 국면은 줄의 **앞 네 수**뿐이다. 표는 그 4수 뒤의 5수를 모아 싣는다 — 흑 돌 다른 하나를 뺀 국면은 표가 다루지
 * 않는 4수(흑의 좋은 5수가 빠진 국면)라, 부모로 넣으면 엉뚱한 4수가 «동등»으로 잡힌다(2026-12 초반 착수 버그).
 */
const ROWS = (tableJson as unknown as { rows: [string, number][] }).rows;
const SIZE = 15;

let five: Map<string, number> | null = null;
let four: Map<string, number> | null = null;
let balance: Map<string, number> | null = null;

function index(): { five: Map<string, number>; four: Map<string, number> } {
  if (five && four) return { five, four };
  five = new Map();
  four = new Map();
  for (const [line, grade] of ROWS) {
    const m = parseLine(line, SIZE);
    const k = keyOf(m, SIZE);
    if (five.has(k)) continue;
    five.set(k, grade);
    const pk = keyOf(m.slice(0, 4), SIZE);
    four.set(pk, Math.max(four.get(pk) ?? -99, grade));
  }
  return { five, four };
}

/** 표의 줄을 지나는 1 ~ 5수 국면 → 그 국면에서 닿는 가장 작은 |등급|(두 쪽 모두 동등을 찾을 때). */
function balanceIndex(): Map<string, number> {
  if (balance) return balance;
  balance = new Map();
  for (const [line, grade] of ROWS) {
    const m = parseLine(line, SIZE);
    for (let n = 1; n <= 5; n++) {
      const k = keyOf(m.slice(0, n), SIZE);
      balance.set(k, Math.min(balance.get(k) ?? 99, Math.abs(grade)));
    }
  }
  return balance;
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

/**
 * 표의 «동등 줄기»(§7.1 타라구치-10). 이 국면(1 ~ 5수)이 표의 어떤 줄 위에 있으면, 두 쪽 모두 동등을 찾을 때 닿는
 * 가장 작은 |등급|(0 이면 동등 줄기 위). 표 밖이면 `null`.
 */
export function tableBalance(moves: readonly Move[]): number | null {
  if (moves.length < 1 || moves.length > 5) return null;
  return balanceIndex().get(keyOf(moves, SIZE)) ?? null;
}

/**
 * 다음 수 중 표의 줄 위에 남는 것, 그중 `tableBalance` 가 가장 작은 것들(2 ~ 5수). 표 밖으로만 갈 수 있으면 빈 목록.
 * `ok` 는 둘 수 있는 칸(영역 · 금수)을 거른다.
 */
export function tableMoves(
  moves: readonly Move[],
  ok: (m: Move) => boolean = () => true,
): { moves: Move[]; balance: number } {
  let best = 99;
  let out: Move[] = [];
  if (moves.length < 1 || moves.length > 4) return { moves: out, balance: best };
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const m = { x, y };
      if (!empty(moves, m) || !ok(m)) continue;
      const b = tableBalance([...moves, m]);
      if (b === null || b > best) continue;
      if (b < best) {
        best = b;
        out = [];
      }
      out.push(m);
    }
  return { moves: out, balance: best };
}
