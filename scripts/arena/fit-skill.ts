/**
 * 노드 수마다 봇의 s · c 를 정한다(docs/봇-대국-설계.md §3.5). 봇은 노드가 적어 탐색 실수가 이미 섞여 있으니 사람 기보에서
 * 잰 s · c 를 그대로 쓰지 않고, 봇의 손실 분포가 초반 · 중반 · 끝에서 목표 레이팅의 사람과 가장 비슷해지는(KL 합이 가장
 * 작은) 값을 봇 후보 자료(`policy-score.ts`)에서 찾는다.
 *
 *   pnpm exec tsx scripts/arena/fit-skill.ts --games <games·scores 폴더> --in <policy 폴더>[,<폴더>…] [--c 1,1.5,2] \
 *     [--targets 1400,1600,…] [--out work/arena/fit.json]
 *
 * 국면은 수 번호 구간마다 사람 기보의 비율로 무게를 준다: 봇의 긴 비김 판 몇 개가 끝 단계를 다 차지하기 때문이다
 * (2026-12-11, 60수를 넘는 528국면 중 384개가 세 쌍에서 나왔다).
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EV_SCALE } from "../../src/core/bots/values";
import { valuesWithVision } from "../../src/core/bots/vision";
import { fromKey } from "../../src/core/model/move";
import { sum } from "../b1h/bands";
import { LOSS_EDGES, estimator, logpAt, lossBin, type LossCurve } from "../b1h/rating-from-loss";
import { PHASES, emptyHist, lossOf, phaseOf } from "./loss";
import type { PolicyRec } from "./policy-score";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const list = (k: string, d: string) => opt(k, d).split(",").map(Number);
const CS = list("c", "0.7,1,1.5,2,3");
const TARGETS = list("targets", "1400,1500,1600,1700,1800,1900,2000,2100,2200,2300,2400,2500,2600");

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
const curves = humanHist.map(smooth);
const est = curves.map((c) => estimator(c, 1000, 3000));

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
  phase: number;
  weight: number;
  /** 후보마다 봇이 본 손실과, 기준 엔진이 본 손실의 구간. */
  seen: number[];
  bin: number[];
}
const count = HUMAN_PLY.map(() => 0);
const recs = opt("in")
  .split(",")
  .map((d) => read<PolicyRec>(resolve(d), "policy-"));
for (const x of recs[0]!) count[plyBin(x.i)]!++;

/** 시야(공격하는 쪽의 수). 노드가 10배면 다섯 수 더 본다 — 앵커와 같은 눈금. */
const visionFor = (nodes: number) => Math.max(1, 2 + 6.7 * Math.log10(nodes / 1000));

/** 2026-12-11 채점은 앵커 이름으로 적었다. */
const OLD: Record<string, string> = { 1200: "1585x8", 1700: "5012x8", 2300: "19953x6" };
const levels = new Map<string, Row[]>();
for (const x of recs.flat())
  for (const [name, c] of Object.entries(x.a)) {
    const level = OLD[name] ?? name;
    if (!c.length) continue;
    const p = pos.get(`${x.id}:${x.i}`)!;
    const v = valuesWithVision(
      c.map(([k, ev, mate]) => ({ move: fromKey(k, 15), ev, mate })),
      Math.round(visionFor(parseInt(level))),
    );
    const top = Math.max(...v);
    const rows = levels.get(level) ?? [];
    levels.set(level, rows);
    rows.push({
      phase: phaseOf(x.i),
      weight: HUMAN_PLY[plyBin(x.i)]! / count[plyBin(x.i)]! / 1000,
      seen: v.map((y) => (top - y) / EV_SCALE),
      bin: c.map(([k]) => lossBin(lossOf(p, k, x.ch[k], human.scoring.childOffset)!)),
    });
  }

function histOf(rows: readonly Row[], s: number, c: number): number[][] {
  const t = PHASES.map(emptyHist);
  for (const x of rows) {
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
      const lp = logpAt(curves[q]!, R);
      return sum(h.map((v, b) => (v > 0 ? (v / z) * (Math.log(v / z) - lp[b]!) : 0)));
    }),
  );

/** s 의 격자(로그). c 마다 한 번만 손실 분포를 내면 모든 목표에 쓴다. */
const GRID = Array.from({ length: 46 }, (_, i) => 0.03 * 10 ** (i / 18));
const out: object[] = [];
for (const [level, rows] of [...levels].sort((a, b) => parseInt(a[0]) - parseInt(b[0]))) {
  console.log(`\n노드 ${level} · 국면 ${rows.length}개`);
  const tables = CS.map((c) => GRID.map((s) => histOf(rows, s, c)));
  const R = tables.map((t) => t.map((h) => h.map((x, q) => est[q]!(x))));
  for (const target of TARGETS) {
    const cells = CS.map((c, i) => {
      const kl = tables[i]!.map((t) => mismatch(t, target));
      const k = kl.indexOf(Math.min(...kl));
      return {
        c,
        s: GRID[k]!,
        kl: 1000 * kl[k]!,
        R: R[i]![k]!,
        edge: k === 0 || k === GRID.length - 1,
      };
    });
    out.push({ level, target, cells });
    console.log(
      `  ${target}  ` +
        cells
          .map(
            (x) =>
              `c${x.c}: s ${x.s.toFixed(2)}${x.edge ? "!" : ""} KL ${x.kl.toFixed(0)} (${x.R.join("/")})`,
          )
          .join(" | "),
    );
  }
}
if (opt("out")) writeFileSync(resolve(opt("out")), JSON.stringify(out, null, 1) + "\n");
