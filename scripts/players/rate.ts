/**
 * 대회 선수 레이팅 추정(WHR 척도) — 세 근거를 한 모형으로 합친다.
 *
 *  1. 사전값: RenjuNet WHR(대회 무렵 값, 없으면 나중 값에 시간 몫 ±drift 를 더함). 기록이 없는 선수는 대회 참가자 평균 ±field.
 *  2. 수의 질: B1h 사람 곡선(`human-loss.ts`, 단계 셋)으로 손실 구간 수의 우도가 가장 큰 레이팅 R̂. 국면 선택은 B1h 와
 *     같다(첫 다섯 수 · 북 수 · 결판 · 외길 빼기). 오차와 치우침은 B1h 방법 검증(`stats.ts --blocks 5,10,50`, 떼어 둔 선수의
 *     5판 · 10판 · 50판 묶음: 국면 41 · 83 · 420, rmse 295 · 230 · 155, 치우침 −41 · −30 · −21)에 맞춘 식이다:
 *     σ² = style² + k / 국면, 치우침 = −(a + b / 국면). style 은 판을 늘려도 줄지 않는 기풍 몫이다.
 *  3. 대회 결과: Elo 로지스틱(400) 우도, 무승부 반.
 *  셋을 곱한 사후 분포를 16명 함께 최대화(뉴턴)하고, 헤세 행렬의 역으로 σ 를 낸다.
 *
 *   pnpm exec tsx scripts/players/rate.ts --games work/am15/games.jsonl --score work/am15/score/games.jsonl \
 *     --priors work/am15/priors.json --rif ../renjunet_v10_20261205.rif [--style 131 --k 2862000 --bias-a 20 --bias-b 860]
 *     [--drift 100 --field 350] [--deep]   --deep: 본 채점 대신 네 배 노드(dp) 후보로 손실을 잰다(깊이 점검)
 *
 * 선수 자료라 입력 · 출력은 work/ 에 둔다(커밋하지 않음).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ZobristScanner } from "../../src/core/rif/zobrist";
import { fromLabel, moveKey } from "../../src/core/model/move";
import { DEFAULT_PARAMS, type PosRec } from "../b1h/common";
import { gameCells, loadRif } from "../b1h/rif-load";
import { logpAt, lossBin } from "../b1h/rating-from-loss";
import { curves, human } from "../arena/human-loss";
import { PHASES, emptyHist, moveLoss, phaseOf } from "../arena/loss";
import { readLines } from "../arena/pool";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const STYLE = Number(opt("style", "131"));
const KPOS = Number(opt("k", "2862000"));
const BIAS_A = Number(opt("bias-a", "20"));
const BIAS_B = Number(opt("bias-b", "860"));
const DRIFT = Number(opt("drift", "100"));
const FIELD = Number(opt("field", "350"));
const DEEP = args.includes("--deep");

interface Game {
  id: string;
  black: string;
  white: string;
  result: "B" | "W" | "D";
  moves?: string;
  movesUnreliable?: boolean;
}
const games = readLines<Game>(resolve(opt("games")));
const scored = new Map(
  readLines<{ id: string; p: PosRec[] }>(resolve(opt("score"))).map((g) => [g.id, g.p]),
);
const priors = JSON.parse(readFileSync(resolve(opt("priors")), "utf8")) as Record<
  string,
  { at?: [number, number]; late?: [number, number] }
>;

// ── 북 수: 둔 뒤 국면이 RenjuNet 렌주 판에서 bookMin 번 이상(20수까지)이면 뺀다(plan.ts 와 같은 규칙).
const P = DEFAULT_PARAMS;
const rif = await loadRif(resolve(opt("rif", "../renjunet_v10_20261205.rif")));
const freq = new Map<number, number>();
const z = new ZobristScanner(15);
const zkey = () => z.hi * 2097152 + (z.lo >>> 11);
for (let i = 0; i < rif.games.count; i++) {
  if (rif.ruleCategories.get(rif.games.rule[i]!) !== 1) continue;
  const cells = gameCells(rif, i);
  z.reset();
  for (let p = 0; p < Math.min(cells.length, P.bookMaxPly); p++) {
    z.push(cells[p]!);
    z.canonical();
    freq.set(zkey(), (freq.get(zkey()) ?? 0) + 1);
  }
}
const firstScored = (cells: number[]) => {
  z.reset();
  let from = P.minPly;
  for (let p = 0; p < Math.min(cells.length, P.bookMaxPly); p++) {
    z.push(cells[p]!);
    z.canonical();
    if (p >= from && (freq.get(zkey()) ?? 0) >= P.bookMin) from = p + 1;
    else if (p >= from) break;
  }
  return from;
};

// ── 수의 질: 선수마다 단계별 손실 구간 수.
const names = [...new Set(games.flatMap((g) => [g.black, g.white]))];
const hist = new Map(names.map((n) => [n, PHASES.map(emptyHist)]));
const meta = new Map(names.map((n) => [n, { games: 0, pos: 0, book: 0, big: 0, sumLoss: 0 }]));
for (const g of games) {
  const p = scored.get(g.id);
  if (!p || !g.moves || g.movesUnreliable) continue;
  const cells = g.moves
    .trim()
    .split(/\s+/)
    .map((t) => moveKey(fromLabel(t)!));
  const from = firstScored(cells);
  for (const who of [g.black, g.white]) meta.get(who)!.games++;
  for (const r of p) {
    const pl = r.i % 2 === 0 ? g.black : g.white;
    if (r.i < P.minPly) continue;
    if (r.i < from) {
      meta.get(pl)!.book++;
      continue;
    }
    const d = moveLoss(
      DEEP && r.dp ? { ...r, f: r.dp } : r,
      cells[r.i]!,
      human.scoring.childOffset,
    );
    if (d === null) continue;
    hist.get(pl)![phaseOf(r.i)]![lossBin(d)]!++;
    const m = meta.get(pl)!;
    m.pos++;
    m.sumLoss += d;
    if (d >= 1) m.big++;
  }
}
const GRID = Array.from({ length: 441 }, (_, k) => 1000 + 5 * k);
const LP = GRID.map((R) => curves.map((c) => logpAt(c, R)));
const llCurve = (h: number[][]) =>
  LP.map((lp) =>
    h.reduce((s, row, q) => s + row.reduce((t, v, b) => t + (v ? v * lp[q]![b]! : 0), 0), 0),
  );
const mq = new Map<string, { R: number; raw: number; sd: number } | null>();
for (const n of names) {
  const h = hist.get(n)!;
  if (meta.get(n)!.pos < 5) {
    mq.set(n, null);
    continue;
  }
  const ll = llCurve(h);
  const raw = GRID[ll.indexOf(Math.max(...ll))]!;
  const pos = meta.get(n)!.pos;
  mq.set(n, {
    raw,
    R: Math.round(raw + BIAS_A + BIAS_B / pos),
    sd: Math.sqrt(STYLE ** 2 + KPOS / pos),
  });
}

// ── 사전값
const known = names.filter((n) => priors[n]);
const fieldMean =
  known.reduce((s, n) => s + (priors[n]!.at ?? priors[n]!.late)![0], 0) / Math.max(1, known.length);
const prior = new Map(
  names.map((n) => {
    const p = priors[n];
    if (p?.at) return [n, { R: p.at[0], sd: p.at[1], src: "RenjuNet(대회 무렵)" }];
    if (p?.late)
      return [n, { R: p.late[0], sd: Math.hypot(p.late[1], DRIFT), src: "RenjuNet(대회 뒤)" }];
    return [n, { R: Math.round(fieldMean), sd: FIELD, src: "참가자 평균" }];
  }),
);

// ── 사후: 가우스 사전(사전값 × 수의 질) + 결과 우도, 뉴턴.
const idx = new Map(names.map((n, i) => [n, i]));
const N = names.length;
type Src = { prior: boolean; mq: boolean; res: boolean };
function fit(src: Src) {
  const mu = new Float64Array(N);
  const prec = new Float64Array(N);
  names.forEach((n, i) => {
    const parts: [number, number][] = [];
    if (src.prior) parts.push([prior.get(n)!.R, prior.get(n)!.sd]);
    else parts.push([fieldMean, 600]); // 아주 약한 기준(결과만으로는 척도가 정해지지 않는다)
    const m = mq.get(n);
    if (src.mq && m) parts.push([m.R, m.sd]);
    for (const [r, s] of parts) {
      prec[i] = prec[i]! + 1 / s ** 2;
      mu[i] = mu[i]! + r / s ** 2;
    }
    mu[i] = mu[i]! / prec[i]!;
  });
  const R = Float64Array.from(mu);
  const K = Math.log(10) / 400;
  let H: number[][] = [];
  for (let it = 0; it < 50; it++) {
    const g = new Float64Array(N);
    H = Array.from({ length: N }, () => new Array<number>(N).fill(0));
    for (let i = 0; i < N; i++) {
      g[i] = -prec[i]! * (R[i]! - mu[i]!);
      H[i]![i] = -prec[i]!;
    }
    if (src.res)
      for (const x of games) {
        const i = idx.get(x.black)!;
        const j = idx.get(x.white)!;
        const s = x.result === "B" ? 1 : x.result === "W" ? 0 : 0.5;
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
  return names.map((_, i) => ({ R: R[i]!, sd: Math.sqrt(cov[i]![i]!) }));
}
function solve(A: number[][], b: number[]): number[] {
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
function inverse(A: number[][]): number[][] {
  return A.map((_, j) =>
    solve(
      A,
      A.map((__, i) => (i === j ? 1 : 0)),
    ),
  ).reduce<number[][]>((acc, col, j) => (col.forEach((v, i) => ((acc[i] ??= [])[j] = v)), acc), []);
}
const all = fit({ prior: true, mq: true, res: true });
const only15 = fit({ prior: false, mq: true, res: true });
const resOnly = fit({ prior: false, mq: false, res: true });

const score = new Map(names.map((n) => [n, 0]));
for (const g of games) {
  score.set(g.black, score.get(g.black)! + (g.result === "B" ? 1 : g.result === "D" ? 0.5 : 0));
  score.set(g.white, score.get(g.white)! + (g.result === "W" ? 1 : g.result === "D" ? 0.5 : 0));
}
const rows = names
  .map((n, i) => ({
    name: n,
    score: score.get(n)!,
    prior: prior.get(n)!,
    mq: mq.get(n),
    meta: meta.get(n)!,
    all: all[i]!,
    only15: only15[i]!,
    resOnly: resOnly[i]!,
  }))
  .sort((a, b) => b.all.R - a.all.R);
const r0 = (x: number) => Math.round(x);
console.log(
  `수의 질 σ² = ${STYLE}² + ${KPOS}/국면 · 치우침 보정 +(${BIAS_A} + ${BIAS_B}/국면) · 시간 몫 ${DRIFT} · 참가자 평균 ${r0(fieldMean)} ±${FIELD}\n` +
    "선수      승점  사전값(출처)              수의 질 R̂ ±σ(국면, δ≥1)       15회만        종합 ±1σ   95%",
);
for (const r of rows)
  console.log(
    `${r.name.padEnd(4, "　")}  ${String(r.score).padStart(3)}  ${`${r.prior.R} ±${r0(r.prior.sd)} ${r.prior.src}`.padEnd(24)}  ${
      r.mq ? `${r.mq.R} ±${r0(r.mq.sd)} (${r.meta.pos}, ${r.meta.big})`.padEnd(22) : "—".padEnd(22)
    }  ${`${r0(r.only15.R)} ±${r0(r.only15.sd)}`.padEnd(12)}  ${r0(r.all.R)} ±${r0(r.all.sd)}  ${r0(r.all.R - 1.96 * r.all.sd)}~${r0(r.all.R + 1.96 * r.all.sd)}`,
  );
writeFileSync(
  resolve(opt("out", "work/am15/rating.json")),
  JSON.stringify(
    { params: { STYLE, KPOS, BIAS_A, BIAS_B, DRIFT, FIELD, fieldMean }, rows },
    null,
    1,
  ),
);
process.exit(0);
