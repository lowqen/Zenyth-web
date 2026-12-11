import type { Move } from "../model/move";

/**
 * 엔진 후보 하나. 값은 모두 **둘 차례(봇) 쪽에서 본** 것이다.
 *
 * - `ev`: Rapfi 평가값. 승률 = 1 / (1 + e^(−ev/200)) 라서 ev/200 이 승률의 로짓이다
 *   (`bench/sprt/engine.mjs` 의 `evaluate` 가 INFO EVAL · WINRATE 쌍에서 확인).
 * - `mate`: 엔진의 `+M n` / `−M n`. **수(plies)** 단위다 — 열린 4 를 맞은 쪽이 `−M2` 를 낸다(2026-12-06 실측).
 *   양수면 봇이 n 수 안에 이기고, 음수면 진다. **0 은 이미 진 국면**이다 — 4 를 맞았는데 막을 자리가 금수면 엔진이
 *   탐색 없이 `-M0` 을 낸다. 부호는 `mateSign` 으로만 본다(`-0` 은 `< 0` 이 아니고, JSON 을 거치면 `0` 이 된다).
 */
export interface Candidate {
  move: Move;
  ev: number | null;
  mate: number | null;
}

/** ev 의 로짓 눈금. 손실 δ 를 이것으로 나눠 승률 로짓 단위로 쓴다(§3.5). */
export const EV_SCALE = 200;
/** 승리 · 패배 수순을 유한값으로 바꿀 때의 바탕. 어떤 ev 보다 크다. */
export const MATE_VALUE = 20_000;

/** 승패 수순의 방향: 이기면 1, 지면 -1(`-M0` 포함). */
export const mateSign = (mate: number): 1 | -1 => (mate > 0 ? 1 : -1);

/** 공격하는 쪽이 두는 수의 수. 봇이 이기는 `+M n` 이면 봇의 수, 지는 `−M n` 이면 상대의 수. */
export const attackerMoves = (mate: number): number => Math.ceil(Math.abs(mate) / 2);

/** 시야 처리 없이 그대로의 값. 짧은 승리가 더 좋고, 패배는 오래 버틸수록 낫다. */
export function rawValue(c: Candidate): number {
  if (c.mate !== null) return mateSign(c.mate) * MATE_VALUE - c.mate * 10;
  return c.ev ?? 0;
}

/** 엔진의 평가 글자(`123`, `-45`, `+M7`, `-M2`)를 읽는다. */
export function parseEval(token: string): { ev: number | null; mate: number | null } {
  const t = token.trim().toUpperCase();
  const m = /^([+-]?)M(\d+)$/.exec(t);
  if (m) {
    const n = Number(m[2]);
    return { ev: null, mate: m[1] === "-" ? -n : n };
  }
  return /^[+-]?\d+$/.test(t) ? { ev: Number(t), mate: null } : { ev: null, mate: null };
}
