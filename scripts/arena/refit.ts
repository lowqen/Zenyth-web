/**
 * 봇 후보 자료(`policy-score.ts`)에 s · c 를 직접 맞춰, 수 번호 곡선이 봇에 도움이 되는지 본다(docs/봇-대국-설계.md §4.4).
 *
 *   pnpm exec tsx scripts/arena/refit.ts --games <games·scores 폴더> --in <policy 폴더> --anchor 1700 [--splits 10]
 *
 * 봇은 노드가 적어 탐색 실수가 이미 섞여 있다. 그래서 사람 기보에서 잰 s · c 를 그대로 쓰지 않고, 봇의 손실 분포가
 * 초반 · 중반 · 끝에서 목표 레이팅의 사람과 가장 비슷해지는(KL 합이 가장 작은) s · c 를 찾는다.
 * 대국 쌍을 반으로 나눠 한쪽에서 맞추고 다른 쪽에서 잰다.
 *
 * 국면은 수 번호 구간마다 사람 기보의 비율로 무게를 준다: 봇의 긴 비김 판 몇 개가 끝 단계를 다 차지하기 때문이다
 * (2026-12-11, 60수를 넘는 528국면 중 384개가 세 쌍에서 나왔다).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { PLY_CURVE } from "../../src/core/bots/select";
import { EV_SCALE } from "../../src/core/bots/values";
import { valuesWithVision } from "../../src/core/bots/vision";
import { fromKey } from "../../src/core/model/move";
import { sum } from "../b1h/bands";
import { mix32 } from "../b1h/common";
import {
  LOSS_EDGES,
  estimator,
  logpAt,
  lossBin,
  lossCurve,
  type LossCurve,
} from "../b1h/rating-from-loss";
import { anchor } from "./anchors";
import { PHASES, emptyHist, lossOf, phaseOf } from "./loss";
import { pairOf } from "./plans";
import type { PolicyRec } from "./policy-score";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const R0 = Number(opt("anchor", "1700"));
const SPLITS = Number(opt("splits", "10"));
const TARGETS: Record<number, number[]> = {
  1200: [1500, 1600, 1750],
  1700: [1600, 1750, 1900],
  2300: [1900, 2100, 2300],
};

/** 사람 기보(채점에 쓴 국면)의 수 번호 구간별 국면 수. B1h 특징 파일에서 센 값이다. */
const PLY_EDGES = [5, 8, 11, 15, 20, 25, 30, 40, 50, 60, 80, 226];
const HUMAN_PLY = [
  52464, 80128, 131078, 165327, 146555, 116441, 168908, 109404, 69596, 68195, 31889,
];
const plyBin = (ply: number) => PLY_EDGES.findIndex((_, i) => ply < PLY_EDGES[i + 1]!);

const human = JSON.parse(readFileSync(resolve("content/bots/human-stats.json"), "utf8")) as {
  scoring: { childOffset: number };
  bands: { rating: number; phaseHist: number[][] }[];
};
const centers = human.bands.map((b) => b.rating);
const humanHist = PHASES.map((_, h) => human.bands.map((b) => b.phaseHist[h]!));
const raw = humanHist.map((h) => lossCurve(centers, h));

function solve(A: number[][], b: number[]): number[] {
  const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < b.length; c++)
    for (let r = 0; r < b.length; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let j = c; j <= b.length; j++) M[r]![j]! -= f * M[c]![j]!;
    }
  return M.map((r, i) => r[b.length]! / r[i]!);
}

/** 구간마다 로그 비율을 레이팅의 2차식으로 — 자료가 얇은 1700 아래에서 구간마다 튀는 것을 줄인다. */
function smooth(hist: number[][]): LossCurve {
  const basis = (R: number) => {
    const x = (R - 2200) / 400;
    return [1, x, x * x];
  };
  const coef = LOSS_EDGES.map((_, b) => {
    const A = [0, 1, 2].map(() => [0, 0, 0]);
    const y = [0, 0, 0];
    hist.forEach((row, i) => {
      const f = basis(centers[i]!);
      const w = row[b]! + 0.5;
      const l = Math.log(w / (sum(row) + 0.5 * row.length));
      f.forEach((u, p) => {
        y[p]! += w * u * l;
        f.forEach((v, q) => (A[p]![q]! += w * u * v));
      });
    });
    return solve(A, y);
  });
  const at: number[] = [];
  const logp: number[][] = [];
  for (let R = 1000; R <= 3000; R += 50) {
    const l = coef.map((k) => sum(basis(R).map((v, i) => v * k[i]!)));
    const z = Math.log(sum(l.map(Math.exp)));
    at.push(R);
    logp.push(l.map((v) => v - z));
  }
  return { centers: at, logp };
}
const est = humanHist.map((h) => estimator(smooth(h), 1000, 3000));

const read = <T>(dir: string, prefix: string): T[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith(prefix) && f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );
const pos = new Map(
  read<ScoreRec>(resolve(opt("games")), "scores-").flatMap((s) =>
    s.p.map((p) => [`${s.id}:${p.i}`, p]),
  ),
);
interface Row {
  pair: number;
  ply: number;
  phase: number;
  weight: number;
  /** 후보마다 봇이 본 손실과, 기준 엔진이 본 손실의 구간. */
  seen: number[];
  bin: number[];
}
const skill = anchor(R0).bot.skill;
const rows: Row[] = read<PolicyRec>(resolve(opt("in")), "policy-").map((x) => {
  const p = pos.get(`${x.id}:${x.i}`)!;
  const c = x.a[R0]!;
  const v = valuesWithVision(
    c.map(([k, ev, mate]) => ({ move: fromKey(k, 15), ev, mate })),
    Math.round(skill.vcfVision!),
  );
  const top = Math.max(...v);
  return {
    pair: pairOf(x.id),
    ply: x.i,
    phase: phaseOf(x.i),
    weight: 0,
    seen: v.map((y) => (top - y) / EV_SCALE),
    bin: c.map(([k]) => lossBin(lossOf(p, k, x.ch[k], human.scoring.childOffset)!)),
  };
});
const count = HUMAN_PLY.map(() => 0);
for (const x of rows) count[plyBin(x.ply)]!++;
for (const x of rows) x.weight = HUMAN_PLY[plyBin(x.ply)]! / count[plyBin(x.ply)]! / 1000;

