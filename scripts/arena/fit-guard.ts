/**
 * 노드 단계마다 Regan s 와 중반 확인 읽기(`skill.midGuard`의 maxLoss · keep)를 함께 맞춘다(2026-12-13 체감 진단).
 * `fit-skill.ts` 와 같은 봇 후보 자료(`policy-score.ts`)에 두고 다시 읽은 값(`policy-confirm.ts`)을 더해, 판을 두지 않고
 * 봇이 고를 확률을 정확히 계산한다(확인 두 번, 다 떨어지면 1순위 — `policy.ts` 의 `midGuardPick` 과 같은 순서).
 *
 * 맞추는 것(목표 레이팅 R 의 사람, B1h):
 *  - 초반 · 중반 · 끝 손실 분포(KL 합, 수 번호 무게는 `fit-skill.ts` 와 같다).
 *  - 중반(16 ~ 60수) «터짐»: 승률 25 ~ 75% 국면에서 둔 한 수로 승률 5% 아래가 된 비율(`blunder-diag.ts` 와 같은 정의).
 * 터짐이 사람과 허용 폭(2 SE, 최소 1.5%p) 안인 칸 중 KL 이 가장 작은 칸을 고른다. 없으면 터짐 차가 가장 작은 칸.
 * 봇의 8수 앞은 초반 가드가 정하므로 뺀다.
 *
 *   pnpm exec tsx scripts/arena/fit-guard.ts --games work/arena/curve-check --in work/arena/policy-dl,work/arena/policy-dl2 \
 *     --confirm work/arena/cf [--confirm-nodes 8000] [--targets 1400,…] [--out work/arena/fit-guard.json]
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MID_GUARD } from "../../src/core/bots/policy";
import { EV_SCALE } from "../../src/core/bots/values";
import { guardLosses, valuesWithVision } from "../../src/core/bots/vision";
import { fromKey } from "../../src/core/model/move";
import { sum } from "../b1h/bands";
import { NBEST, NONE, readFeatures } from "../b1h/features";
import { logpAt, lossBin } from "../b1h/rating-from-loss";
import { visionFor } from "./anchors";
import { HUMAN_PLY, centers, curves, human, plyBin } from "./human-loss";
import { PHASES, bestValue, emptyHist, lossOf, phaseOf } from "./loss";
import type { PolicyRec } from "./policy-score";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const TARGETS = opt(
  "targets",
  "1400,1500,1600,1700,1800,1900,2000,2100,2200,2300,2400,2500,2600,2700",
)
  .split(",")
  .map(Number);
const CNODES = opt("confirm-nodes", String(MID_GUARD.nodes));
const MAXLOSS = [0.75, 1, 1.5, 2, 3, 99];
const KEEP = [0, 0.05, 0.1, 0.2, 0.3, 0.5];
const GRID = Array.from({ length: 61 }, (_, i) => 0.03 * 10 ** (i / 20));
const C = 1.5;
const CLAMP = 1000;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const pct = (v: number) => 1 / (1 + Math.exp(-clamp(v) / EV_SCALE));
const isMid = (ply: number) => ply >= 16 && ply < 60;

const read = <T>(dir: string, re: RegExp): T[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => re.test(f.split(/[\\/]/).pop()!))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );

// ── 사람: 중반 터짐(레이팅대 → 비율) ─────────────────────────────────────────────────────
const EDGES = [
  0, 1500, 1600, 1700, 1800, 1900, 2000, 2100, 2200, 2300, 2400, 2500, 2600, 2700, 2800, 9999,
];
const F = readFeatures(resolve(opt("human", "work/b1h/agg")));
const hum = EDGES.slice(1).map(() => ({ even: 0, burst: 0 }));
for (let i = 0; i < F.nPos; i++) {
  const n = F.pos.nc[i]!;
  const ply = F.pos.ply[i]!;
  if (n < 2 || !isMid(ply)) continue;
  const black = ply % 2 === 0;
  const g = F.pos.game[i]!;
  if ((black ? F.games.sb : F.games.sw)[g]! > 80) continue;
  const vals = Array.from(F.pos.v.subarray(i * NBEST, i * NBEST + n)).map(clamp);
  const top = Math.max(...vals);
  const second = vals.sort((a, b) => b - a)[1]!;
  if (Math.abs(top) >= Math.log(19) * EV_SCALE || (top - second) / EV_SCALE >= 2) continue;
  const pi = F.pos.pi[i]!;
  const ch = F.pos.ch[i]!;
  if (pi < 0 && ch === NONE) continue;
  const own = pi >= 0 ? F.pos.v[i * NBEST + pi]! : ch;
  if (pct(top) < 0.25 || pct(top) > 0.75) continue;
  const r = (black ? F.games.rb : F.games.rw)[g]!;
  const t = hum[EDGES.findIndex((e, k) => r >= e && r < EDGES[k + 1]!)]!;
  t.even++;
  if (pct(own) <= 0.05) t.burst++;
}
/** 레이팅 R 의 사람 중반 터짐(레이팅대 가운데 사이 직선). */
function humanBurst(R: number): number {
  const pts = hum.map((t, k) => ({ r: centers[k]!, p: t.burst / Math.max(1, t.even) }));
  if (R <= pts[0]!.r) return pts[0]!.p;
  if (R >= pts.at(-1)!.r) return pts.at(-1)!.p;
  const k = pts.findIndex((x) => x.r >= R);
  const t = (R - pts[k - 1]!.r) / (pts[k]!.r - pts[k - 1]!.r);
  return pts[k - 1]!.p + t * (pts[k]!.p - pts[k - 1]!.p);
}

