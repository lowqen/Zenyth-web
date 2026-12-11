/**
 * B2 앞의 결정 자료 — 봇의 s · c 를 국면 단계(초반 · 중반 · 끝)별로 나눌 값어치가 있는가(docs/봇-대국-설계.md §3.5).
 *
 *   pnpm exec tsx scripts/b1h/phase-compare.ts --in work/b1h/agg --out content/bots/regan-curve.json
 *
 * ln s · ln c 를 레이팅과 국면 특징의 1차식으로 두고(특징을 더한 모형끼리) 떼어 둔 선수의 로그우도를 견준다.
 * 후보를 두 가지로 본다.
 *   전체      기준 엔진의 여섯 후보 그대로
 *   시야 처리  승패 수순(±M)이 붙은 후보를 뺀 것 — 봇은 그런 후보를 `valuesWithVision` 이 먼저 처리하고 남은 수끼리 고른다
 * 이 모형의 1순위는 s · c 와 상관없이 늘 엔진 최선이라 «1순위 일치율»은 모형끼리 같다. 그래서 단계마다 «최선을 둘 확률»과
 * 큰 실수 비율이 실제와 맞는지, 어긋난 만큼이 레이팅으로 몇 점인지를 본다.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { EV_SCALE } from "../../src/core/bots/values";
import { bandOf, sum } from "./bands";
import { mix32 } from "./common";
import { NBEST, readFeatures } from "./features";
import { LOSS_EDGES, estimator, lossBin, lossCurve } from "./rating-from-loss";

const args = process.argv.slice(2);
const opt = (k: string, d: string): string => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const CLAMP = 1000;
const DECIDED = Math.log(19) * EV_SCALE;
const MATE = 15_000;
const FOLDS = 5;
const PH = ["초반(5~14수)", "중반(15~29수)", "끝(30수~)"];
const EDGES = [0, 1800, 2000, 2200, 2400, 2600, 9999];
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));

const F = readFeatures(resolve(opt("in", "work/b1h/agg")));
const { pos: P, games: G } = F;

interface Data {
  n: number;
  delta: Float32Array;
  chosen: Uint8Array;
  player: Int32Array;
  rating: Float32Array;
  ply: Uint8Array;
  phase: Uint8Array;
  best: Float32Array;
  /** 두 번째 후보의 손실 · 후보 손실의 평균. */
  second: Float32Array;
  spread: Float32Array;
  threat: Uint8Array;
}

/** `stats.ts` 와 같은 기준으로 고른 국면. `vision` 이면 승패 수순이 붙은 후보를 뺀다. */
function load(vision: boolean): Data {
  const rows: number[] = [];
  const delta: number[] = [];
  const chosen: number[] = [];
  const second: number[] = [];
  const spread: number[] = [];
  const bests: number[] = [];
  for (let i = 0; i < F.nPos; i++) {
    const n = P.nc[i]!;
    const k = P.game[i]!;
    const black = P.ply[i]! % 2 === 0;
    if (n < 2 || P.pi[i]! < 0 || (black ? G.sb : G.sw)[k]! > 80) continue;
    const raw = range(n).map((j) => P.v[i * NBEST + j]!);
    const all = raw.map(clamp);
    const top = Math.max(...all);
    if (Math.abs(top) >= DECIDED) continue;
    const order = [...all].sort((a, b) => b - a);
    if ((order[0]! - order[1]!) / EV_SCALE >= 2) continue;
    const keep = raw.map((v) => !vision || Math.abs(v) < MATE);
    if (!keep[P.pi[i]!] || keep.filter(Boolean).length < 2) continue;
    const d = all.map((v, j) => (keep[j] ? (top - v) / EV_SCALE : NaN));
    for (let j = 0; j < NBEST; j++) delta.push(j < n ? d[j]! : NaN);
    const s = d.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
    rows.push(i);
    chosen.push(P.pi[i]!);
    second.push(s[1]!);
    spread.push(sum(s) / (s.length - 1));
    bests.push(top / EV_SCALE);
  }
  const black = (i: number) => P.ply[i]! % 2 === 0;
  return {
    n: rows.length,
    delta: Float32Array.from(delta),
    chosen: Uint8Array.from(chosen),
    player: Int32Array.from(rows, (i) => (black(i) ? G.black : G.white)[P.game[i]!]!),
    rating: Float32Array.from(rows, (i) => (black(i) ? G.rb : G.rw)[P.game[i]!]!),
    ply: Uint8Array.from(rows, (i) => P.ply[i]!),
    phase: Uint8Array.from(rows, (i) => (P.ply[i]! < 15 ? 0 : P.ply[i]! < 30 ? 1 : 2)),
    best: Float32Array.from(bests),
    second: Float32Array.from(second),
    spread: Float32Array.from(spread),
    threat: Uint8Array.from(rows, (i) => (P.threat[i]! > 0 ? 1 : 0)),
  };
}

