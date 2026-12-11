/**
 * 손실 분포 → 레이팅(docs/봇-대국-설계.md §5 «1차 척도 맞추기»). 레이팅대마다 손실 구간별 비율을 배워 두고, 어떤 사람
 * (또는 앵커 봇)의 손실 구간 수가 가장 그럴듯한 레이팅을 찾는다. B1h 의 방법 검증과 B2 의 앵커 대조가 같이 쓴다.
 */
/** 손실 δ(승률 로짓)의 구간 왼쪽 끝. 첫 구간은 «최선과 같음», 마지막은 끝이 없다. */
export const LOSS_EDGES = [0, 1e-6, 0.1, 0.25, 0.5, 0.8, 1.25, 2, 3, 5] as const;

export function lossBin(d: number): number {
  let b = LOSS_EDGES.length - 1;
  while (b > 0 && d < LOSS_EDGES[b]!) b--;
  return b;
}

export interface LossCurve {
  /** 레이팅대의 평균 레이팅(오름차순)과 구간 비율의 로그. */
  centers: number[];
  logp: number[][];
}

export function lossCurve(centers: number[], hist: ArrayLike<number>[]): LossCurve {
  return {
    centers,
    logp: hist.map((h) => {
      const a = Array.from(h);
      const z = a.reduce((x, y) => x + y, 0) + 0.5 * a.length;
      return a.map((x) => Math.log((x + 0.5) / z));
    }),
  };
}

/** 레이팅 R 에서의 로그 비율 — 이웃 구간 사이는 직선, 바깥은 끝 기울기로 늘인 뒤 다시 합을 1 로. */
export function logpAt(c: LossCurve, R: number): number[] {
  const n = c.centers.length;
  let j = 0;
  while (j < n - 2 && R > c.centers[j + 1]!) j++;
  const t = (R - c.centers[j]!) / (c.centers[j + 1]! - c.centers[j]!);
  const lp = c.logp[j]!.map((a, b) => a + t * (c.logp[j + 1]![b]! - a));
  const z = Math.log(lp.reduce((s, x) => s + Math.exp(x), 0));
  return lp.map((x) => x - z);
}

/** 격자(점수) 위의 로그 비율을 미리 펴 두고, 구간 수 → 가장 그럴듯한 레이팅을 내는 함수를 준다. */
export function estimator(c: LossCurve, lo = 1000, hi = 3200, step = 10) {
  const grid: { R: number; lp: number[] }[] = [];
  for (let R = lo; R <= hi; R += step) grid.push({ R, lp: logpAt(c, R) });
  return (counts: ArrayLike<number>): number => {
    let best = -Infinity;
    let at = lo;
    for (const g of grid) {
      let ll = 0;
      for (let b = 0; b < g.lp.length; b++) if (counts[b]) ll += counts[b]! * g.lp[b]!;
      if (ll > best) {
        best = ll;
        at = g.R;
      }
    }
    return at;
  };
}