// ── 봇 후보 자료 ─────────────────────────────────────────────────────────────────────────
const OLD: Record<string, string> = { 1200: "1585x8", 1700: "5012x8", 2300: "19953x6" };

interface Row {
  phase: number;
  mid: boolean;
  weight: number;
  seen: number[];
  banned: boolean[];
  bin: number[];
  /** 터짐 판정이 되는 국면이면 후보마다 터짐 여부, 아니면 null. */
  burst: boolean[] | null;
  /** 후보마다 충분히 읽어 다시 읽지 않는 봇. */
  own: boolean;
  /** maxLoss 마다 확인에서 떨어지는 후보. */
  fail: boolean[][];
}

/** 채점 폴더 · 봇 후보 폴더들 · 다시 읽기 폴더 → 단계마다 국면. */
function rowsOf(games: string, inDirs: string, confirmDir: string): Map<string, Row[]> {
  const pos = new Map(
    read<ScoreRec>(resolve(games), /^scores-\d+\.jsonl$/).flatMap((s) =>
      s.p.map((p) => [`${s.id}:${p.i}`, p]),
    ),
  );
  const confirm = new Map(
    read<{ id: number; i: number; v: Record<string, Record<string, number>> }>(
      resolve(confirmDir),
      /^confirm-\d+\.jsonl$/,
    ).map((r) => [`${r.id}:${r.i}`, r.v[CNODES]!]),
  );
  const recs = inDirs.split(",").flatMap((d) => read<PolicyRec>(resolve(d), /^policy-\d+\.jsonl$/));
  const count = HUMAN_PLY.map(() => 0);
  for (const x of recs) count[plyBin(x.i)]!++;
  const levels = new Map<string, Row[]>();
  for (const x of recs) {
    if (x.i < MID_GUARD.plies) continue;
    const p = pos.get(`${x.id}:${x.i}`);
    const best = p ? bestValue(p) : null;
    const conf = confirm.get(`${x.id}:${x.i}`);
    if (!p || best === null || !conf) continue;
    for (const [name, c] of Object.entries(x.a)) {
      const level = OLD[name] ?? name;
      if (!c.length) continue;
      const [nodes, nbest] = level.split("x").map(Number) as [number, number];
      const cands = c.map(([k, ev, mate]) => ({ move: fromKey(k, 15), ev, mate }));
      const vision = Math.round(visionFor(nodes));
      const g = guardLosses(cands, valuesWithVision(cands, vision), vision);
      const top = Math.max(...g.values.filter((_, k) => !g.banned[k]));
      const loss = c.map(([k]) => lossOf(p, k, x.ch[k], human.scoring.childOffset)!);
      const own = nodes / nbest >= MID_GUARD.ownNodes;
      const reread = c.map(([k], j) => (own ? g.values[j]! : (conf[k] ?? g.values[j]!)));
      const ti = g.values.findIndex((v, k) => v === top && !g.banned[k]);
      const rows = levels.get(level) ?? [];
      levels.set(level, rows);
      rows.push({
        phase: phaseOf(x.i),
        mid: isMid(x.i),
        own,
        weight: HUMAN_PLY[plyBin(x.i)]! / count[plyBin(x.i)]! / 1000,
        seen: g.values.map((v) => (top - v) / EV_SCALE),
        banned: g.banned,
        bin: loss.map(lossBin),
        burst:
          isMid(x.i) && pct(best) >= 0.25 && pct(best) <= 0.75
            ? loss.map((d) => pct(best - d * EV_SCALE) <= 0.05)
            : null,
        fail: MAXLOSS.map((m) =>
          reread.map((v, k) => k !== ti && (clamp(top) - clamp(v)) / EV_SCALE > m),
        ),
      });
    }
  }
  return levels;
}
const levels = rowsOf(opt("games"), opt("in"), opt("confirm"));
/** 터짐은 봇이 실제로 닿는 국면(아레나 중반, `policy-score.ts --mid`)에서 잰다. 없으면 `--in` 국면에서. */
const midLevels = opt("mid-in")
  ? rowsOf(opt("mid-games"), opt("mid-in"), opt("mid-confirm"))
  : null;

