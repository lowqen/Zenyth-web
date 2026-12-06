import { isPass, sameMove, type Move } from "../model/move";
import { EMPTY, type Color, type Grid } from "./grid";
import { threatsAt, threatsIfPlaced, type FiveRule, type Threat } from "./shapes";
import { EV_SCALE, rawValue, type Candidate } from "./values";

/**
 * 못 본 판(docs/봇-대국-설계.md §3.4)의 가드레일. 못 본 판의 후보를 진짜 판에 놓기 전에 거른다.
 *
 * 1. **봇의 줄을 막은 돌은 놓치지 않는다.** 지운 돌 자리에 봇이 두면 4 · 5 가 되는 경우(그 돌이 봇의 3 · 4 를 막았음).
 *    사람은 자기 줄이 막힌 건 알아챈다. 지우면 봇이 이미 막힌 공격을 이어 가는 엉뚱한 수가 나온다.
 * 2. **우연히 막는 수는 실수가 아니다.** 진짜 판에서 그 위협을 풀어 버리는 수나 엔진이 «충분한 응수»로 본 수는 뺀다.
 *    그래야 «실수했다»고 센 비율이 실제로 못 막은 비율과 같다(RenjuNet 의 놓침 비율과 같은 정의, §5).
 * 3. **지운 돌 바로 옆은 두지 않는다.** 그 돌에 붙여 두면서 그 돌을 못 본 척하는 건 사람 눈에 어색하다.
 * 4. **가짜 승리는 믿지 않는다.** 못 본 판에서만 이기는 수순(+M)은 «아주 좋아 보이는 수»로 낮춘다.
 */

/** 엔진이 «충분한 응수»로 보는 손실 한도(ev). 0.5 로짓 ≈ 승률 12%p. */
export const ADEQUATE_DELTA = 0.5 * EV_SCALE;

/** 1. 지운 돌이 봇의 3 · 4 를 막고 있었나. */
export function hiddenBlockedBot(grid: Grid, hidden: Move, me: Color, rule: FiveRule): boolean {
  const was = grid.at(hidden.x, hidden.y);
  if (was !== 1 && was !== 2) return false;
  grid.set(hidden.x, hidden.y, EMPTY);
  const t = threatsIfPlaced(grid, hidden, me, rule);
  grid.set(hidden.x, hidden.y, was);
  return t.some((x) => x.kind === "five" || x.kind === "openFour" || x.kind === "four");
}

const RANK: Record<Threat["kind"], number> = { five: 4, openFour: 3, four: 2, three: 1 };
function weight(ts: readonly Threat[]): number {
  let s = 0;
  for (const t of ts) if (t.kind !== "five") s += RANK[t.kind] * 10 + (t.kind === "three" ? 0 : 5);
  return s;
}

/** 2a. 진짜 판에서 봇이 m 에 두면 상대 마지막 수의 위협이 줄어드나(모양으로). */
export function neutralizes(grid: Grid, m: Move, me: Color, last: Move, rule: FiveRule): boolean {
  if (!grid.isEmpty(m.x, m.y)) return false;
  const before = weight(threatsAt(grid, last, rule));
  if (before === 0) return false;
  grid.set(m.x, m.y, me);
  const after = weight(threatsAt(grid, last, rule));
  grid.set(m.x, m.y, EMPTY);
  return after < before;
}

/** 3. 체비쇼프 거리 1. */
export const touches = (a: Move, b: Move): boolean =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;

export interface BlindFilterArgs {
  grid: Grid;
  me: Color;
  hidden: Move;
  rule: FiveRule;
  /** 진짜 판의 금수(봇이 흑일 때). */
  forbidden: readonly Move[];
  /** 진짜 판의 엔진 후보. 없으면(입문의 4 놓침 · L) 모양으로만 거른다. */
  real: readonly Candidate[] | null;
}

/** 2 · 3 · 4 를 적용한 못 본 판 후보. 비면 실수를 취소한다. */
export function filterBlind(blind: readonly Candidate[], a: BlindFilterArgs): Candidate[] {
  const { grid, me, hidden, rule, forbidden, real } = a;
  const realBest = real && real.length > 0 ? Math.max(...real.map(rawValue)) : null;
  const adequate = (m: Move) => {
    if (neutralizes(grid, m, me, hidden, rule)) return true;
    if (!real || realBest === null) return false;
    const r = real.find((c) => sameMove(c.move, m));
    return r !== undefined && realBest - rawValue(r) <= ADEQUATE_DELTA;
  };
  const kept = blind.filter(
    (c) =>
      !isPass(c.move) &&
      grid.isEmpty(c.move.x, c.move.y) &&
      !forbidden.some((f) => sameMove(f, c.move)) &&
      !touches(c.move, hidden) &&
      !adequate(c.move),
  );
  // 4. 못 본 판에서만 이기는 수순.
  let plainBest: number | null = null;
  for (const c of kept)
    if (c.mate === null && c.ev !== null && (plainBest === null || c.ev > plainBest))
      plainBest = c.ev;
  return kept.map((c) => {
    if (c.mate === null || c.mate <= 0) return c;
    const confirmed = real?.some((r) => sameMove(r.move, c.move) && (r.mate ?? 0) > 0) ?? false;
    return confirmed ? c : { move: c.move, ev: (plainBest ?? 0) + 60, mate: null };
  });
}

/** 위협이 봇의 직전 수 근처(거리 2 안)에서 생겼나 — 눈에 더 잘 띈다. */
export function nearBotLast(threats: readonly Threat[], last: Move, botLast: Move | null): boolean {
  if (!botLast || threats.length === 0) return false;
  const near = (p: Move) => Math.max(Math.abs(p.x - botLast.x), Math.abs(p.y - botLast.y)) <= 2;
  return near(last) || threats.some((t) => t.points.some(near));
}
