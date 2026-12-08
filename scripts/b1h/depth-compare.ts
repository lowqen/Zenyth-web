/**
 * B1h 채점 설정 비교 — 같은 국면을 여러 (YXNBEST, 노드) 설정으로 채점해 깊이 · 1등 수 · 둔 수의 손실을 견준다.
 *
 *   pnpm exec tsx scripts/b1h/depth-compare.ts --rif ../renjunet_v10_20261205.rif --plan work/b1h/plan-200.json \
 *     --results work/b1h/out-200 --whr work/b1h/whr-games.tsv --engine <pbrain> [--min-rating 2400] [--count 60]
 *     [--engines 2] [--out work/b1h/compare.json]
 *
 * 국면: 로컬 시험 결과에서 1차 훑기로 판가름 나지 않은 국면 중 둘 차례 선수의 WHR 이 min-rating 이상인 것.
 * 판마다 하나씩, 판 id · 수 번호 해시 순으로 count 개.
 * 둔 수의 값: 후보 안이면 그 값, 아니면 둔 뒤 국면을 같은 노드 · YXNBEST 1 로 따로 물어 부호를 뒤집는다(B1h 와 같다).
 * 같은 질의는 늘 같은 답이므로(§2) 자식 질의는 설정끼리 나눠 쓴다. 중간 결과는 out 에 국면마다 쌓아 이어 돌릴 수 있다.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Engine } from "../../bench/sprt/engine.mjs";
import { mix32, type GameRec, type SearchRec } from "./common";
import { querier, type Querier } from "./query";
import { gameCells, gameIndex, loadRif } from "./rif-load";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const rifPath = resolve(opt("rif")!);
const resultsDir = resolve(opt("results", "work/b1h/out-200")!);
const whrPath = resolve(opt("whr", "work/b1h/whr-games.tsv")!);
const enginePath = resolve(opt("engine")!);
const minRating = Number(opt("min-rating", "2400"));
const count = Number(opt("count", "60"));
const nEngines = Number(opt("engines", "2"));
const outPath = resolve(opt("out", "work/b1h/compare.jsonl")!);

/** 비교할 설정. 마지막(ref)이 기준 — 가장 깊게 본 최선 1수. */
const CONFIGS = [
  { id: "A", label: "nbest6 · 20만 (지금)", nbest: 6, nodes: 200_000 },
  { id: "D", label: "nbest3 · 20만", nbest: 3, nodes: 200_000 },
  { id: "C", label: "nbest1 · 20만", nbest: 1, nodes: 200_000 },
  { id: "E", label: "nbest6 · 50만", nbest: 6, nodes: 500_000 },
  { id: "B", label: "nbest6 · 100만", nbest: 6, nodes: 1_000_000 },
  { id: "M", label: "nbest6 · 200만", nbest: 6, nodes: 2_000_000 },
  { id: "R", label: "기준: nbest1 · 400만", nbest: 1, nodes: 4_000_000 },
] as const;

// ── 국면 고르기
const rating = new Map<number, [number, number]>();
for (const line of readFileSync(whrPath, "utf8").trim().split("\n").slice(1)) {
  const f = line.split("\t");
  rating.set(Number(f[0]), [Number(f[4]), Number(f[6])]);
}
const cand: { g: number; i: number; r: number; h: number }[] = [];
for (const f of readdirSync(resultsDir)
  .filter((x) => /^chunk-\d+\.jsonl$/.test(x))
  .sort()) {
  for (const l of readFileSync(join(resultsDir, f), "utf8").split("\n")) {
    if (!l) continue;
    const g = JSON.parse(l) as GameRec;
    for (const p of g.p) {
      if (!p.f) continue;
      const r = rating.get(g.g)![p.i % 2]!;
      if (r >= minRating) cand.push({ g: g.g, i: p.i, r, h: mix32(g.g * 256 + p.i, 0x5eed) });
    }
  }
}
cand.sort((a, b) => a.h - b.h || a.g - b.g || a.i - b.i);
const seen = new Set<number>();
const picked = cand.filter((c) => (seen.has(c.g) ? false : (seen.add(c.g), true))).slice(0, count);

const rif = await loadRif(rifPath);
const idx = gameIndex(rif);

// ── 이어 돌리기
interface Row {
  g: number;
  i: number;
  r: number;
  played: number;
  res: Record<string, SearchRec>;
  child: Record<string, SearchRec>;
}
const done = new Map<string, Row>();
if (existsSync(outPath))
  for (const l of readFileSync(outPath, "utf8").split("\n")) {
    if (!l) continue;
    try {
      const row = JSON.parse(l) as Row;
      done.set(`${row.g}:${row.i}`, row);
    } catch {
      /* 끊긴 줄 */
    }
  }

