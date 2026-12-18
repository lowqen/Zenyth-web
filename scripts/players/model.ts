/**
 * 대회 선수 레이팅 모형(`rate.ts`). 선수마다 가우스 근거 여럿(사전값 · 수의 질)을 곱한 사전에, 대회 결과의 Elo
 * 로지스틱(400) 우도를 더한 사후 분포를 뉴턴법으로 함께 최대화하고, 헤세 행렬의 역으로 σ 를 낸다.
 */

/** 선수 i 와 j 의 한 판. `s` 는 i 의 점수(1 · 0.5 · 0). */
export interface PlayerResult {
  i: number;
  j: number;
  s: number;
}

const K = Math.log(10) / 400;

/** `parts[i]` 는 선수 i 의 가우스 근거 [평균, σ] 들(하나 이상). */
export function fitPlayers(
  parts: readonly (readonly [number, number])[][],
  results: readonly PlayerResult[],
): { R: number; sd: number }[] {
  const N = parts.length;
  const mu = new Float64Array(N);
  const prec = new Float64Array(N);
  parts.forEach((ps, i) => {
    if (ps.length === 0) throw new Error(`선수 ${i}: 근거가 없어요`);
    for (const [r, s] of ps) {
      prec[i] = prec[i]! + 1 / s ** 2;
      mu[i] = mu[i]! + r / s ** 2;
    }
    mu[i] = mu[i]! / prec[i]!;
  });
  const R = Float64Array.from(mu);
  let H: number[][] = [];
  for (let it = 0; it < 50; it++) {
    const g = new Float64Array(N);
    H = Array.from({ length: N }, () => new Array<number>(N).fill(0));
    for (let i = 0; i < N; i++) {
      g[i] = -prec[i]! * (R[i]! - mu[i]!);
      H[i]![i] = -prec[i]!;
    }
    for (const { i, j, s } of results) {
      const p = 1 / (1 + Math.exp(-K * (R[i]! - R[j]!)));
      const d = K * (s - p);
      const w = K * K * p * (1 - p);
      g[i] = g[i]! + d;
      g[j] = g[j]! - d;
      const Hi = H[i]!;
      const Hj = H[j]!;
      Hi[i] = Hi[i]! - w;
      Hj[j] = Hj[j]! - w;
      Hi[j] = Hi[j]! + w;
      Hj[i] = Hj[i]! + w;
    }
    const step = solve(
      H.map((r) => r.map((v) => -v)),
      Array.from(g),
    );
    let mx = 0;
    for (let i = 0; i < N; i++) {
      R[i] = R[i]! + step[i]!;
      mx = Math.max(mx, Math.abs(step[i]!));
    }
    if (mx < 1e-3) break;
  }
  const cov = inverse(H.map((r) => r.map((v) => -v)));
  return Array.from({ length: N }, (_, i) => ({ R: R[i]!, sd: Math.sqrt(cov[i]![i]!) }));
}

/** 가우스 소거(부분 피벗). */
export function solve(A: readonly (readonly number[])[], b: readonly number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((r, i) => r[n]! / r[i]!);
}

export function inverse(A: readonly (readonly number[])[]): number[][] {
  const n = A.length;
  const out = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let j = 0; j < n; j++) {
    const col = solve(
      A,
      A.map((_, i) => (i === j ? 1 : 0)),
    );
    col.forEach((v, i) => (out[i]![j] = v));
  }
  return out;
}

/** 수의 질 근거의 σ 와 치우침 보정(B1h 방법 검증 `stats.ts --blocks` 에 맞춘 식). */
export const mqSd = (pos: number, style: number, k: number): number =>
  Math.sqrt(style ** 2 + k / pos);
export const mqCorrected = (raw: number, pos: number, biasA: number, biasB: number): number =>
  Math.round(raw + biasA + biasB / pos);
