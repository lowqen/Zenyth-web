/**
 * B1h 집계 2단계 — 국면 특징표(`extract.ts`)에서 레이팅대별 통계를 내 저장소에 커밋할 값 파일을 쓴다(§5 «뽑아서 쓰는 값»).
 *
 *   pnpm exec tsx scripts/b1h/stats.ts --in work/b1h/agg --rif ../renjunet_v10_20261205.rif \
 *     --whr-check work/b1h/whr-check.json --out content/bots [--blocks 50,200]
 *
 * human-stats.json     s · c, 손실 분포, 위협 놓침, 시간 등급, 방법 검증, 깊이 점검, 흑 이점, 타라구치 교환
 * human-openings.json  레이팅대별 오프닝 수순 빈도(대칭을 합친 수순 나무)
 * 둘 다 파생 통계다 — 판 id · 선수 · 개별 기보는 담지 않는다. 판 단위 통계(흑 이점 · 타라구치 · 오프닝)는 `game-stats.ts`.
 */
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { format } from "prettier";
import { EV_SCALE, MATE_VALUE, mateSign } from "../../src/core/bots/values";
import { mix32, type SearchRec } from "./common";
import { FLAG, NBEST, NONE, THREAT, readFeatures } from "./features";
import { COARSE, bandLabel, bandOf, rnd, sum } from "./bands";
import { gameStats } from "./game-stats";
import { LOSS_EDGES, estimator, lossBin, lossCurve } from "./rating-from-loss";
import { fitRegan, logProb, type ChoiceSet, type ReganFit } from "./regan-fit";
import { TAU } from "./response";
import { loadRif } from "./rif-load";

const args = process.argv.slice(2);
const opt = (k: string, d: string): string => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const inDir = resolve(opt("in", "work/b1h/agg"));
const rifPath = resolve(opt("rif", "../renjunet_v10_20261205.rif"));
const whrCheck = JSON.parse(
  readFileSync(resolve(opt("whr-check", "work/b1h/whr-check.json")), "utf8"),
);
const outDir = resolve(opt("out", "content/bots"));
mkdirSync(outDir, { recursive: true });

// ── 설정
const CLAMP = 1000;
/** 결판난 국면: 승률 95%(§5). */
const DECIDED = Math.log(19) * EV_SCALE;
/** 둘 만한 수가 하나뿐: 두 번째 후보의 손실이 이 이상. */
const FORCED = 2;
/** 레이팅 불확도(1σ)가 이 이하인 선수의 수만. */
const MAX_SIGMA = 80;
const EDGES = [
  0, 1500, 1600, 1700, 1800, 1900, 2000, 2100, 2200, 2300, 2400, 2500, 2600, 2700, 2800, 9999,
];
const NB = EDGES.length - 1;
const CB = COARSE.length - 1;
const FOLDS = 5;
/** 이보다 낮은 값은 지는 수순(−M)이다. */
const LOST = -15_000;

const t0 = Date.now();
const F = readFeatures(inDir);
const { pos: P, games: G } = F;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const black = (i: number) => P.ply[i]! % 2 === 0;
const ratingAt = (i: number) => (black(i) ? G.rb : G.rw)[P.game[i]!]!;
const sigmaAt = (i: number) => (black(i) ? G.sb : G.sw)[P.game[i]!]!;
const playerAt = (i: number) => (black(i) ? G.black : G.white)[P.game[i]!]!;
const coarseAt = (i: number) => bandOf(ratingAt(i), COARSE);

// ── 1. 둔 수의 손실. 후보 밖의 수는 둔 뒤 국면(후보 1)으로 쟀는데, 두 방법의 눈금 차이를 보정 표본(CAL)으로 잰다.
let calN = 0;
let calSum = 0;
for (let i = 0; i < F.nPos; i++) {
  if (P.pi[i]! < 0 || P.ch[i] === NONE) continue;
  const a = P.v[i * NBEST + P.pi[i]!]!;
  const b = P.ch[i]!;
  if (Math.abs(a) >= CLAMP || Math.abs(b) >= CLAMP) continue;
  calN++;
  calSum += a - b;
}
const childOffset = calSum / calN;

const best = new Float32Array(F.nPos).fill(NaN);
const loss = new Float32Array(F.nPos).fill(NaN);
for (let i = 0; i < F.nPos; i++) {
  const n = P.nc[i]!;
  if (n === 0) {
    // 1차에서 결판난 국면 — 다음 국면의 1차 값으로 둔 수를 잰다(놓침 판정에만 쓴다).
    best[i] = clamp(P.q[i]!);
    if (P.flags[i]! & FLAG.ownFive) loss[i] = 0;
    else if (i + 1 < F.nPos && P.game[i + 1] === P.game[i])
      loss[i] = Math.max(0, best[i]! + clamp(P.q[i + 1]!)) / EV_SCALE;
    continue;
  }
  let m = -Infinity;
  for (let j = 0; j < n; j++) m = Math.max(m, clamp(P.v[i * NBEST + j]!));
  best[i] = m;
  const ch = P.ch[i]!;
  const v =
    P.pi[i]! >= 0
      ? clamp(P.v[i * NBEST + P.pi[i]!]!)
      : ch === NONE
        ? NaN
        : clamp(Math.abs(ch) >= CLAMP ? ch : ch + childOffset);
  loss[i] = Math.max(0, m - v) / EV_SCALE;
}

