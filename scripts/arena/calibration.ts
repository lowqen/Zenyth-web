/**
 * 기준 사람 대국으로 척도의 영점을 맞추는 계산(docs/봇-대국-설계.md §4.6 «합치는 법»). CLI 는 `calibrate.ts`.
 *
 * 모형: 참가자 j 의 «앱에서의 실력» θⱼ ~ N(WHRⱼ, uⱼ² + w2 × 지난 날수 + τ²). τ 는 사람마다 다른 «앱과 대회의 차이»다.
 * 봇 b 의 사람 척도 레이팅은 Rᵦ + δ + κ (Rᵦ − pivot). P(j 가 이김) = σ((θⱼ − Rᵦ − δ − κ(Rᵦ − pivot)) · ln10/400).
 * 사전 정보는 1차 보정의 오차: δ ~ N(0, (150/1.96)²), κ ~ N(0, σκ²). 참가자 레이팅이 600점 넘게 퍼져 있을 때만 κ 를
 * 푼다. δ · κ · θ 를 한 번에 사후 최빈값으로 풀고(뉴턴법), 오차는 헤세 역행렬이다(라플라스 근사).
 */

const Q = Math.LN10 / 400;
const sig = (x: number) => 1 / (1 + Math.exp(-x));

export interface CalGame {
  /** 봇의 지금 표시 레이팅(교정 전). */
  bot: number;
  /** 참가자 점수 1 · 0.5 · 0. */
  score: number;
  /** 흑백 이점(참가자 쪽). 균형 개시면 0. */
  advantage?: number;
}

export interface Participant {
  rating: number;
  /** 공개 레이팅의 1σ. 모르면 null(기본값을 쓴다). */
  uncertainty: number | null;
  /** 마지막 공식 대국 뒤 지난 날수(모르면 0). */
  daysSince: number;
  games: CalGame[];
}

export interface CalOptions {
  /** 사람마다 다른 «앱과 대회의 차이»(1σ). */
  tau: number;
  /** 공개 레이팅의 ± 를 모를 때 쓰는 값. */
  defaultUncertainty: number;
  /** δ 의 사전 1σ. */
  shiftPrior: number;
  /** κ 의 사전 1σ. */
  slopePrior: number;
  pivot: number;
  /** 참가자 레이팅이 이만큼 넘게 퍼졌을 때만 기울기를 푼다. */
  slopeSpread: number;
  w2: number;
}

export const CAL_DEFAULTS: CalOptions = {
  tau: 75,
  defaultUncertainty: 60,
  shiftPrior: 150 / 1.96,
  // a 의 95% 0.92 ~ 1.24(§4.1)를 기울기 1.077 에 견준 몫.
  slopePrior: 0.163 / 1.96 / 1.077,
  pivot: 2056,
  slopeSpread: 600,
  w2: 19.3,
};

export interface CalResult {
  participants: number;
  games: number;
  /** 정보로 센 판 수(p(1 − p) 를 0.25 로 나눠 더한 값). */
  effectiveGames: number;
  shift: number;
  shiftSe: number;
  slope: number;
  slopeSe: number | null;
  /** 참가자마다 사후 θ(앱 실력). */
  theta: number[];
}

/** 대칭 양정치 행렬 풀기(작은 차원, 촐레스키). 역행렬의 대각도 함께. */
function solveSpd(m: number[][], b: number[]): { x: number[]; invDiag: number[] } {
  const n = b.length;
  const L = m.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let s = m[i]![j]!;
      for (let k = 0; k < j; k++) s -= L[i]![k]! * L[j]![k]!;
      L[i]![j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L[j]![j]!;
    }
  const fwd = (v: number[]) => {
    const y = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let s = v[i]!;
      for (let k = 0; k < i; k++) s -= L[i]![k]! * y[k]!;
      y[i] = s / L[i]![i]!;
    }
    return y;
  };
  const back = (y: number[]) => {
    const x = new Array<number>(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = y[i]!;
      for (let k = i + 1; k < n; k++) s -= L[k]![i]! * x[k]!;
      x[i] = s / L[i]![i]!;
    }
    return x;
  };
  const x = back(fwd(b));
  const invDiag = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const e = new Array<number>(n).fill(0);
    e[i] = 1;
    invDiag[i] = back(fwd(e))[i]!;
  }
  return { x, invDiag };
}