/** 모형: 국면 x → ln s · ln c 에 같이 쓰는 특징. `cOnly` · `sOnly` 는 그 특징을 한쪽에만 넣는다. */
interface Model {
  name: string;
  x: (d: Data, i: number) => number[];
  /** 뒤쪽 특징 몇 개를 c 에서(s 에서) 0 으로 묶나. */
  freezeC?: number;
  freezeS?: number;
}
const r = (d: Data, i: number) => {
  const q = (d.rating[i]! - 2200) / 400;
  return [1, q, q * q];
};
const ph = (d: Data, i: number) => [d.phase[i] === 1 ? 1 : 0, d.phase[i] === 2 ? 1 : 0];
const sharp = (d: Data, i: number) => [
  Math.log(0.05 + d.second[i]!),
  Math.log(0.05 + d.spread[i]!),
  Math.abs(d.best[i]!),
  d.threat[i]!,
];
const plyTerm = (d: Data, i: number) => {
  const q = Math.log(d.ply[i]! / 20);
  return [q, q * q];
};
const MODELS: Model[] = [
  { name: "레이팅 무관", x: () => [1] },
  { name: "레이팅 곡선(지금 설계)", x: r },
  { name: "+ 단계, s 만", x: (d, i) => [...r(d, i), ...ph(d, i)], freezeC: 2 },
  { name: "+ 단계, c 만", x: (d, i) => [...r(d, i), ...ph(d, i)], freezeS: 2 },
  { name: "+ 단계(s · c 공통 배율)", x: (d, i) => [...r(d, i), ...ph(d, i)] },
  {
    name: "+ 단계 × 레이팅",
    x: (d, i) => [...r(d, i), ...ph(d, i), ...ph(d, i).map((v) => v * r(d, i)[1]!)],
  },
  { name: "+ 수 번호(연속)", x: (d, i) => [...r(d, i), ...plyTerm(d, i)] },
  { name: "+ 수 번호(1차)", x: (d, i) => [...r(d, i), plyTerm(d, i)[0]!] },
  { name: "+ 날카로움", x: (d, i) => [...r(d, i), ...sharp(d, i)] },
  { name: "+ 날카로움 + 단계", x: (d, i) => [...r(d, i), ...sharp(d, i), ...ph(d, i)] },
];