// ── 2. 분석할 국면: 본 채점 · 결판 전 · 외길 아님 · 레이팅이 또렷한 선수
const excluded = { decided: 0, forced: 0, sigma: 0, noValue: 0 };
const sel: number[] = [];
for (let i = 0; i < F.nPos; i++) {
  const n = P.nc[i]!;
  if (n === 0 || Math.abs(best[i]!) >= DECIDED) {
    excluded.decided++;
    continue;
  }
  // 위 두 값만 본다(예전에는 국면마다 배열을 만들어 정렬했다 — 300만 번). 값은 정수(Int16)라 정렬과 같다.
  let top = -Infinity;
  let second = -Infinity;
  for (let j = 0; j < n; j++) {
    const x = clamp(P.v[i * NBEST + j]!);
    if (x > top) {
      second = top;
      top = x;
    } else if (x > second) second = x;
  }
  if (n < 2 || (top - second) / EV_SCALE >= FORCED) excluded.forced++;
  else if (sigmaAt(i) > MAX_SIGMA) excluded.sigma++;
  else if (Number.isNaN(loss[i]!)) excluded.noValue++;
  else sel.push(i);
}
const S = Int32Array.from(sel);
const band = Uint8Array.from(S, (i) => bandOf(ratingAt(i), EDGES));
const fold = (pl: number) => mix32(pl, 77) % FOLDS;

// 선택 모형 자료 — 후보 안에 둔 수만.
const setPos = S.filter((i) => P.pi[i]! >= 0);
const set: ChoiceSet = {
  n: setPos.length,
  m: NBEST,
  delta: new Float32Array(setPos.length * NBEST).fill(NaN),
  chosen: Uint8Array.from(setPos, (i) => P.pi[i]!),
  cluster: Int32Array.from(setPos, playerAt),
};
setPos.forEach((i, x) => {
  for (let j = 0; j < P.nc[i]!; j++)
    set.delta[x * NBEST + j] = (best[i]! - clamp(P.v[i * NBEST + j]!)) / EV_SCALE;
});
const setBand = Uint8Array.from(setPos, (i) => bandOf(ratingAt(i), EDGES));
const setCoarse = Uint8Array.from(setPos, coarseAt);
const rowsWhere = (f: (x: number) => boolean) => {
  const out: number[] = [];
  for (let x = 0; x < set.n; x++) if (f(x)) out.push(x);
  return Int32Array.from(out);
};
const fitOut = (f: ReganFit) => ({
  s: rnd(f.s, 4),
  c: rnd(f.c, 4),
  seLnS: rnd(f.seLnS, 4),
  seLnC: rnd(f.seLnC, 4),
  n: f.n,
  ll: rnd(f.ll, 4),
  ...(f.converged ? {} : { converged: false }),
});
const byBand = range(NB).map((b) => rowsWhere((x) => setBand[x] === b));
const fits = byBand.map((rows) => fitRegan(set, { rows }));

/** 맞춘 모형이 후보 안에서 낼 1순위 비율 · 평균 손실 · 큰 실수 비율 — 실제와 견준다. */
function predicted(rows: Int32Array, f: ReganFit) {
  const model = { top: 0, loss: 0, big: 0 };
  const actual = { top: 0, loss: 0, big: 0 };
  const add = (o: typeof model, d: number, p: number) => {
    if (d === 0) o.top += p;
    o.loss += p * d;
    if (d >= TAU) o.big += p;
  };
  const w = new Float64Array(NBEST);
  for (const x of rows) {
    let z = 0;
    for (let j = 0; j < NBEST; j++) {
      const d = set.delta[x * NBEST + j]!;
      w[j] = Number.isNaN(d) ? 0 : Math.exp(-Math.pow(d / f.s, f.c));
      z += w[j]!;
    }
    for (let j = 0; j < NBEST; j++) {
      const d = set.delta[x * NBEST + j]!;
      if (Number.isNaN(d)) continue;
      add(model, d, w[j]! / z);
      if (j === set.chosen[x]) add(actual, d, 1);
    }
  }
  const out = (q: typeof model) => ({
    best: rnd(q.top / rows.length),
    meanLoss: rnd(q.loss / rows.length),
    lossOverTau: rnd(q.big / rows.length),
  });
  return { actual: out(actual), model: out(model) };
}

