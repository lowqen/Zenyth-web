import type { Move } from "../model/move";
import { BLACK, EMPTY, type Color, type Grid } from "./grid";

/**
 * 눈에 보이는 모양(5 · 4 · 열린 3 · 띈 3)만 센다. 봇이 «바로 5 를 둔다 · 4 를 막는다»를 정하고, 지각 실수의
 * 계기(어떤 위협을 얼마나 눈에 띄게 만들었나)와 말풍선에 쓴다(docs/봇-대국-설계.md §3.1 · §3.4).
 *
 * **금수는 보지 않는다.** 흑의 3·3 · 4·4 · 장목이 수순마다 바뀌는 판단은 엔진에 맡긴다. 여기서 흑에게 다른 점은
 * «5 는 정확히 다섯»(장목은 5 가 아님) 하나뿐이다. 그래서 흑의 3 이 실제로는 금수로만 4 가 되는 모양이어도
 * 3 으로 셀 수 있다 — 계기와 말풍선에는 그 정도 오차가 괜찮고, 둘 수 있는지는 언제나 엔진이 정한다.
 */

/** 가로 · 세로 · 대각선(↘) · 대각선(↗). 2 · 3 이 대각선이다. */
export const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

export interface FiveRule {
  /** 정확히 다섯이어야 5 인 색(렌주의 흑). `null` 이면 장목도 5. */
  exact: Color | null;
}
export const RENJU: FiveRule = { exact: BLACK };

export type ThreatKind = "five" | "openFour" | "four" | "three";

export interface Threat {
  kind: ThreatKind;
  dir: number;
  diagonal: boolean;
  /** 3 이 띈 모양(이어진 돌이 셋이 안 됨)인지. 3 이 아니면 false. */
  split: boolean;
  /** 4 면 5 가 되는 칸, 3 이면 열린 4 가 되는 칸. */
  points: Move[];
}

/** (x, y) 를 지나는 color 의 이어진 돌 수. (x, y) 자신도 그 색이어야 한다. */
export function runLength(g: Grid, x: number, y: number, dir: number, color: Color): number {
  const [dx, dy] = DIRS[dir]!;
  let n = 1;
  for (let k = 1; g.at(x + k * dx, y + k * dy) === color; k++) n++;
  for (let k = 1; g.at(x - k * dx, y - k * dy) === color; k++) n++;
  return n;
}

function isFiveRun(len: number, color: Color, rule: FiveRule): boolean {
  return rule.exact === color ? len === 5 : len >= 5;
}

/** (x, y) 의 돌이 dir 방향으로 5 를 이루는가. */
export function isFiveAt(g: Grid, x: number, y: number, dir: number, rule: FiveRule): boolean {
  const c = g.at(x, y);
  if (c !== 1 && c !== 2) return false;
  return isFiveRun(runLength(g, x, y, dir, c), c, rule);
}

/** 빈칸 (x, y) 에 color 를 두면 5 가 되는가. */
export function makesFive(g: Grid, x: number, y: number, color: Color, rule: FiveRule): boolean {
  if (!g.isEmpty(x, y)) return false;
  g.set(x, y, color);
  let five = false;
  for (let d = 0; d < 4 && !five; d++) five = isFiveAt(g, x, y, d, rule);
  g.set(x, y, EMPTY);
  return five;
}

/** color 가 두면 곧바로 5 가 되는 칸 전부. 상대 것이면 «막아야 하는 칸»이다. */
export function fivePoints(g: Grid, color: Color, rule: FiveRule = RENJU): Move[] {
  const out: Move[] = [];
  for (let y = 0; y < g.size; y++)
    for (let x = 0; x < g.size; x++) if (makesFive(g, x, y, color, rule)) out.push({ x, y });
  return out;
}

/** (x, y) 의 돌을 지나는 dir 줄 위에서, 두면 그 돌과 함께 5 가 되는 칸. */
function fivePointsOnLine(g: Grid, x: number, y: number, dir: number, rule: FiveRule): Move[] {
  const color = g.at(x, y) as Color;
  const [dx, dy] = DIRS[dir]!;
  const out: Move[] = [];
  for (let k = -4; k <= 4; k++) {
    if (k === 0) continue;
    const ex = x + k * dx;
    const ey = y + k * dy;
    if (!g.isEmpty(ex, ey)) continue;
    g.set(ex, ey, color);
    if (isFiveAt(g, x, y, dir, rule)) out.push({ x: ex, y: ey });
    g.set(ex, ey, EMPTY);
  }
  return out;
}

/** (x, y) 에 놓인 돌이 만든 위협(방향마다 가장 센 것 하나). */
export function threatsAt(g: Grid, m: Move, rule: FiveRule = RENJU): Threat[] {
  const color = g.at(m.x, m.y);
  if (color !== 1 && color !== 2) return [];
  const out: Threat[] = [];
  for (let d = 0; d < 4; d++) {
    const base = { dir: d, diagonal: d >= 2 };
    if (isFiveAt(g, m.x, m.y, d, rule)) {
      out.push({ ...base, kind: "five", split: false, points: [] });
      continue;
    }
    const fp = fivePointsOnLine(g, m.x, m.y, d, rule);
    if (fp.length > 0) {
      out.push({ ...base, kind: fp.length >= 2 ? "openFour" : "four", split: false, points: fp });
      continue;
    }
    // 3: 이 줄에 한 수 더 두면 5 가 되는 칸이 둘 이상인 4(열린 4)가 생기는가.
    const [dx, dy] = DIRS[d]!;
    const threePoints: Move[] = [];
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const ex = m.x + k * dx;
      const ey = m.y + k * dy;
      if (!g.isEmpty(ex, ey)) continue;
      g.set(ex, ey, color);
      if (fivePointsOnLine(g, m.x, m.y, d, rule).length >= 2) threePoints.push({ x: ex, y: ey });
      g.set(ex, ey, EMPTY);
    }
    if (threePoints.length > 0) {
      const split = runLength(g, m.x, m.y, d, color) < 3;
      out.push({ ...base, kind: "three", split, points: threePoints });
    }
  }
  return out;
}

/** 빈칸 m 에 color 를 둔다면 생길 위협. 판은 그대로 돌려놓는다. */
export function threatsIfPlaced(g: Grid, m: Move, color: Color, rule: FiveRule = RENJU): Threat[] {
  if (!g.isEmpty(m.x, m.y)) return [];
  g.set(m.x, m.y, color);
  const t = threatsAt(g, m, rule);
  g.set(m.x, m.y, EMPTY);
  return t;
}

const KIND_RANK: Record<ThreatKind, number> = { five: 4, openFour: 3, four: 2, three: 1 };
/** 위협 목록에서 가장 센 것. */
export function strongest(threats: readonly Threat[]): Threat | null {
  let best: Threat | null = null;
  for (const t of threats) if (!best || KIND_RANK[t.kind] > KIND_RANK[best.kind]) best = t;
  return best;
}
