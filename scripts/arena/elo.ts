/**
 * Bradley-Terry 최대우도(docs/봇-대국-설계.md §4.4). 승률 = 1 / (1 + 10^(−(R흑 − R백 + A) / 400)), 무승부는 반 점.
 * 흑 이점 A 도 함께 맞춘다. 오차는 **대국 쌍**(같은 개시를 흑백 바꿔 둔 두 판)을 한 묶음으로 본 샌드위치 추정이다 —
 * 두 판은 같은 개시를 나눠 써서 독립이 아니다.
 */
export interface Pairing {
  black: string;
  white: string;
  /** 흑 점수: 1 · 0.5 · 0. */
  score: number;
  /** 같은 쌍이면 같은 번호. */
  pair: number;
}

export interface EloFit {
  rating: Map<string, number>;
  /** 두 봇의 차이(a − b)와 1σ. */
  diff(a: string, b: string): { elo: number; se: number };
  blackAdvantage: number;
  blackAdvantageSe: number;
}

const K = Math.LN10 / 400;

/**
 * 설계 행렬의 한 줄(판 하나). 0 이 아닌 칸이 셋뿐이라(흑 · 백 · 흑 이점) 그 칸만 **번호 순으로** 든다. 예전의 밀집
 * 줄과 결과가 비트 단위로 같다: 빠진 칸은 0 이고, 0 을 곱한 항(±0)을 더해도 합이 바뀌지 않는다. 남은 항은 같은
 * 순서로 더한다. 부트스트랩(1,000번 × 반복)에서 판마다 n 칸을 돌던 일이 세 칸이 된다.
 */
interface Row {
  at: number[];
  v: number[];
}

function sparse(entries: [number, number][]): Row {
  entries.sort((a, b) => a[0] - b[0]);
  return { at: entries.map((e) => e[0]), v: entries.map((e) => e[1]) };
}

/** 한 판이 기울기 · 헤시안에 보태는 몫(밀집 줄의 `if (!x[i]) continue` 고리와 같은 순서 · 같은 식). */
function accumulate(x: Row, score: number, p: number, grad: number[], H: number[][]): void {
  for (let a = 0; a < x.at.length; a++) {
    const i = x.at[a]!;
    const xi = x.v[a]!;
    grad[i]! += (score - p) * xi;
    const Hi = H[i]!;
    for (let b = 0; b < x.at.length; b++) Hi[x.at[b]!]! += p * (1 - p) * xi * x.v[b]!;
  }
}