// ── 3. 레이팅대별 손실 분포
const rowsOfBand = range(NB).map((b) => S.filter((_, r) => band[r] === b));
const avgRating = rowsOfBand.map((r) => r.reduce((s, i) => s + ratingAt(i), 0) / r.length);
const histOf = (rows: ArrayLike<number>) => {
  const h = new Array<number>(LOSS_EDGES.length).fill(0);
  for (let r = 0; r < rows.length; r++) h[lossBin(loss[rows[r]!]!)]!++;
  return h;
};
const meanLossOf = (rows: Int32Array) => rows.reduce((s, i) => s + loss[i]!, 0) / rows.length;
const hist = rowsOfBand.map(histOf);
const bands = rowsOfBand.map((rows, b) => {
  const out = rows.filter((i) => P.pi[i]! < 0);
  return {
    ...bandLabel(b, EDGES),
    rating: Math.round(avgRating[b]!),
    positions: rows.length,
    players: new Set(rows.map(playerAt)).size,
    regan: fitOut(fits[b]!),
    check: predicted(byBand[b]!, fits[b]!),
    /** 기준 엔진의 여섯 후보 밖에 둔 비율과 그때의 평균 손실. */
    outside: { rate: rnd(out.length / rows.length), meanLoss: rnd(meanLossOf(out)) },
    meanLoss: rnd(meanLossOf(rows)),
    lossHist: hist[b]!.map((x) => rnd(x / rows.length, 4)),
    /** 초반(5~14수) · 중반(15~29수) · 끝(30수~)의 구간별 수 — B2 가 봇의 단계별 손실을 사람 레이팅으로 바꾸는 데 쓴다. */
    phaseHist: range(3).map((h) =>
      histOf(rows.filter((i) => (P.ply[i]! < 15 ? 0 : P.ply[i]! < 30 ? 1 : 2) === h)),
    ),
  };
});

/** 레이팅 → ln y 의 2차 곡선(가중 최소제곱) — 봇 시작값(§3.5). */
function curve(y: number[], se: number[]) {
  const X = avgRating.map((r) => {
    const x = (r - 2200) / 400;
    return [1, x, x * x];
  });
  const W = se.map((e) => 1 / (e * e + 0.02 ** 2));
  const A = range(3).map((r) => range(3).map((c) => sum(X.map((x, i) => W[i]! * x[r]! * x[c]!))));
  const B = range(3).map((r) => sum(X.map((x, i) => W[i]! * x[r]! * y[i]!)));
  for (let k = 0; k < 3; k++)
    for (let r = 0; r < 3; r++) {
      if (r === k) continue;
      const q = A[r]![k]! / A[k]![k]!;
      for (let c = 0; c < 3; c++) A[r]![c]! -= q * A[k]![c]!;
      B[r]! -= q * B[k]!;
    }
  const k = B.map((v, r) => v / A[r]![r]!);
  const res = X.map((x, i) => y[i]! - sum(x.map((v, r) => v * k[r]!)));
  return {
    coef: k.map((v) => rnd(v, 4)),
    rmse: rnd(Math.sqrt(sum(res.map((e) => e * e)) / y.length)),
  };
}
const curveOf = (k: "s" | "c", se: "seLnS" | "seLnC") =>
  curve(
    fits.map((f) => Math.log(f[k])),
    fits.map((f) => f[se]),
  );
const reganCurve = {
  form: "ln y = k0 + k1·x + k2·x², x = (레이팅 − 2200) / 400",
  s: curveOf("s", "seLnS"),
  c: curveOf("c", "seLnC"),
};

// ── 4. 국면 단계 · 떼어 둔 로그우도(선수 묶음)
const PHASES = [
  { name: "opening", from: 5, to: 15 },
  { name: "middle", from: 15, to: 30 },
  { name: "late", from: 30, to: 225 },
];
const setPhase = Uint8Array.from(setPos, (i) => (P.ply[i]! < 15 ? 0 : P.ply[i]! < 30 ? 1 : 2));
const phases = PHASES.map((p, h) => ({
  ...p,
  bands: range(CB).map((cb) => ({
    ...bandLabel(cb, COARSE),
    ...fitOut(fitRegan(set, { rows: rowsWhere((x) => setPhase[x] === h && setCoarse[x] === cb) })),
  })),
}));
const held = { uniform: 0, global: 0, band: 0, coarseBandPhase: 0 };
for (let k = 0; k < FOLDS; k++) {
  const tr = (x: number) => fold(set.cluster[x]!) !== k;
  const g = fitRegan(set, { rows: rowsWhere(tr) });
  const fb = range(NB).map((b) =>
    fitRegan(set, { rows: rowsWhere((x) => setBand[x] === b && tr(x)), start: g }),
  );
  const fp = range(CB).map((cb) =>
    PHASES.map((_, h) =>
      fitRegan(set, {
        rows: rowsWhere((x) => setCoarse[x] === cb && setPhase[x] === h && tr(x)),
        start: g,
      }),
    ),
  );
  for (let x = 0; x < set.n; x++) {
    if (tr(x)) continue;
    const at = x * NBEST;
    const ll = (f: ReganFit) => logProb(set.delta, at, NBEST, set.chosen[x]!, f.s, f.c);
    held.uniform -= Math.log(P.nc[setPos[x]!]!);
    held.global += ll(g);
    held.band += ll(fb[setBand[x]!]!);
    held.coarseBandPhase += ll(fp[setCoarse[x]!]![setPhase[x]!]!);
  }
}
const heldOut = {
  folds: FOLDS,
  n: set.n,
  llPerMove: Object.fromEntries(Object.entries(held).map(([k, v]) => [k, rnd(v / set.n, 4)])),
};

