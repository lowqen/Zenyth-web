import { center, sameMove, type Move } from "../model/move";
import { opponentOf, type Color, type Grid } from "./grid";
import { DIRS } from "./shapes";
import type { Candidate } from "./values";

/**
 * L 구간(250~1000)의 후보(docs/봇-대국-설계.md §3.2). 고전적인 오목 휴리스틱 — 빈칸마다 그 칸을 지나는
 * 다섯 칸 창을 훑어, 상대 돌이 없는 창은 내 돌 수만큼, 내 돌이 없는 창은 상대 돌 수만큼 점수를 더한다.
 * 한 수 앞만 보니 «눈앞만 보는 초보»처럼 두고, 엔진을 부르지 않아 폰에서도 즉시 둔다.
 *
 * 점수는 Regan 선택(§3.5)에 그대로 넣을 수 있게 엔진 ev 와 비슷한 눈금으로 옮긴다.
 */
const WINDOW_SCORE = [0, 2, 12, 70, 500, 100_000];
/** 점수 → ev 비슷한 값. ln 눈금이라 «4 를 만드는 수»와 «2 를 만드는 수»의 차이가 크게 난다. */
const EV_PER_LN = 120;

function windowScore(g: Grid, x: number, y: number, color: Color): number {
  const opp = opponentOf(color);
  let total = 0;
  for (const [dx, dy] of DIRS) {
    for (let s = -4; s <= 0; s++) {
      let own = 0;
      let blocked = false;
      for (let i = 0; i < 5; i++) {
        const cx = x + (s + i) * dx;
        const cy = y + (s + i) * dy;
        const c = g.at(cx, cy);
        if (c === -1 || c === opp) {
          blocked = true;
          break;
        }
        if (c === color) own++;
      }
      if (!blocked) total += WINDOW_SCORE[Math.min(5, own + 1)]!;
    }
  }
  return total;
}

export interface HeuristicOptions {
  /** 둘 수 없는 칸(흑의 금수 등). */
  forbidden?: readonly Move[];
  /** 막는 쪽 점수의 무게. 1 이면 공격과 같다. */
  defense?: number;
  /** 돌려줄 후보 수. */
  limit?: number;
}

export function heuristicCandidates(
  g: Grid,
  color: Color,
  opts: HeuristicOptions = {},
): Candidate[] {
  const forbidden = opts.forbidden ?? [];
  const defense = opts.defense ?? 0.9;
  const near = new Set<number>();
  for (let y = 0; y < g.size; y++)
    for (let x = 0; x < g.size; x++) {
      if (g.isEmpty(x, y)) continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (g.isEmpty(nx, ny)) near.add(ny * g.size + nx);
        }
    }
  if (near.size === 0) {
    const c = center(g.size);
    if (g.isEmpty(c.x, c.y)) near.add(c.y * g.size + c.x);
  }
  const out: Candidate[] = [];
  for (const k of near) {
    const m = { x: k % g.size, y: Math.floor(k / g.size) };
    if (forbidden.some((f) => sameMove(f, m))) continue;
    const score =
      windowScore(g, m.x, m.y, color) + defense * windowScore(g, m.x, m.y, opponentOf(color));
    out.push({ move: m, ev: Math.round(EV_PER_LN * Math.log(1 + score)), mate: null });
  }
  out.sort((a, b) => b.ev! - a.ev! || a.move.y - b.move.y || a.move.x - b.move.x);
  return out.slice(0, opts.limit ?? 12);
}