/** 확인 두 번, 다 떨어지면 1순위 — 고를 확률(정확한 식). */
function probs(w: number[], fail: boolean[], keep: number, ti: number): number[] {
  const W = sum(w);
  const r = 1 - keep;
  let G = 0;
  let WF = 0;
  const g = w.map((x, j) => (fail[j] && x > 0 ? x / W / (W - x || 1) : 0));
  for (let j = 0; j < w.length; j++)
    if (fail[j]) {
      G += g[j]!;
      WF += w[j]!;
    }
  const p = w.map((x, k) => (fail[k] ? keep : 1) * x * (1 / W + r * (G - g[k]!)));
  let fallback = 0;
  for (let j = 0; j < w.length; j++) if (fail[j]) fallback += g[j]! * (WF - w[j]!);
  if (ti >= 0) p[ti]! += r * r * fallback;
  return p;
}

function evaluate(rows: readonly Row[], s: number, mi: number, keep: number) {
  const t = PHASES.map(emptyHist);
  let even = 0;
  let burst = 0;
  let reads = 0;
  for (const x of rows) {
    const w = x.seen.map((d, k) => (x.banned[k] ? 0 : Math.exp(-Math.pow(Math.max(0, d) / s, C))));
    if (!w.some((v) => v > 0)) continue;
    const ti = x.seen.findIndex((d, k) => d === 0 && !x.banned[k]);
    const p = probs(w, x.fail[mi]!, keep, ti);
    if (!x.own && ti >= 0) {
      const W = sum(w);
      reads += 1 - w[ti]! / W;
      for (let j = 0; j < w.length; j++)
        if (x.fail[mi]![j] && w[j]! > 0)
          reads += (w[j]! / W) * (1 - keep) * (1 - w[ti]! / (W - w[j]! || 1));
    }
    p.forEach((v, k) => (t[x.phase]![x.bin[k]!]! += x.weight * v));
    if (x.burst) {
      even++;
      burst += sum(p.map((v, k) => (x.burst![k] ? v : 0)));
    }
  }
  return { t, even, burst: burst / Math.max(1, even), reads: reads / Math.max(1, rows.length) };
}
const mismatch = (t: number[][], R: number) =>
  sum(
    t.map((h, q) => {
      const z = sum(h);
      const lp = logpAt(curves[q]!, R);
      return sum(h.map((v, b) => (v > 0 ? (v / z) * (Math.log(v / z) - lp[b]!) : 0)));
    }),
  );

const out: object[] = [];
for (const [level, rows] of [...levels].sort((a, b) => parseInt(a[0]) - parseInt(b[0]))) {
  const cells: {
    s: number;
    mi: number;
    keep: number;
    t: number[][];
    burst: number;
    even: number;
    reads: number;
  }[] = [];
  for (const s of GRID)
    for (let mi = 0; mi < MAXLOSS.length; mi++)
      for (const keep of MAXLOSS[mi] === 99 ? [1] : KEEP) {
        const e = evaluate(rows, s, mi, keep);
        const m = midLevels?.get(level);
        const b = m ? evaluate(m, s, mi, keep) : e;
        cells.push({ s, mi, keep, t: e.t, burst: b.burst, even: b.even, reads: b.reads });
      }
  console.log(
    `\n${level} · 국면 ${rows.length}개 · 중반 팽팽한 국면 ${cells[0]!.even}개 (확인 ${CNODES}노드)`,
  );
  for (const R of TARGETS) {
    const target = humanBurst(R);
    const tol = Math.max(
      0.015,
      2 * Math.sqrt((target * (1 - target)) / Math.max(1, cells[0]!.even)),
    );
    const scored = cells.map((c) => ({ ...c, kl: 1000 * mismatch(c.t, R), gap: c.burst - target }));
    const free = scored.filter((c) => c.keep === 1);
    const freeBest = free.reduce((a, b) => (b.kl < a.kl ? b : a));
    const ok = scored.filter((c) => Math.abs(c.gap) <= tol);
    const best = ok.length
      ? ok.reduce((a, b) => (b.kl < a.kl ? b : a))
      : scored.reduce((a, b) => (Math.abs(b.gap) < Math.abs(a.gap) ? b : a));
    out.push({
      level,
      target: R,
      humanBurst: +target.toFixed(4),
      free: { s: freeBest.s, kl: +freeBest.kl.toFixed(1), burst: +freeBest.burst.toFixed(4) },
      guard: {
        s: +best.s.toFixed(4),
        maxLoss: MAXLOSS[best.mi],
        keep: best.keep,
        kl: +best.kl.toFixed(1),
        burst: +best.burst.toFixed(4),
        reads: +best.reads.toFixed(3),
        withinTol: ok.length > 0,
      },
    });
    console.log(
      `  ${R}  사람 터짐 ${(100 * target).toFixed(1)}% | 가드 없이 s ${freeBest.s.toFixed(2)} KL ${freeBest.kl.toFixed(0)} 터짐 ${(100 * freeBest.burst).toFixed(1)}%` +
        ` | 가드 s ${best.s.toFixed(2)} 한도 ${MAXLOSS[best.mi]} 그래도 ${best.keep} KL ${best.kl.toFixed(0)} 터짐 ${(100 * best.burst).toFixed(1)}% 다시 읽기 ${best.reads.toFixed(2)}번/수${ok.length ? "" : " (허용 폭 밖)"}`,
    );
  }
}
if (opt("out")) writeFileSync(resolve(opt("out")), JSON.stringify(out, null, 1) + "\n");