// ── 5. 방법 검증: 떼어 둔 선수의 50판 묶음을 손실 분포만으로 추정해 WHR 과 견준다(§5 4번).
const BLOCKS = opt("blocks", "50,200").split(",").map(Number);
interface Block {
  size: number;
  pl: number;
  R: number;
  pos: number[];
}
// 국면 번호 → 맞춤 자료의 줄(없으면 −1). 예전의 Map(약 110만 항목)보다 메모리가 훨씬 작다.
const rowOfPos = new Int32Array(F.nPos).fill(-1);
setPos.forEach((i, x) => (rowOfPos[i] = x));
const perPlayer = new Map<number, number[]>();
for (const i of S) {
  const q = perPlayer.get(playerAt(i));
  if (q) q.push(i);
  else perPlayer.set(playerAt(i), [i]);
}
const blocks: Block[] = [];
for (const [pl, rows] of perPlayer) {
  rows.sort((a, b) => G.day[P.game[a]!]! - G.day[P.game[b]!]! || a - b);
  for (const size of BLOCKS) {
    let cur: number[] = [];
    let gs = new Set<number>();
    const close = () => {
      if (gs.size === size)
        blocks.push({ size, pl, R: sum(cur.map(ratingAt)) / cur.length, pos: cur });
      cur = [];
      gs = new Set();
    };
    for (const i of rows) {
      if (gs.size === size && !gs.has(P.game[i]!)) close();
      gs.add(P.game[i]!);
      cur.push(i);
    }
    close();
  }
}
interface Est {
  size: number;
  pl: number;
  R: number;
  loss: number;
  regan: number;
}
const est: Est[] = [];
for (let k = 0; k < FOLDS; k++) {
  const tr = S.filter((i) => fold(playerAt(i)) !== k);
  const fromLoss = estimator(
    lossCurve(
      avgRating,
      range(NB).map((b) => histOf(tr.filter((i) => bandOf(ratingAt(i), EDGES) === b))),
    ),
  );
  const fb = range(NB).map((b) =>
    fitRegan(set, {
      rows: rowsWhere((x) => setBand[x] === b && fold(set.cluster[x]!) !== k),
      start: fits[b]!,
    }),
  );
  for (const bl of blocks) {
    if (fold(bl.pl) !== k) continue;
    const xs = bl.pos.map((i) => rowOfPos[i]!).filter((x) => x >= 0);
    const ll = fb.map((f) =>
      sum(xs.map((x) => logProb(set.delta, x * NBEST, NBEST, set.chosen[x]!, f.s, f.c))),
    );
    // 꼭대기 근처를 포물선으로 이어 구간 사이 값을 얻는다.
    const t = Math.min(NB - 2, Math.max(1, ll.indexOf(Math.max(...ll))));
    const [x0, x1, x2] = [avgRating[t - 1]!, avgRating[t]!, avgRating[t + 1]!];
    const d1 = (ll[t]! - ll[t - 1]!) / (x1 - x0);
    const d2 = (ll[t + 1]! - ll[t]!) / (x2 - x1);
    const q = (d2 - d1) / (x2 - x0);
    const v = q < 0 ? (x0 + x1) / 2 - d1 / (2 * q) : d1 + d2 > 0 ? x2 : x0;
    est.push({
      size: bl.size,
      pl: bl.pl,
      R: bl.R,
      loss: fromLoss(histOf(bl.pos)),
      regan: Math.max(1000, Math.min(3200, v)),
    });
  }
}
function quality(e: Est[], key: "loss" | "regan") {
  const n = e.length;
  const d = e.map((x) => x[key] - x.R);
  const mx = sum(e.map((x) => x.R)) / n;
  const my = sum(e.map((x) => x[key])) / n;
  const sxx = sum(e.map((x) => (x.R - mx) ** 2));
  const syy = sum(e.map((x) => (x[key] - my) ** 2));
  const sxy = sum(e.map((x) => (x.R - mx) * (x[key] - my)));
  return {
    bias: Math.round(sum(d) / n),
    rmse: Math.round(Math.sqrt(sum(d.map((x) => x * x)) / n)),
    correlation: rnd(sxy / Math.sqrt(sxx * syy)),
  };
}
const validation = {
  method: `선수 ${FOLDS}묶음 교차 검증. 떼어 둔 선수의 ${BLOCKS.join(" · ")}판 묶음마다 손실 분포(또는 s · c 우도)를 나머지 선수로 만든 레이팅대별 값에 맞춰 레이팅을 추정하고 WHR 평균과 견줌`,
  blocks: BLOCKS.map((size) => {
    const all = est.filter((x) => x.size === size);
    return {
      games: size,
      n: all.length,
      players: new Set(all.map((e) => e.pl)).size,
      positionsPerBlock: Math.round(
        sum(blocks.filter((x) => x.size === size).map((x) => x.pos.length)) / all.length,
      ),
      lossDistribution: quality(all, "loss"),
      regan: quality(all, "regan"),
      byRating: range(CB).map((cb) => {
        const e = all.filter((x) => bandOf(x.R, COARSE) === cb);
        return {
          ...bandLabel(cb, COARSE),
          n: e.length,
          ...(e.length >= 20 ? { lossDistribution: quality(e, "loss") } : {}),
        };
      }),
    };
  }),
};

