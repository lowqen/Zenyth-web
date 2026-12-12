import { center, inBoard, sameMove, type Move } from "../model/move";
import { keyOf } from "../model/pos-key";

/**
 * 타라구치-10 개시(docs/봇-대국-설계.md §7.1). «흑 · 백»은 그 순간 그 색을 쥔 사람이다.
 *
 *  1. 흑이 1수를 천원에 → 상대(백을 쥔 쪽)가 교환할 수 있다.
 *  2. 백이 2수를 가운데 3×3 안에 → 흑을 쥔 쪽이 교환할 수 있다.
 *  3. 흑이 3수를 5×5 안에 → 백을 쥔 쪽이 교환할 수 있다.
 *  4. 백이 4수를 7×7 안에 → 흑을 쥔 쪽이 셋 중 하나를 고른다:
 *     교환 · 5수를 9×9 안에 두기(선택 1) · 5수 후보 10개 내기(선택 2).
 *     교환하면 새로 흑을 쥔 쪽이 선택 1 로 5수를 둔다.
 *  5. 선택 1: 5수 뒤 백을 쥔 쪽이 교환할 수 있고, 백이 6수를 어디든 둔다.
 *     선택 2: 백을 쥔 쪽이 후보 하나를 골라 5수로 남기고 6수를 어디든 둔다(교환 없음).
 *
 * 교환을 «n 번째 수 뒤, 그 수를 두지 않은 쪽이 고른다»로 읽었다. RenjuNet 타라구치-10 대국의 교환 기록(`swap`,
 * 다섯 글자)과 후보 10개 판(그 판에는 4 · 5수 뒤의 교환이 없다)이 이 읽기와 맞는다(`scripts/b1h/game-stats.ts`).
 * RIF 대회 규정(renju.net/tournamentrules 3.4)의 기보 표기도 «1~4수 뒤 교환, 또는 5수 후보 5~10개(교환 없음)» 다.
 */

export const T10_OFFER = 10;

/** n 번째 수(1부터)를 둘 수 있는 가운데 정사각형의 반지름. `null` 이면 어디든. 1수는 천원 한 점. */
export function zoneRadius(n: number): number | null {
  if (n <= 5) return n - 1;
  return null;
}

/** n 번째 수로 이 칸에 둘 수 있는가(영역만 본다). */
export function inZone(m: Move, n: number, size = 15): boolean {
  if (!inBoard(m, size)) return false;
  const r = zoneRadius(n);
  if (r === null) return true;
  const c = center(size);
  return Math.abs(m.x - c.x) <= r && Math.abs(m.y - c.y) <= r;
}

/** 영역 안 빈칸 — 천원에서 가까운 순. */
export function zoneCells(moves: readonly Move[], n: number, size = 15): Move[] {
  const r = zoneRadius(n) ?? size;
  const c = center(size);
  const out: Move[] = [];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const m = { x, y };
      if (Math.abs(x - c.x) > r || Math.abs(y - c.y) > r) continue;
      if (moves.some((p) => sameMove(p, m))) continue;
      out.push(m);
    }
  const d = (m: Move) =>
    Math.max(Math.abs(m.x - c.x), Math.abs(m.y - c.y)) * 100 +
    Math.abs(m.x - c.x) +
    Math.abs(m.y - c.y);
  return out.sort((a, b) => d(a) - d(b));
}

/** 5수 후보를 놓아 생기는 국면의 대칭 무관 키 — 서로 대칭인 후보는 같은 키다. */
export const offerKey = (four: readonly Move[], m: Move, size = 15): string =>
  keyOf([...four, m], size);

/** 후보 목록에 이 칸을 더할 수 있는가: 빈칸이고, 이미 낸 후보와 대칭이 아니다. */
export function offerAllowed(
  four: readonly Move[],
  offers: readonly Move[],
  m: Move,
  size = 15,
): boolean {
  if (!inBoard(m, size) || four.some((p) => sameMove(p, m))) return false;
  if (offers.some((o) => sameMove(o, m))) return false;
  const k = offerKey(four, m, size);
  return !offers.some((o) => offerKey(four, o, size) === k);
}

/** 타라구치 협상에서 판 바깥의 결정이 들어가는 자리. */
export type T10Step =
  /** n 수 뒤의 교환 여부(1 · 2 · 3, 그리고 선택 1 의 5). 고르는 쪽은 둘 차례(다음 수를 둘 색)를 쥔 사람. */
  | { kind: "swap"; after: number }
  /** 4수 뒤 흑을 쥔 쪽의 셋 중 하나. */
  | { kind: "choice" }
  /** 흑을 쥔 쪽이 후보 10개를 낸다. */
  | { kind: "offer" }
  /** 백을 쥔 쪽이 후보 하나를 고른다. */
  | { kind: "pick" };

export interface T10State {
  /** 교환 결정을 마친 마지막 수 번호(0 = 아직). */
  decided: number;
  /** 4수 뒤에 고른 길. */
  option: 1 | 2 | null;
  /** 흑을 쥔 쪽이 낸 후보(선택 2). */
  offers: Move[];
}

export const newT10 = (): T10State => ({ decided: 0, option: null, offers: [] });

/**
 * 지금 판(돌 `n` 개)에서 기다리는 결정. 없으면 `null` — 그때는 둘 차례가 수를 둔다(영역은 `inZone`).
 */
export function pendingStep(n: number, s: T10State): T10Step | null {
  if (n >= 1 && n <= 3 && s.decided < n) return { kind: "swap", after: n };
  if (n === 4 && s.option === null) return { kind: "choice" };
  if (n === 4 && s.option === 2)
    return s.offers.length < T10_OFFER ? { kind: "offer" } : { kind: "pick" };
  if (n === 5 && s.option === 1 && s.decided < 5) return { kind: "swap", after: 5 };
  return null;
}

/** 협상이 끝나 보통 대국이 된 수 번호(이 수부터 영역 없음 · 무르기 바닥). */
export const T10_DONE_PLY = 5;