interface Fitted {
  k: number;
  X: Float32Array;
  beta: Float64Array;
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let q = c + 1; q < n; q++) if (Math.abs(M[q]![c]!) > Math.abs(M[p]![c]!)) p = q;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let q = 0; q < n; q++) {
      if (q === c) continue;
      const f = M[q]![c]! / M[c]![c]!;
      if (f) for (let z = c; z <= n; z++) M[q]![z]! -= f * M[c]![z]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

/** 국면 하나의 ln p 와, ln s · ln c 에 대한 기울기 · 정보량. */
const g = { ll: 0, a: 0, b: 0, aa: 0, ab: 0, bb: 0 };
function point(d: Data, i: number, lnS: number, c: number, grad: boolean): void {
  let z = 0;
  let ma = 0;
  let mb = 0;
  let maa = 0;
  let mab = 0;
  let mbb = 0;
  let xk = 0;
  let ak = 0;
  let bk = 0;
  for (let j = 0; j < NBEST; j++) {
    const dj = d.delta[i * NBEST + j]!;
    if (dj !== dj) continue;
    const ln = dj > 0 ? Math.log(dj) - lnS : 0;
    const x = dj > 0 ? Math.exp(Math.min(50, c * ln)) : 0;
    const p = Math.exp(-x);
    z += p;
    const da = c * x;
    const db = -c * ln * x;
    if (grad) {
      ma += p * da;
      mb += p * db;
      maa += p * da * da;
      mab += p * da * db;
      mbb += p * db * db;
    }
    if (j === d.chosen[i]) {
      xk = x;
      ak = da;
      bk = db;
    }
  }
  g.ll = -xk - Math.log(z);
  if (!grad) return;
  ma /= z;
  mb /= z;
  g.a = ak - ma;
  g.b = bk - mb;
  g.aa = maa / z - ma * ma;
  g.ab = mab / z - ma * mb;
  g.bb = mbb / z - mb * mb;
}

function design(d: Data, m: Model): { k: number; X: Float32Array } {
  const k = m.x(d, 0).length;
  const X = new Float32Array(d.n * k);
  for (let i = 0; i < d.n; i++) X.set(m.x(d, i), i * k);
  return { k, X };
}
const lin = (X: Float32Array, i: number, k: number, b: Float64Array, off: number) => {
  let s = 0;
  for (let q = 0; q < k; q++) s += X[i * k + q]! * b[off + q]!;
  return s;
};

function fit(
  d: Data,
  m: Model,
  D: { k: number; X: Float32Array },
  include: (i: number) => boolean,
): Fitted {
  const { k, X } = D;
  const beta = new Float64Array(2 * k);
  beta[0] = Math.log(0.4);
  beta[k] = Math.log(0.47);
  const free = range(2 * k).filter(
    (q) => !(q < k && q >= k - (m.freezeS ?? 0)) && !(q >= k && q >= 2 * k - (m.freezeC ?? 0)),
  );
  const total = (b: Float64Array) => {
    let s = 0;
    for (let i = 0; i < d.n; i++) {
      if (!include(i)) continue;
      point(d, i, lin(X, i, k, b, 0), Math.exp(lin(X, i, k, b, k)), false);
      s += g.ll;
    }
    return s;
  };
  let cur = total(beta);
  for (let it = 0; it < 25; it++) {
    const grad = new Float64Array(2 * k);
    const H = range(2 * k).map(() => new Float64Array(2 * k));
    for (let i = 0; i < d.n; i++) {
      if (!include(i)) continue;
      point(d, i, lin(X, i, k, beta, 0), Math.exp(lin(X, i, k, beta, k)), true);
      for (let p = 0; p < k; p++) {
        const xp = X[i * k + p]!;
        if (!xp) continue;
        grad[p]! += xp * g.a;
        grad[k + p]! += xp * g.b;
        for (let q = 0; q < k; q++) {
          const w = xp * X[i * k + q]!;
          H[p]![q]! += w * g.aa;
          H[p]![k + q]! += w * g.ab;
          H[k + p]![q]! += w * g.ab;
          H[k + p]![k + q]! += w * g.bb;
        }
      }
    }
    const step = solve(
      free.map((p) => free.map((q) => H[p]![q]!)),
      free.map((p) => grad[p]!),
    );
    let t = Math.min(1, 0.8 / Math.max(...step.map(Math.abs)));
    let next = cur;
    let nb = beta;
    for (; t > 1e-4; t /= 2) {
      nb = beta.slice();
      free.forEach((p, q) => (nb[p]! += t * step[q]!));
      next = total(nb);
      if (next >= cur) break;
    }
    const gain = next - cur;
    if (gain > 0) beta.set(nb);
    cur = Math.max(cur, next);
    if (gain < 0.05) break;
  }
  return { k, X, beta };
}
const lnP = (d: Data, f: Fitted, i: number) => {
  point(d, i, lin(f.X, i, f.k, f.beta, 0), Math.exp(lin(f.X, i, f.k, f.beta, f.k)), false);
  return g.ll;
};

for (const vision of [false, true]) {
  const d = load(vision);
  console.log(`\n══ ${vision ? "시야 처리(±M 후보 뺌)" : "전체 후보"} · 국면 ${d.n}`);
  const fold = (i: number) => mix32(d.player[i]!, 77) % FOLDS;
  const held: Float64Array[] = [];
  const full: Fitted[] = [];
  for (const m of MODELS) {
    const D = design(d, m);
    full.push(fit(d, m, D, () => true));
    const ll = new Float64Array(d.n);
    for (let k = 0; k < FOLDS; k++) {
      const f = fit(d, m, D, (i) => fold(i) !== k);
      for (let i = 0; i < d.n; i++) if (fold(i) === k) ll[i] = lnP(d, f, i);
    }
    held.push(ll);
  }
  const gain = (a: Float64Array, b: Float64Array) => {
    let s = 0;
    const by = new Map<number, [number, number]>();
    for (let i = 0; i < d.n; i++) {
      const x = a[i]! - b[i]!;
      s += x;
      const q = by.get(d.player[i]!) ?? [0, 0];
      q[0] += x;
      q[1]++;
      by.set(d.player[i]!, q);
    }
    const m = s / d.n;
    let v = 0;
    for (const [x, n] of by.values()) v += (x - n * m) ** 2;
    return `${(1000 * m).toFixed(2)} ± ${((1000 * Math.sqrt(v)) / d.n).toFixed(2)}`;
  };
  console.log("떼어 둔 로그우도(수마다), 지금 설계보다 나은 폭 ×1000");
  MODELS.forEach((m, q) =>
    console.log(
      `  ${m.name.padEnd(22)} ${(sum(held[q]!) / d.n).toFixed(4)}  ${gain(held[q]!, held[1]!)}  파라미터 ${2 * full[q]!.k - (m.freezeC ?? 0) - (m.freezeS ?? 0)}`,
    ),
  );
  const sc = (f: Fitted, x: number[]) => {
    const e = (o: number) => Math.exp(sum(x.map((v, q) => v * f.beta[o + q]!)));
    return `${e(0).toFixed(2)}/${e(f.k).toFixed(2)}`;
  };
  console.log("s/c (공통 배율 모형) 초반 · 중반 · 끝");
  for (const R of [1600, 2000, 2400, 2800]) {
    const q = (R - 2200) / 400;
    const at = (a: number, b: number) => sc(full[4]!, [1, q, q * q, a, b]);
    console.log(
      `  ${R}: ${at(0, 0)} · ${at(1, 0)} · ${at(0, 1)}   (단계 없음 ${sc(full[1]!, [1, q, q * q])})`,
    );
  }

  // 수 번호 곡선의 모양과, 수 번호 구간마다 따로 맞춘 값(레이팅 곡선 위의 배율)과의 차이.
  for (const q of [6, 7]) {
    const b = full[q]!.beta;
    const k = full[q]!.k;
    console.log(
      `${MODELS[q]!.name}: 계수 s ${Array.from(b.slice(3, k), (v) => v.toFixed(3)).join(" ")} · c ${Array.from(b.slice(k + 3), (v) => v.toFixed(3)).join(" ")}`,
    );
    console.log(
      "  배율(20수 = 1) " +
        [5, 10, 15, 20, 30, 40, 60, 90]
          .map((p) => {
            const L = Math.log(p / 20);
            const z = (o: number) => Math.exp(L * b[o + 3]! + (k > 4 ? L * L * b[o + 4]! : 0));
            return `${p}수 ${z(0).toFixed(2)}/${z(k).toFixed(2)}`;
          })
          .join(" · "),
    );
  }
  const bins = [5, 8, 12, 17, 23, 30, 40, 55, 225];
  const D = { k: 3, X: design(d, MODELS[1]!).X };
  const at = (f: Fitted, o: number) => Math.exp(f.beta[o]! - full[1]!.beta[o]!);
  console.log(
    "  구간마다 따로 " +
      range(bins.length - 1)
        .map((p) => {
          const use = (i: number) => d.ply[i]! >= bins[p]! && d.ply[i]! < bins[p + 1]!;
          const f = fit(d, MODELS[1]!, D, use);
          let n = 0;
          for (let i = 0; i < d.n; i++) if (use(i)) n++;
          return `${bins[p]}~${bins[p + 1]! - 1}수 ${at(f, 0).toFixed(2)}/${at(f, 3).toFixed(2)}(${n})`;
        })
        .join(" · "),
  );

  // 봇이 쓰는 곡선: 시야 처리한 후보로 맞춘 «레이팅 + 수 번호» 모형.
  if (vision && opt("out", "")) {
    const { beta, k } = full[6]!;
    const part = (o: number) => ({
      rating: Array.from(beta.slice(o, o + 3), (v) => Number(v.toFixed(3))),
      ply: Array.from(beta.slice(o + 3, o + 5), (v) => Number(v.toFixed(3))),
    });
    const out = {
      form: "ln y = r0 + r1·x + r2·x² + p0·L + p1·L², x = (레이팅 − 2200) / 400, L = ln(판 위 돌 수 / 20), 돌 수는 5~60 으로 묶음",
      source:
        "scripts/b1h/phase-compare.ts — human-stats.json 과 같은 기보 · 채점, 승패 수순이 붙은 후보는 뺌",
      positions: d.n,
      s: part(0),
      c: part(k),
      /** 수 번호를 넣지 않은 같은 자료의 맞춤 — B2 의 «곡선 끈 봇» 대조군. */
      flat: {
        s: Array.from(full[1]!.beta.slice(0, 3), (v) => Number(v.toFixed(3))),
        c: Array.from(full[1]!.beta.slice(3, 6), (v) => Number(v.toFixed(3))),
      },
    };
    writeFileSync(resolve(opt("out", "")), JSON.stringify(out, null, 2) + "\n");
  }

  // 단계마다 실제와 모형의 최선 비율 · 큰 실수 비율 · 레이팅 환산
  const NB = EDGES.length - 1;
  const H: number = LOSS_EDGES.length;
  const cell = () => range(3).map(() => range(NB).map(() => new Float64Array(H)));
  const actual = cell();
  const centers = range(NB).map(() => [0, 0]);
  const models = [1, 4, 6, 7].map((q) => ({ q, h: cell(), loss: [0, 0, 0] }));
  const n = [0, 0, 0];
  const loss = [0, 0, 0];
  const w = new Float64Array(NBEST);
  for (let i = 0; i < d.n; i++) {
    const p = d.phase[i]!;
    const b = bandOf(d.rating[i]!, EDGES);
    const own = d.delta[i * NBEST + d.chosen[i]!]!;
    n[p]!++;
    loss[p]! += own;
    actual[p]![b]![lossBin(own)]!++;
    centers[b]![0]! += d.rating[i]!;
    centers[b]![1]!++;
    for (const m of models) {
      const f = full[m.q]!;
      const s = Math.exp(lin(f.X, i, f.k, f.beta, 0));
      const c = Math.exp(lin(f.X, i, f.k, f.beta, f.k));
      let z = 0;
      for (let j = 0; j < NBEST; j++) {
        const x = d.delta[i * NBEST + j]!;
        w[j] = x !== x ? 0 : Math.exp(-Math.pow(x / s, c));
        z += w[j]!;
      }
      for (let j = 0; j < NBEST; j++) {
        if (!w[j]) continue;
        const x = d.delta[i * NBEST + j]!;
        m.h[p]![b]![lossBin(x)]! += w[j]! / z;
        m.loss[p]! += (w[j]! / z) * x;
      }
    }
  }
  const pct = (h: Float64Array[], from: number, to = H) =>
    (100 * sum(h.map((a) => sum(a.slice(from, to))))) / sum(h.map(sum));
  const C = centers.map(([a, c]) => a! / c!);
  for (let p = 0; p < 3; p++) {
    const est = estimator(lossCurve(C, actual[p]!));
    const line = (name: string, h: Float64Array[], l: number, rate: string) =>
      console.log(
        `    ${name.padEnd(8)} 최선 ${pct(h, 0, 1).toFixed(1)}% · δ≥0.5 ${pct(h, 4).toFixed(1)}% · δ≥2 ${pct(h, 7).toFixed(1)}% · 평균 손실 ${l.toFixed(3)}${rate}`,
      );
    console.log(`  ${PH[p]} 국면 ${n[p]}`);
    line("실제", actual[p]!, loss[p]! / n[p]!, "");
    models.forEach((m) =>
      line(
        ["단계 없음", "공통 배율", "수 번호", "수 번호 1차"][models.indexOf(m)]!,
        m.h[p]!,
        m.loss[p]! / n[p]!,
        ` · 레이팅대별 체감 차 ${m.h[p]!.map((h, b) => Math.round(est(h) - C[b]!)).join(" ")}`,
      ),
    );
  }
}