// ── 6. 위협 놓침(§5 «놓침의 정의»)
const CLS = ["four", "openThree", "splitThree"] as const;
type Kind = "answered" | "counter" | "miss";
const unjudged = { n: 0 };
/** 국면 i 의 위협 종류와 응수. 기회로 세지 않으면 null. */
function respond(i: number): { c: number; kind: Kind } | null {
  if (sigmaAt(i) > MAX_SIGMA) return null;
  const fl = P.flags[i]!;
  const c = P.threat[i]! - 1;
  // 이미 진 국면(막을 자리가 금수인 4 는 엔진이 -M0 으로 알려 준다) · 열린 4 · 상대가 내 줄을 막은 수(봇은 여기서 실수하지 않는다)는 기회로 세지 않는다.
  if (c < 0 || best[i]! <= -DECIDED) return null;
  if (fl & (FLAG.openFour | FLAG.blockedMe)) return null;
  if (c === THREAT.four - 1)
    return { c, kind: fl & (FLAG.neutral | FLAG.ownFive) ? "answered" : "miss" };
  if (fl & FLAG.neutral) return { c, kind: "answered" };
  if (fl & (FLAG.ownFive | FLAG.ownFour)) return { c, kind: "counter" };
  if (Number.isNaN(loss[i]!)) {
    unjudged.n++;
    return null;
  }
  return { c, kind: loss[i]! < TAU ? "counter" : "miss" };
}
// 배율은 같은 레이팅대끼리만 견준 Mantel-Haenszel 비로 낸다.
const FACTORS = [
  ["diagonal", FLAG.diagonal],
  ["multi", FLAG.multi],
  ["near", FLAG.near],
] as const;
const tb = CLS.map(() => range(NB).map(() => ({ n: 0, answered: 0, counter: 0, miss: 0 })));
const mh = range(3).map(() => FACTORS.map(() => range(NB).map(() => [0, 0, 0, 0])));
for (let i = 0; i < F.nPos; i++) {
  const r = respond(i);
  if (!r) continue;
  const b = bandOf(ratingAt(i), EDGES);
  const t = tb[r.c]![b]!;
  t.n++;
  t[r.kind]++;
  FACTORS.forEach(([, bit], f) => {
    const q = mh[r.c]![f]![b]!;
    const at = P.flags[i]! & bit ? 0 : 2;
    q[at]!++;
    if (r.kind === "miss") q[at + 1]!++;
  });
}
function mhRatio(q: number[][]) {
  let a = 0;
  let b = 0;
  let v = 0;
  for (const [n1, m1, n0, m0] of q as [number, number, number, number][]) {
    if (!n1 || !n0) continue;
    const n = n1 + n0;
    a += (m1 * n0) / n;
    b += (m0 * n1) / n;
    v += ((m1 + m0) * n1 * n0 - m1 * m0 * n) / (n * n);
  }
  const r = a / b;
  const se = Math.sqrt(v / (a * b));
  return {
    ratio: rnd(r, 2),
    ci95: [rnd(r * Math.exp(-1.96 * se), 2), rnd(r * Math.exp(1.96 * se), 2)],
    misses: sum(q.map((x) => x[1]! + x[3]!)),
  };
}