const scale = ([a, b]: readonly [number, number], ply: number) => {
  const l = Math.log(Math.min(PLY_CURVE.to, Math.max(PLY_CURVE.from, ply)) / PLY_CURVE.at);
  return Math.exp(a * l + b * l * l);
};
type Params = [number, number];
function histOf(part: readonly Row[], [ls, lc]: Params, curve: boolean): number[][] {
  const t = PHASES.map(emptyHist);
  for (const x of part) {
    const s = Math.exp(ls) * (curve ? scale(PLY_CURVE.s, x.ply) : 1);
    const c = Math.exp(lc) * (curve ? scale(PLY_CURVE.c, x.ply) : 1);
    const w = x.seen.map((d) => Math.exp(-Math.pow(d / s, c)));
    const z = sum(w);
    w.forEach((v, k) => (t[x.phase]![x.bin[k]!]! += (x.weight * v) / z));
  }
  return t;
}
/** 세 단계의 KL(봇 ‖ 사람 R) 합. */
const mismatch = (t: number[][], R: number) =>
  sum(
    t.map((h, q) => {
      const z = sum(h);
      const lp = logpAt(raw[q]!, R);
      return sum(h.map((v, b) => (v > 0 ? (v / z) * (Math.log(v / z) - lp[b]!) : 0)));
    }),
  );

/** 2변수 Nelder–Mead. */
function fit(part: readonly Row[], R: number, curve: boolean, steps: number): Params {
  const f = (p: Params) =>
    mismatch(histOf(part, p, curve), R) +
    Math.max(0, Math.abs(p[0]) - 3) ** 2 +
    Math.max(0, Math.abs(p[1]) - 3) ** 2;
  const mk = (p: Params) => ({ p, v: f(p) });
  let S = (
    [
      [-0.7, -0.5],
      [0, -0.5],
      [-0.7, 0.2],
    ] as Params[]
  ).map(mk);
  for (let k = 0; k < steps; k++) {
    S.sort((a, b) => a.v - b.v);
    const [best, mid, worst] = S as [(typeof S)[0], (typeof S)[0], (typeof S)[0]];
    const c = [0, 1].map((j) => (best.p[j]! + mid.p[j]!) / 2);
    const at = (t: number) => mk([0, 1].map((j) => c[j]! + t * (worst.p[j]! - c[j]!)) as Params);
    const r = at(-1);
    if (r.v < best.v) {
      const e = at(-2);
      S[2] = e.v < r.v ? e : r;
    } else if (r.v < mid.v) S[2] = r;
    else {
      const q = at(0.5);
      if (q.v < worst.v) S[2] = q;
      else
        S = [
          best,
          ...[mid, worst].map((s) => mk([0, 1].map((j) => (s.p[j]! + best.p[j]!) / 2) as Params)),
        ];
    }
  }
  return S.sort((a, b) => a.v - b.v)[0]!.p;
}

const ratings = (t: number[][]) => t.map((h, q) => est[q]!(h));
const spread = (R: number[]) => Math.max(...R) - Math.min(...R);
const mean = (a: number[]) => sum(a) / a.length;
console.log(`노드 ${skill.nodes} · 국면 ${rows.length}개 · 나눔 ${SPLITS}번(양쪽)`);
for (const R of TARGETS[R0]!) {
  const got = { on: [] as number[], off: [] as number[], kl: [] as number[] };
  for (let n = 0; n < SPLITS; n++) {
    const half = [0, 1].map((k) => rows.filter((x) => mix32(x.pair, n + 177) % 2 === k));
    for (const [train, test] of [half, [half[1], half[0]]]) {
      const [on, off] = [true, false].map((c) => {
        const t = histOf(test!, fit(train!, R, c, 90), c);
        return { spread: spread(ratings(t)), kl: 1000 * mismatch(t, R) };
      });
      got.on.push(on!.spread);
      got.off.push(off!.spread);
      got.kl.push(on!.kl - off!.kl);
    }
  }
  const d = got.on.map((x, i) => x - got.off[i]!);
  console.log(
    `  목표 ${R} · 떼어 둔 벌어짐: 곡선 켬 ${mean(got.on).toFixed(0)} · 끔 ${mean(got.off).toFixed(0)}` +
      ` (켬이 작은 나눔 ${d.filter((x) => x < 0).length}/${d.length})` +
      ` · KL×1000 차(켬 − 끔) ${mean(got.kl).toFixed(1)} (켬이 나은 나눔 ${got.kl.filter((x) => x < 0).length}/${d.length})`,
  );
  for (const c of [true, false]) {
    const p = fit(rows, R, c, 160);
    console.log(
      `    곡선 ${c ? "켬" : "끔"}: s ${Math.exp(p[0]).toFixed(2)} c ${Math.exp(p[1]).toFixed(2)}` +
        ` · 초반/중반/끝 ${ratings(histOf(rows, p, c)).join("/")}`,
    );
  }
}
