/**
 * Regan 식 선택 모형(§3.5, `select.ts`)의 최대우도 — pᵢ ∝ exp(−(δᵢ / s)^c), δ 는 승률 로짓.
 *
 * 후보 목록(6개) 밖에 둔 수는 넣지 않는다. 무게가 후보마다 따로 정해지는 모형이라(Luce), «후보 안에 둔 수»만으로
 * 조건을 건 우도도 s · c 를 치우침 없이 준다. 후보 밖 비율은 통계에 따로 적는다.
 * 표준 오차는 같은 사람의 수들이 서로 닮은 것까지 넣어 선수 단위로 묶는다(군집 샌드위치).
 */
export interface ChoiceSet {
  n: number;
  /** 한 국면에 m 칸씩, 후보의 손실 δ ≥ 0. 빈칸은 NaN. */
  m: number;
  delta: Float32Array;
  /** 둔 후보 번호. */
  chosen: Uint8Array;
  cluster: Int32Array;
  weight?: Float32Array;
}

export interface ReganFit {
  s: number;
  c: number;
  /** ln s · ln c 의 표준 오차(선수 군집). */
  seLnS: number;
  seLnC: number;
  n: number;
  /** 국면당 평균 로그우도. */
  ll: number;
  converged: boolean;
}

interface Pass {
  ll: number;
  g: [number, number];
  h: [number, number, number];
  wsum: number;
  clusters?: Map<number, [number, number]>;
}

/** 로그우도 · 기울기 · 정보량(모형 기대값) 한 번. rows 를 주면 그 국면만. */
function pass(d: ChoiceSet, a: number, b: number, rows: Int32Array | null, cl: boolean): Pass {
  const { m, delta } = d;
  const s = Math.exp(a);
  const c = Math.exp(b);
  const out: Pass = { ll: 0, g: [0, 0], h: [0, 0, 0], wsum: 0 };
  const clusters = cl ? new Map<number, [number, number]>() : undefined;
  const x = new Float64Array(m);
  const L = new Float64Array(m);
  const N = rows ? rows.length : d.n;
  for (let r = 0; r < N; r++) {
    const i = rows ? rows[r]! : r;
    const wt = d.weight ? d.weight[i]! : 1;
    let z = 0;
    let ma = 0;
    let mb = 0;
    let maa = 0;
    let mab = 0;
    let mbb = 0;
    for (let j = 0; j < m; j++) {
      const dj = delta[i * m + j]!;
      if (dj !== dj) {
        x[j] = NaN;
        continue;
      }
      const ln = dj > 0 ? Math.log(dj / s) : 0;
      const xj = dj > 0 ? Math.exp(Math.min(50, c * ln)) : 0;
      x[j] = xj;
      L[j] = ln;
      const p = Math.exp(-xj);
      const da = c * xj;
      const db = -c * ln * xj;
      z += p;
      ma += p * da;
      mb += p * db;
      maa += p * da * da;
      mab += p * da * db;
      mbb += p * db * db;
    }
    const k = d.chosen[i]!;
    const xk = x[k]!;
    ma /= z;
    mb /= z;
    const ga = c * xk - ma;
    const gb = -c * L[k]! * xk - mb;
    out.ll += wt * (-xk - Math.log(z));
    out.g[0] += wt * ga;
    out.g[1] += wt * gb;
    out.h[0] += wt * (maa / z - ma * ma);
    out.h[1] += wt * (mab / z - ma * mb);
    out.h[2] += wt * (mbb / z - mb * mb);
    out.wsum += wt;
    if (clusters) {
      const q = clusters.get(d.cluster[i]!);
      if (q) {
        q[0] += wt * ga;
        q[1] += wt * gb;
      } else clusters.set(d.cluster[i]!, [wt * ga, wt * gb]);
    }
  }
  if (clusters) out.clusters = clusters;
  return out;
}

export function fitRegan(
  d: ChoiceSet,
  opts: { rows?: Int32Array; start?: { s: number; c: number } } = {},
): ReganFit {
  const rows = opts.rows ?? null;
  let a = Math.log(opts.start?.s ?? 0.3);
  let b = Math.log(opts.start?.c ?? 0.7);
  let cur = pass(d, a, b, rows, false);
  let converged = false;
  for (let it = 0; it < 60; it++) {
    const [haa, hab, hbb] = cur.h;
    const det = haa * hbb - hab * hab;
    if (!(det > 0)) break;
    let da = (hbb * cur.g[0] - hab * cur.g[1]) / det;
    let db = (haa * cur.g[1] - hab * cur.g[0]) / det;
    const big = Math.max(Math.abs(da), Math.abs(db));
    if (big > 0.7) {
      da *= 0.7 / big;
      db *= 0.7 / big;
    }
    let step = 1;
    let nxt = pass(d, a + da, b + db, rows, false);
    while (nxt.ll < cur.ll - 1e-9 && step > 1e-4) {
      step /= 2;
      nxt = pass(d, a + step * da, b + step * db, rows, false);
    }
    a += step * da;
    b += step * db;
    cur = nxt;
    if (Math.max(Math.abs(da), Math.abs(db)) * step < 1e-5) {
      converged = true;
      break;
    }
  }
  const last = pass(d, a, b, rows, true);
  const [haa, hab, hbb] = last.h;
  const det = haa * hbb - hab * hab;
  const ia = [hbb / det, -hab / det, haa / det] as const;
  let vaa = 0;
  let vbb = 0;
  for (const [ga, gb] of last.clusters!.values()) {
    vaa += (ia[0] * ga + ia[1] * gb) ** 2;
    vbb += (ia[1] * ga + ia[2] * gb) ** 2;
  }
  return {
    s: Math.exp(a),
    c: Math.exp(b),
    seLnS: Math.sqrt(vaa),
    seLnC: Math.sqrt(vbb),
    n: rows ? rows.length : d.n,
    ll: last.ll / last.wsum,
    converged,
  };
}

/** 국면마다 ln p(둔 수) — 방법 검증에서 레이팅대별 우도를 쌓을 때 쓴다. */
export function logProb(
  delta: ArrayLike<number>,
  at: number,
  m: number,
  k: number,
  s: number,
  c: number,
): number {
  let z = 0;
  let xk = 0;
  for (let j = 0; j < m; j++) {
    const dj = delta[at + j]!;
    if (dj !== dj) continue;
    const x = dj > 0 ? Math.pow(dj / s, c) : 0;
    z += Math.exp(-x);
    if (j === k) xk = x;
  }
  return -xk - Math.log(z);
}