// 간접 위협: 상대의 마지막 수에 모양 위협이 없는데, 여섯 후보의 꼴찌가 이미 지는 수(−M)인 국면 — 버티는 수가 다섯 개
// 이하라는 뜻이다. 지는 수를 두면 놓침. 길이는 후보 중 가장 짧은 지는 수순에서 공격하는 쪽의 수로 센다.
const LENGTHS = [
  { name: "short", from: 1, to: 5 },
  { name: "medium", from: 5, to: 9 },
  { name: "long", from: 9, to: null },
] as const;
const hidden = LENGTHS.map(() => range(NB).map(() => ({ n: 0, miss: 0 })));
for (let i = 0; i < F.nPos; i++) {
  if (P.nc[i]! < 2 || P.threat[i] !== THREAT.none || sigmaAt(i) > MAX_SIGMA) continue;
  if (best[i]! <= -DECIDED || best[i]! >= DECIDED) continue;
  let worst = 0;
  for (let j = 0; j < P.nc[i]!; j++) worst = Math.min(worst, P.v[i * NBEST + j]!);
  if (worst > LOST) continue;
  const moves = Math.ceil((worst + MATE_VALUE) / 20);
  const t =
    hidden[LENGTHS.findIndex((l) => l.to === null || moves < l.to)]![bandOf(ratingAt(i), EDGES)]!;
  t.n++;
  if ((P.pi[i]! >= 0 ? P.v[i * NBEST + P.pi[i]!]! : P.ch[i]!) <= LOST) t.miss++;
}
const threats = {
  definition: {
    tau: TAU,
    miss: "위협을 모양으로 풀지 않았고, 자기 4 · 5 도 아니며, 손실 δ ≥ tau. 4 는 막지도 5 를 만들지도 않은 수",
    counter: "풀지 않았지만 자기 4 · 5 이거나 δ < tau",
    excluded:
      "이미 진 국면(승률 5% 이하, 막을 자리가 금수인 4 포함) · 열린 4 를 맞음 · 상대의 마지막 수가 내 3 · 4 를 막은 돌",
    hidden:
      "상대의 마지막 수에 모양 위협이 없고 결판 전인데, 기준 엔진의 여섯 후보 안에 지는 수(−M)가 있는 국면. 지는 수를 두면 놓침. 길이는 가장 짧은 지는 수순에서 공격하는 쪽의 수(short 1~4 · medium 5~8 · long 9 이상)",
  },
  byClass: Object.fromEntries(
    CLS.map((name, c) => [
      name,
      tb[c]!.map((t, b) => ({
        ...bandLabel(b, EDGES),
        n: t.n,
        missRate: rnd(t.miss / t.n, 5),
        se: rnd(Math.sqrt((t.miss * (t.n - t.miss)) / t.n) / t.n, 5),
        counterRate: rnd(t.counter / t.n, 4),
      })),
    ]),
  ),
  factors: Object.fromEntries(
    CLS.map((name, c) => [
      name,
      Object.fromEntries(FACTORS.map(([f], k) => [f, mhRatio(mh[c]![k]!)])),
    ]),
  ),
  hidden: Object.fromEntries(
    LENGTHS.map(({ name }, l) => [
      name,
      hidden[l]!.map((t, b) => ({
        ...bandLabel(b, EDGES),
        n: t.n,
        missRate: rnd(t.miss / t.n, 4),
      })),
    ]),
  ),
};

