/**
 * 채점한 한 국면 → 둔 수의 손실(승률 로짓). 국면을 고르는 기준과 눈금은 사람 통계(`scripts/b1h/stats.ts`)와 같다:
 * 결판난 국면 · 외길을 빼고, 후보 밖의 수는 둔 뒤 국면의 값에 눈금 차(`childOffset`)를 더한다.
 */
import { EV_SCALE, rawValue } from "../../src/core/bots/values";
import { fromKey } from "../../src/core/model/move";
import type { PosRec, SearchRec } from "../b1h/common";
import { LOSS_EDGES, lossBin } from "../b1h/rating-from-loss";

const CLAMP = 1000;
const DECIDED = Math.log(19) * EV_SCALE;
const FORCED = 2;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const raw = ([k, ev, mate]: SearchRec["c"][number]) => rawValue({ move: fromKey(k, 15), ev, mate });

export const PHASES = ["초반", "중반", "끝"] as const;
export const phaseOf = (ply: number): 0 | 1 | 2 => (ply < 15 ? 0 : ply < 30 ? 1 : 2);

/** 쓸 수 없는 국면(결판 · 외길 · 값 없음)이면 null. */
export function moveLoss(p: PosRec, played: number, childOffset: number): number | null {
  if (!p.f || p.f.c.length < 2) return null;
  const v = p.f.c.map((c) => clamp(raw(c)));
  const sorted = [...v].sort((a, b) => b - a);
  if (Math.abs(sorted[0]!) >= DECIDED || (sorted[0]! - sorted[1]!) / EV_SCALE >= FORCED)
    return null;
  const j = p.f.c.findIndex((c) => c[0] === played);
  let own: number;
  if (j >= 0) own = v[j]!;
  else {
    const c = p.ch?.c[0];
    if (!c) return null;
    const x = -raw(c);
    own = clamp(Math.abs(x) >= CLAMP ? x : x + childOffset);
  }
  return Math.max(0, sorted[0]! - own) / EV_SCALE;
}

export const emptyHist = (): number[] => new Array<number>(LOSS_EDGES.length).fill(0);
export const addLoss = (h: number[], d: number): void => void h[lossBin(d)]!++;
