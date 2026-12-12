import { MATE_VALUE, attackerMoves, mateSign, rawValue, type Candidate } from "./values";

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

/**
 * 패배 가드(정의의 `skill.lossGuard`, §3.6 «패배 가드»). 시야 처리 뒤의 값에 얹는다.
 *
 * B4 마감 진단(아레나 판 28,840판, 사람 1500 이상 봇이 4 를 치고 7수 안에 진 2,717번 중 다시 물은 80번): 원인은 거의
 * 모두 «엔진이 이미 진 판으로 본 국면»이었다. 패배를 유한값으로 바꿀 때 한 수(ply)에 10 ev(승률 로짓 0.05)만 쳐서,
 * `-M18 · -M12 · -M4` 가 거의 같은 무게로 뽑혔다 — 상대가 긴 VCT 를 못 찾을 수도 있는데 봇이 스스로 4 를 쳐서 2 수 만에
 * 졌다. 시야 밖 패배(시야 3 인 1500 봇의 `-M8`)가 안전한 수와 같은 값으로 보인 경우도 있었다.
 *
 *  1. 공격하는 쪽 `SHORT_LOSS` 수 안의 패배는 시야와 상관없이 «본» 패배다.
 *  2. 본 패배가 아닌 후보가 하나라도 있으면 본 패배는 고르지 않는다(`banned`).
 *  3. 후보가 모두 본 패배면 한 수 더 버틸 때마다 `LOSS_PLY_EV` 만큼 좋게 친다(로짓 2). 오래 버티는 수를 거의 늘 둔다.
 */
export const SHORT_LOSS = 3;
export const LOSS_PLY_EV = 400;

export function guardLosses(
  cands: readonly Candidate[],
  values: readonly number[],
  vision: number | null,
): { values: number[]; banned: boolean[] } {
  const seenLoss = cands.map(
    (c) =>
      c.mate !== null &&
      mateSign(c.mate) < 0 &&
      (vision === null || attackerMoves(c.mate) <= Math.max(vision, SHORT_LOSS)),
  );
  if (seenLoss.some((x) => !x)) return { values: [...values], banned: seenLoss };
  return {
    // 40 수(ply) 넘는 버팀은 같게 친다 — 값이 늘 -4000 아래에 머물러 «지는 판»으로 읽힌다.
    values: cands.map((c) => -MATE_VALUE + Math.min(40, Math.abs(c.mate!)) * LOSS_PLY_EV),
    banned: cands.map(() => false),
  };
}