// ── 7. 시간 등급: 대회마다 수당 분의 중앙값, 판 수로 세 등분
const perT = new Map<number, number[]>();
for (let k = 0; k < F.nGames; k++) {
  const m = G.minPerMove[k]!;
  if (m < 0 || G.len[k]! < 15) continue;
  const q = perT.get(G.tournament[k]!);
  if (q) q.push(m);
  else perT.set(G.tournament[k]!, [m]);
}
const tMed = new Map<number, number>();
const sized: [number, number][] = [];
for (const [t, a] of perT) {
  if (a.length < 5) continue;
  const m = a.sort((x, y) => x - y)[a.length >> 1]!;
  tMed.set(t, m);
  sized.push([m, a.length]);
}
sized.sort((a, b) => a[0] - b[0]);
const total = sum(sized.map((x) => x[1]));
const cuts: number[] = [];
let acc = 0;
for (const [m, n] of sized) {
  acc += n;
  if (cuts.length < 2 && acc >= ((cuts.length + 1) * total) / 3) cuts.push(m);
}
const TIME = ["fast", "normal", "slow"] as const;
const timeOf = (i: number) => {
  const m = tMed.get(G.tournament[P.game[i]!]!);
  return m === undefined ? -1 : m < cuts[0]! ? 0 : m < cuts[1]! ? 1 : 2;
};
// 같은 100점 구간 안에서 등급마다 손실 분포로 레이팅을 추정해 장고와의 차를 낸다. 오차는 선수 부트스트랩.
const fullEst = estimator(lossCurve(avgRating, hist));
// 열쇠는 `레이팅대 × 3 + 시간 등급`(예전의 `"대:시간"` 문자열과 같은 칸, 넣는 순서도 같다).
const timeCounts = new Map<number, Map<number, Float64Array>>();
S.forEach((i, r) => {
  const t = timeOf(i);
  if (t < 0) return;
  let q = timeCounts.get(playerAt(i));
  if (!q) timeCounts.set(playerAt(i), (q = new Map()));
  const key = band[r]! * 3 + t;
  let h = q.get(key);
  if (!h) q.set(key, (h = new Float64Array(LOSS_EDGES.length)));
  h[lossBin(loss[i]!)]!++;
});
function timeShift(list: Map<number, Float64Array>[]): number[] {
  const tot = new Map<number, Float64Array>();
  for (const q of list)
    for (const [k, h] of q) {
      let a = tot.get(k);
      if (!a) tot.set(k, (a = new Float64Array(LOSS_EDGES.length)));
      for (let b = 0; b < h.length; b++) a[b]! += h[b]!;
    }
  return [0, 1].map((t) => {
    let w = 0;
    let s = 0;
    for (let b = 0; b < NB; b++) {
      const x = tot.get(b * 3 + t);
      const y = tot.get(b * 3 + 2);
      if (!x || !y) continue;
      const n = 1 / (1 / sum(x) + 1 / sum(y));
      if (n < 300) continue;
      w += n;
      s += n * (fullEst(x) - fullEst(y));
    }
    return s / w;
  });
}
const timePlayers = [...timeCounts.values()];
const shift = timeShift(timePlayers);
const boots = range(200).map((r) =>
  timeShift(
    timePlayers.map((_, j) => timePlayers[mix32(r * 100003 + j, 991) % timePlayers.length]!),
  ),
);
const threeMiss = TIME.map(() => ({ n: 0, miss: 0 }));
for (let i = 0; i < F.nPos; i++) {
  const t = P.threat[i] === THREAT.openThree ? timeOf(i) : -1;
  const r = t < 0 ? null : respond(i);
  if (!r) continue;
  threeMiss[t]!.n++;
  if (r.kind === "miss") threeMiss[t]!.miss++;
}
const timeControl = {
  unit: "대회마다 (흑 + 백 시간) / 수의 중앙값(분)",
  tournaments: tMed.size,
  cutsMinPerMove: cuts.map((c) => rnd(c, 2)),
  /** 같은 레이팅대에서 손실 분포가 장고(slow)보다 몇 점 낮거나 높은 레이팅처럼 보이는가. */
  vsSlowRating: [0, 1].map((t) => {
    const b = boots.map((x) => x[t]!).sort((x, y) => x - y);
    return {
      grade: TIME[t]!,
      shift: Math.round(shift[t]!),
      ci95: [Math.round(b[4]!), Math.round(b[195]!)],
    };
  }),
  openThreeMiss: TIME.map((grade, t) => ({
    grade,
    n: threeMiss[t]!.n,
    missRate: rnd(threeMiss[t]!.miss / threeMiss[t]!.n, 5),
  })),
  regan: TIME.map((grade, t) => ({
    grade,
    bands: range(CB).map((cb) => ({
      ...bandLabel(cb, COARSE),
      ...fitOut(
        fitRegan(set, {
          rows: rowsWhere((x) => setCoarse[x] === cb && timeOf(setPos[x]!) === t),
        }),
      ),
    })),
  })),
};

// ── 8. 깊이 점검 요약(`depth-bias.ts` 의 치우침 없는 부분집합)
const depthAcc = range(2).map(() => range(NB).map(() => ({ n: 0, lo: 0, hi: 0, lb: 0, hb: 0 })));
const noise: number[] = [];
const val = (c: SearchRec["c"][number]) =>
  clamp(c[2] !== null ? mateSign(c[2]) * CLAMP : (c[1] ?? 0));
for await (const line of createInterface({
  input: createReadStream(join(inDir, "samples.jsonl")),
})) {
  const r = JSON.parse(line) as {
    k: number;
    i: number;
    m: number;
    f: SearchRec;
    s?: SearchRec;
    dp?: SearchRec;
  };
  const isBlack = r.i % 2 === 0;
  if ((isBlack ? G.sb : G.sw)[r.k]! > MAX_SIGMA || r.f.c.length < 2) continue;
  const vf = r.f.c.map(val);
  const bf = Math.max(...vf);
  const jf = r.f.c.findIndex((c) => c[0] === r.m);
  if (Math.abs(bf) >= DECIDED) continue;
  [r.s, r.dp].forEach((d, t) => {
    if (!d || d.c.length < 2) return;
    const vd = d.c.map(val);
    const bd = Math.max(...vd);
    if (t === 1)
      for (let j = 0; j < vf.length; j++) {
        const q = d.c.findIndex((c) => c[0] === r.f.c[j]![0]);
        if (q >= 0 && Math.abs(vf[j]!) < CLAMP && Math.abs(vd[q]!) < CLAMP)
          noise.push((bf - vf[j]! - bd + vd[q]!) / EV_SCALE);
      }
    const jd = d.c.findIndex((c) => c[0] === r.m);
    if (jf < 0 || jd < 0) return;
    const q = depthAcc[t]![bandOf((isBlack ? G.rb : G.rw)[r.k]!, EDGES)]!;
    const lo = (bf - vf[jf]!) / EV_SCALE;
    const hi = (bd - vd[jd]!) / EV_SCALE;
    q.n++;
    q.lo += lo;
    q.hi += hi;
    if (lo >= 1.5) q.lb++;
    if (hi >= 1.5) q.hb++;
  });
}
const nm = sum(noise) / noise.length;
const depthCheck = {
  note: "같은 국면을 더 깊게 다시 잰 값. 둔 수가 두 후보 목록에 다 있는 국면만 세고, 값은 [본 채점, 깊은 탐색] 순서",
  /** 300만과 1200만 노드 사이 후보 손실 δ 차이의 표준편차(로짓). */
  noiseSd: rnd(Math.sqrt(sum(noise.map((x) => (x - nm) ** 2)) / noise.length)),
  deeper: [6_000_000, 12_000_000].map((nodes, t) => ({
    nodes,
    bands: depthAcc[t]!.map((q, b) => ({
      ...bandLabel(b, EDGES),
      n: q.n,
      meanLoss: [rnd(q.lo / q.n), rnd(q.hi / q.n)],
      lossOver1_5: [rnd(q.lb / q.n), rnd(q.hb / q.n)],
    })),
  })),
};

