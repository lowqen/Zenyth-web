import { attackerMoves, rawValue, type Candidate } from "./values";

/**
 * 승리 수순 시야(docs/봇-대국-설계.md §3.6). TS 로 VCF 를 찾지 않고, 엔진이 낸 `mate` 만 다시 읽는다.
 *
 * - 시야(`vision`, 공격하는 쪽의 수)보다 긴 **승리**는 «이기는 줄 모름»: 승리가 아닌 후보 중 가장 좋은 값보다
 *   조금 위로 깎는다. 수순이 짧을수록 조금 더 좋게 쳐서, 모든 후보가 시야 밖 승리여도 몰아가다 끝낸다.
 * - 시야보다 긴 **패배**(그 수를 두면 상대에게 긴 승리 수순이 생김)는 «위험한 줄 모름»: 승리가 아닌 후보 중
 *   가장 좋은 값보다 조금 아래로 둔다. 긴 VCT 에는 걸려들 수 있고, 짧은 것은 그대로 보고 피한다.
 * - `vision` 이 `null` 이면 다 본다.
 */
export const UNSEEN_WIN_BONUS = 60;
export const UNSEEN_LOSS_PENALTY = 40;

export function valuesWithVision(cands: readonly Candidate[], vision: number | null): number[] {
  if (vision === null) return cands.map(rawValue);
  const seen = (c: Candidate) => c.mate === null || attackerMoves(c.mate) <= vision;
  let plainBest: number | null = null;
  for (const c of cands) {
    if (c.mate === null && c.ev !== null && (plainBest === null || c.ev > plainBest))
      plainBest = c.ev;
  }
  const base = plainBest ?? 0;
  return cands.map((c) => {
    if (seen(c) || c.mate === null) return rawValue(c);
    if (c.mate > 0) return base + UNSEEN_WIN_BONUS + Math.max(0, 60 - c.mate);
    return base - UNSEEN_LOSS_PENALTY;
  });
}