/** 대칭 양의 정부호 행렬의 역. */
function invert(A: number[][]): number[][] {
  const n = A.length;
  const M = A.map((r, i) => [...r, ...r.map((_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    [M[c], M[p]] = [M[p]!, M[c]!];
    const d = M[c]![c]!;
    if (Math.abs(d) < 1e-12) throw new Error("봇들이 대국으로 이어져 있지 않아요");
    for (let j = 0; j < 2 * n; j++) M[c]![j]! /= d;
    for (let r = 0; r < n; r++) {
      const f = r === c ? 0 : M[r]![c]!;
      if (f) for (let j = 0; j < 2 * n; j++) M[r]![j]! -= f * M[c]![j]!;
    }
  }
  return M.map((r) => r.slice(n));
}

/** `anchor` 의 레이팅을 `at` 으로 고정하고 나머지를 맞춘다. */
export function fitElo(games: readonly Pairing[], anchor: string, at = 0): EloFit {
  const names = [...new Set(games.flatMap((g) => [g.black, g.white]))].filter((x) => x !== anchor);
  const idx = new Map(names.map((x, i) => [x, i]));
  const n = names.length + 1; // 마지막은 흑 이점
  const row = (g: Pairing): Row => {
    const e: [number, number][] = [];
    if (g.black !== anchor) e.push([idx.get(g.black)!, K]);
    if (g.white !== anchor) e.push([idx.get(g.white)!, -K]);
    e.push([n - 1, K]);
    return sparse(e);
  };
  const X = games.map(row);
  const beta = new Array<number>(n).fill(0);
  let H: number[][] = [];
  const prob = (x: Row) => {
    let s = 0;
    for (let a = 0; a < x.at.length; a++) s += x.v[a]! * beta[x.at[a]!]!;
    return 1 / (1 + Math.exp(-s));
  };
  for (let it = 0; it < 100; it++) {
    const grad = new Array<number>(n).fill(0);
    // 전승 · 전패에서도 끝나게 아주 약한 사전 분포(1σ 2000점)를 둔다.
    H = beta.map((_, i) => beta.map((__, j) => (i === j ? 1 / 2000 ** 2 : 0)));
    beta.forEach((b, i) => (grad[i] = -b / 2000 ** 2));
    games.forEach((g, r) => {
      const x = X[r]!;
      accumulate(x, g.score, prob(x), grad, H);
    });
    const inv = invert(H);
    const step = inv.map((r) => r.reduce((s, v, j) => s + v * grad[j]!, 0));
    const cap = Math.min(1, 400 / Math.max(1e-9, ...step.map(Math.abs)));
    step.forEach((v, i) => (beta[i]! += cap * v));
    if (Math.max(...step.map(Math.abs)) < 1e-6) break;
  }
  const inv = invert(H);
  const by = new Map<number, number[]>();
  games.forEach((g, r) => {
    const u = by.get(g.pair) ?? new Array<number>(n).fill(0);
    const x = X[r]!;
    const e = g.score - prob(x);
    for (let a = 0; a < x.at.length; a++) u[x.at[a]!]! += e * x.v[a]!;
    by.set(g.pair, u);
  });
  const varOf = (w: number[]) => {
    const z = inv.map((r) => r.reduce((s, v, j) => s + v * w[j]!, 0));
    let v = 0;
    for (const u of by.values()) v += u.reduce((s, q, i) => s + q * z[i]!, 0) ** 2;
    return v;
  };
  const unit = (a: string, sign: number, w: number[]) => {
    if (a !== anchor) w[idx.get(a)!]! += sign;
    return w;
  };
  const rating = new Map<string, number>([[anchor, at]]);
  names.forEach((x, i) => rating.set(x, at + beta[i]!));
  return {
    rating,
    diff: (a, b) => ({
      elo: rating.get(a)! - rating.get(b)!,
      se: Math.sqrt(varOf(unit(b, -1, unit(a, 1, new Array<number>(n).fill(0))))),
    }),
    blackAdvantage: beta[n - 1]!,
    blackAdvantageSe: Math.sqrt(varOf(beta.map((_, i) => (i === n - 1 ? 1 : 0)))),
  };
}

export interface FixedFit {
  rating: Map<string, number>;
  /** 맞춘 봇의 1σ(고정한 봇의 오차는 넣지 않음). */
  se: Map<string, number>;
}

/**
 * 몇 봇의 레이팅과 흑 이점을 고정하고 나머지만 맞춘다(새 봇을 앵커 표에 대어 잴 때, §4.4). 오차는 `fitElo` 와 같은
 * 쌍 묶음 샌드위치다. 고정한 봇끼리의 판은 아무것도 알려 주지 않아 뺀다.
 */
export function fitEloFixed(
  games: readonly Pairing[],
  fixed: ReadonlyMap<string, number>,
  blackAdvantage: number,
): FixedFit {
  const used = games.filter((g) => !fixed.has(g.black) || !fixed.has(g.white));
  const names = [...new Set(used.flatMap((g) => [g.black, g.white]))].filter((x) => !fixed.has(x));
  const idx = new Map(names.map((x, i) => [x, i]));
  const n = names.length;
  const beta = new Array<number>(n).fill(1500);
  const eta = (g: Pairing) => {
    const r = (x: string) => fixed.get(x) ?? beta[idx.get(x)!]!;
    return K * (r(g.black) - r(g.white) + blackAdvantage);
  };
  const xOf = (g: Pairing): Row => {
    const e: [number, number][] = [];
    if (!fixed.has(g.black)) e.push([idx.get(g.black)!, K]);
    if (!fixed.has(g.white)) e.push([idx.get(g.white)!, -K]);
    return sparse(e);
  };
  let H: number[][] = [];
  for (let it = 0; it < 200; it++) {
    const grad = beta.map((b) => -(b - 1500) / 2000 ** 2);
    H = beta.map((_, i) => beta.map((__, j) => (i === j ? 1 / 2000 ** 2 : 0)));
    for (const g of used) accumulate(xOf(g), g.score, 1 / (1 + Math.exp(-eta(g))), grad, H);
    const inv = invert(H);
    const step = inv.map((r) => r.reduce((s, v, j) => s + v * grad[j]!, 0));
    const cap = Math.min(1, 400 / Math.max(1e-9, ...step.map(Math.abs)));
    step.forEach((v, i) => (beta[i]! += cap * v));
    if (Math.max(0, ...step.map(Math.abs)) < 1e-6) break;
  }
  const inv = n > 0 ? invert(H) : [];
  const by = new Map<number, number[]>();
  for (const g of used) {
    const u = by.get(g.pair) ?? new Array<number>(n).fill(0);
    const e = g.score - 1 / (1 + Math.exp(-eta(g)));
    const x = xOf(g);
    for (let a = 0; a < x.at.length; a++) u[x.at[a]!]! += e * x.v[a]!;
    by.set(g.pair, u);
  }
  const se = new Map<string, number>();
  names.forEach((name, k) => {
    const z = inv.map((r) => r[k]!);
    let v = 0;
    for (const u of by.values()) v += u.reduce((s, q, i) => s + q * z[i]!, 0) ** 2;
    se.set(name, Math.sqrt(v));
  });
  return { rating: new Map(names.map((x, i) => [x, beta[i]!])), se };
}