// 설정을 나중에 더하면 이미 한 국면에도 빠진 설정만 돌린다.
const complete = (p: { g: number; i: number }) => {
  const row = done.get(`${p.g}:${p.i}`);
  return !!row && CONFIGS.every((c) => row.res[c.id]);
};
const queue = picked.filter((p) => !complete(p));
console.log(
  `국면 ${picked.length}개(후보 ${cand.length}) · 남은 ${queue.length} · 엔진 ${nEngines}`,
);
const t0 = Date.now();
let n = 0;

async function work(q: Querier): Promise<void> {
  for (;;) {
    const p = queue.shift();
    if (!p) return;
    const cells = gameCells(rif, idx.get(p.g)!);
    const pre = cells.subarray(0, p.i);
    const played = cells[p.i]!;
    const row: Row = done.get(`${p.g}:${p.i}`) ?? {
      g: p.g,
      i: p.i,
      r: p.r,
      played,
      res: {},
      child: {},
    };
    for (const c of CONFIGS) {
      if (row.res[c.id]) continue;
      const rec = await q.search(pre, c.nodes, c.nbest);
      row.res[c.id] = rec;
      if (!rec.c.some((x) => x[0] === played) && !row.child[c.nodes])
        row.child[c.nodes] = await q.search(cells.subarray(0, p.i + 1), c.nodes, 1);
    }
    appendFileSync(outPath, JSON.stringify(row) + "\n");
    done.set(`${p.g}:${p.i}`, row);
    n++;
    const el = (Date.now() - t0) / 1000;
    console.log(
      `  ${n}/${picked.length - (picked.length - queue.length - n)} · ${Math.round(el)}초`,
    );
  }
}

const engines: Engine[] = [];
for (let k = 0; k < nEngines; k++) {
  const e = new Engine({
    name: `cmp-${k}`,
    cmd: enginePath,
    cwd: dirname(enginePath),
    startTimeoutMs: 60_000,
  });
  await e.start({ boardSize: 15, rule: 4 });
  engines.push(e);
}
await Promise.all(engines.map((e) => work(querier(e, 3_600_000))));
for (const e of engines) await e.stop().catch(() => {});

// ── 요약
const rows = picked.map((p) => done.get(`${p.g}:${p.i}`)!).filter(Boolean);
/** 값(엔진 척도, 200 = 1 로짓)을 승률로. 수읽기 승패는 0 · 1. */
const wr = (ev: number | null, mate: number | null) =>
  mate != null ? (mate > 0 ? 1 : 0) : 1 / (1 + Math.exp(-(ev ?? 0) / 200));
const evOf = (row: Row, id: string, nodes: number, cell: number) => {
  const rec = row.res[id]!;
  const hit = rec.c.find((x) => x[0] === cell);
  if (hit) return wr(hit[1], hit[2]);
  const ch = row.child[nodes]!.c[0];
  return ch ? 1 - wr(ch[1], ch[2]) : NaN;
};
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
const summary = CONFIGS.map((c) => {
  const depth: number[] = [];
  const nodes: number[] = [];
  const loss: number[] = [];
  const lossErr: number[] = [];
  const bestErr: number[] = [];
  let top = 0;
  let topVsA = 0;
  for (const row of rows) {
    const rec = row.res[c.id]!;
    const ref = row.res.R!;
    depth.push(rec.d);
    nodes.push(
      rec.n +
        (row.child[c.nodes] && !rec.c.some((x) => x[0] === row.played) ? row.child[c.nodes]!.n : 0),
    );
    if (rec.c[0]?.[0] === ref.c[0]?.[0]) top++;
    if (rec.c[0]?.[0] === row.res.A!.c[0]?.[0]) topVsA++;
    const b = rec.c[0] ? wr(rec.c[0][1], rec.c[0][2]) : NaN;
    const l = b - evOf(row, c.id, c.nodes, row.played);
    const rb = ref.c[0] ? wr(ref.c[0][1], ref.c[0][2]) : NaN;
    const rl = rb - evOf(row, "R", 4_000_000, row.played);
    loss.push(l);
    lossErr.push(Math.abs(l - rl));
    bestErr.push(Math.abs(b - rb));
  }
  return {
    id: c.id,
    label: c.label,
    depth: +mean(depth).toFixed(1),
    nodesPerPos: Math.round(mean(nodes)),
    topAgreeRef: `${top}/${rows.length}`,
    topAgreeA: `${topVsA}/${rows.length}`,
    meanLossWr: +mean(loss.filter(Number.isFinite)).toFixed(4),
    lossErrVsRef: +mean(lossErr.filter(Number.isFinite)).toFixed(4),
    bestEvErrVsRef: +mean(bestErr.filter(Number.isFinite)).toFixed(4),
  };
});
writeFileSync(
  outPath.replace(/\.jsonl$/, "-summary.json"),
  JSON.stringify({ minRating, rows: rows.length, summary }, null, 1),
);
console.table(summary);