export function fitCalibration(
  ps: readonly Participant[],
  o: CalOptions = CAL_DEFAULTS,
): CalResult {
  const J = ps.length;
  const ratings = ps.map((p) => p.rating);
  const useSlope = J > 1 && Math.max(...ratings) - Math.min(...ratings) >= o.slopeSpread;
  // 변수: [δ, κ?, θ₁ … θⱼ], 모두 Elo 단위.
  const nv = (useSlope ? 2 : 1) + J;
  const th0 = useSlope ? 2 : 1;
  const x = new Array<number>(nv).fill(0);
  for (let j = 0; j < J; j++) x[th0 + j] = ps[j]!.rating;
  const priorVar = ps.map(
    (p) => (p.uncertainty ?? o.defaultUncertainty) ** 2 + o.w2 * p.daysSince + o.tau ** 2,
  );
  let H: number[][] = [];
  for (let it = 0; it < 100; it++) {
    const g = new Array<number>(nv).fill(0);
    H = Array.from({ length: nv }, () => new Array<number>(nv).fill(0));
    // 사전 정보.
    g[0] = -x[0]! / o.shiftPrior ** 2;
    H[0]![0] = 1 / o.shiftPrior ** 2;
    if (useSlope) {
      g[1] = -x[1]! / o.slopePrior ** 2;
      H[1]![1] = 1 / o.slopePrior ** 2;
    }
    for (let j = 0; j < J; j++) {
      const k = th0 + j;
      g[k] = -(x[k]! - ps[j]!.rating) / priorVar[j]!;
      H[k]![k] = 1 / priorVar[j]!;
    }
    // 판. d = θ − R − δ − κ(R − pivot) + A, ∂d/∂θ = 1, ∂d/∂δ = −1, ∂d/∂κ = −(R − pivot).
    for (let j = 0; j < J; j++) {
      const k = th0 + j;
      for (const gm of ps[j]!.games) {
        const c = gm.bot - o.pivot;
        const d = x[k]! - gm.bot - x[0]! - (useSlope ? x[1]! * c : 0) + (gm.advantage ?? 0);
        const p = sig(d * Q);
        const r = (gm.score - p) * Q;
        const w = p * (1 - p) * Q * Q;
        const grad: [number, number][] = [
          [k, 1],
          [0, -1],
        ];
        if (useSlope) grad.push([1, -c]);
        for (const [a, da] of grad) {
          g[a] = g[a]! + r * da;
          for (const [b, db] of grad) H[a]![b] = H[a]![b]! + w * da * db;
        }
      }
    }
    const { x: step } = solveSpd(H, g);
    let worst = 0;
    for (let i = 0; i < nv; i++) {
      const lim = useSlope && i === 1 ? 0.2 : 300;
      const s = Math.max(-lim, Math.min(lim, step[i]!));
      x[i] = x[i]! + s;
      worst = Math.max(worst, Math.abs(useSlope && i === 1 ? s * 1000 : s));
    }
    if (worst < 1e-6) break;
  }
  const { invDiag } = solveSpd(H, new Array<number>(nv).fill(0));
  let eff = 0;
  let games = 0;
  for (let j = 0; j < J; j++)
    for (const gm of ps[j]!.games) {
      const c = gm.bot - o.pivot;
      const d = x[th0 + j]! - gm.bot - x[0]! - (useSlope ? x[1]! * c : 0) + (gm.advantage ?? 0);
      const p = sig(d * Q);
      eff += (p * (1 - p)) / 0.25;
      games++;
    }
  return {
    participants: J,
    games,
    effectiveGames: eff,
    shift: x[0]!,
    shiftSe: Math.sqrt(invDiag[0]!),
    slope: 1 + (useSlope ? x[1]! : 0),
    slopeSe: useSlope ? Math.sqrt(invDiag[1]!) : null,
    theta: x.slice(th0),
  };
}

/**
 * 한 참가자의 레이팅을 그 사람의 판만으로(교정된 봇 레이팅 상대로) 추정한다 — 한 사람 빼고 맞추기에 쓴다. 사전 정보는
 * 내 레이팅 추정과 같은 가상 무승부 2판(1900 상대)이다.
 */
export function ratingFromGames(games: readonly CalGame[], correct: (r: number) => number): number {
  let r = 1900;
  for (let it = 0; it < 100; it++) {
    let g = 2 * (0.5 - sig((r - 1900) * Q)) * Q;
    let h = 2 * sig((r - 1900) * Q) * (1 - sig((r - 1900) * Q)) * Q * Q;
    for (const gm of games) {
      const p = sig((r - correct(gm.bot) + (gm.advantage ?? 0)) * Q);
      g += (gm.score - p) * Q;
      h += p * (1 - p) * Q * Q;
    }
    const s = Math.max(-300, Math.min(300, g / h));
    r += s;
    if (Math.abs(s) < 1e-6) break;
  }
  return r;
}

export interface LooResult {
  /** 참가자마다 (판으로 낸 추정 − 공개 레이팅). */
  errors: number[];
  rmse: number;
  meanAbs: number;
  bias: number;
}

/** 한 사람 빼고 맞추기(§7.2 검증 3): 한 명을 빼고 교정한 뒤 그 사람의 판만으로 레이팅을 내 공개 레이팅과 견준다. */
export function leaveOneOut(ps: readonly Participant[], o: CalOptions = CAL_DEFAULTS): LooResult {
  const errors = ps.map((p, j) => {
    const rest = ps.filter((_, i) => i !== j);
    const f = fitCalibration(rest, o);
    const correct = (r: number) => r + f.shift + (f.slope - 1) * (r - o.pivot);
    return ratingFromGames(p.games, correct) - p.rating;
  });
  const n = Math.max(1, errors.length);
  return {
    errors,
    rmse: Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / n),
    meanAbs: errors.reduce((s, e) => s + Math.abs(e), 0) / n,
    bias: errors.reduce((s, e) => s + e, 0) / n,
  };
}