// ── 9. 판 단위 통계(흑 이점 · 타라구치 · 오프닝)
const rif = await loadRif(rifPath, { extras: true, sha: true });
if (rif.sha256 !== F.rif.sha256) throw new Error("rif 가 특징표를 만든 파일과 달라요");
const gs = gameStats(F, rif, best);

const source = {
  rif: F.rif,
  credit: "RenjuNet 공개 기보에서 계산한 파생 통계(사용 허락 2026-12-06)",
  created: new Date().toISOString().slice(0, 10),
};
const stats = {
  version: 1,
  source: {
    ...source,
    whr: {
      tool: "wind23/whr_renju",
      w2: whrCheck.whr_renju.w2,
      players: whrCheck.players,
      games: whrCheck.games,
      officialAsOf: whrCheck.official.asof,
      officialMatch: `${whrCheck.official.rating_equal}/${whrCheck.official.active_rows}`,
    },
    engine: {
      sha256: F.engine,
      nodes: F.params.nodes,
      nbest: F.params.nbest,
      quickNodes: F.params.quickNodes,
      ...F.params.engine,
    },
  },
  scoring: {
    gamesScored: new Set(P.game).size,
    positionsScored: F.nPos,
    positionsUsed: S.length,
    excluded,
    rules: {
      decidedLogit: rnd(DECIDED / EV_SCALE),
      forcedSecondLoss: FORCED,
      maxSigma: MAX_SIGMA,
      clampEv: CLAMP,
      minPly: F.params.minPly,
      bookMin: F.params.bookMin,
    },
    lossUnit: `승률 로짓(ev / ${EV_SCALE})`,
    childOffset: rnd(childOffset / EV_SCALE, 4),
  },
  lossEdges: LOSS_EDGES,
  bands,
  reganCurve,
  phases,
  heldOut,
  validation,
  threats,
  timeControl,
  blackAdvantage: gs.blackAdvantage,
  taraguchi10: gs.taraguchi10,
  depthCheck,
};
writeFileSync(
  join(outDir, "human-stats.json"),
  await format(JSON.stringify(stats), { parser: "json", printWidth: 100 }),
);
writeFileSync(
  join(outDir, "human-openings.json"),
  JSON.stringify({ version: 1, source, ...gs.openings }) + "\n",
);

// ── 요약
const J = JSON.stringify;
console.log(
  `집계 ${((Date.now() - t0) / 1000).toFixed(0)}초 · 쓴 국면 ${S.length}/${F.nPos} · 뺀 것 ${J(excluded)} · ` +
    `둔 뒤 국면 눈금 차 ${rnd(childOffset / EV_SCALE)} · 놓침 판정 불가 ${unjudged.n}`,
);
console.log("레이팅 · 국면 · s · c · 1순위(실제/모형) · δ≥τ(실제/모형) · 후보 밖 · 평균 손실");
for (const b of bands)
  console.log(
    `  ${b.rating} ${b.positions} ${b.regan.s} ${b.regan.c} ${b.check.actual.best}/${b.check.model.best} ` +
      `${b.check.actual.lossOverTau}/${b.check.model.lossOverTau} ${b.outside.rate} ${b.meanLoss}`,
  );
console.log("곡선", J(reganCurve.s), J(reganCurve.c));
console.log("떼어 둔 로그우도", J(heldOut.llPerMove));
for (const v of validation.blocks) console.log("방법 검증", J(v));
for (const c of CLS)
  console.log("놓침", c, threats.byClass[c]!.map((t) => `${t.missRate}(${t.n})`).join(" "));
for (const { name } of LENGTHS)
  console.log(
    "숨은 위협",
    name,
    threats.hidden[name]!.map((t) => `${t.missRate}(${t.n})`).join(" "),
  );
console.log("놓침 배율", J(threats.factors));
console.log("시간", J({ ...timeControl, regan: undefined }));
for (const l of gs.summary) console.log(l);
console.log(
  `모두 수렴 ${fits.every((f) => f.converged) ? "O" : "X"} · 잡음 σ_δ ${depthCheck.noiseSd}`,
);
