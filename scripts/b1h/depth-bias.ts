/**
 * B1h 중간 점검 — 300만 노드가 얕아서 고수의 실수를 놓치는가(더 깊은 재채점이 필요한가).
 *
 *   pnpm exec tsx scripts/b1h/depth-bias.ts --in work/b1h/agg
 *
 * 채점 때 무작위 표본에 달아 둔 600만(5%) · 1200만(2%) 노드 탐색과 본 채점(300만)을 **같은 국면에서** 레이팅대별로 견준다.
 * 둔 수의 손실: 깊은 목록에 있으면 그 값, 없으면 (본 채점 값으로 잰 손실, 깊은 목록 꼴찌의 손실) 중 큰 쪽.
 */
import { createReadStream } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { EV_SCALE, MATE_VALUE, mateSign } from "../../src/core/bots/values";
import type { SearchRec } from "./common";
import { readFeatures } from "./features";
import { fitRegan, type ChoiceSet } from "./regan-fit";

const args = process.argv.slice(2);
const opt = (k: string, d: string): string => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const dir = resolve(opt("in", "work/b1h/agg"));
const CLAMP = 1000;
const DECIDED = Math.log(19) * EV_SCALE;
const F = readFeatures(dir);
const G = F.games;
const val = (c: SearchRec["c"][number]) =>
  Math.max(-CLAMP, Math.min(CLAMP, c[2] !== null ? mateSign(c[2]) * MATE_VALUE : (c[1] ?? 0)));

const EDGES = [0, 1800, 2000, 2200, 2400, 2600, 9999];
interface Row {
  k: number;
  i: number;
  m: number;
  f: SearchRec;
  ch?: SearchRec;
  s?: SearchRec;
  dp?: SearchRec;
  o?: SearchRec;
}
interface Pair {
  band: number;
  R: number;
  pl: number;
  g: number;
  lo: number;
  hi: number;
  top: boolean;
  both: boolean;
}
const pairs: Record<"s" | "dp" | "o", Pair[]> = { s: [], dp: [], o: [] };
const sets: Record<
  "s" | "dp",
  { f: number[][]; d: number[][]; kf: number[]; kd: number[]; pl: number[]; band: number[] }
> = {
  s: { f: [], d: [], kf: [], kd: [], pl: [], band: [] },
  dp: { f: [], d: [], kf: [], kd: [], pl: [], band: [] },
};
for await (const line of createInterface({ input: createReadStream(join(dir, "samples.jsonl")) })) {
  const r = JSON.parse(line) as Row;
  const black = r.i % 2 === 0;
  const R = black ? G.rb[r.k]! : G.rw[r.k]!;
  const sd = black ? G.sb[r.k]! : G.sw[r.k]!;
  if (sd > 120 || r.f.c.length < 2) continue;
  const band = EDGES.findIndex((e, b) => R >= e && R < EDGES[b + 1]!);
  const vf = r.f.c.map(val);
  const bf = Math.max(...vf);
  if (Math.abs(bf) >= DECIDED) continue;
  const jf = r.f.c.findIndex((c) => c[0] === r.m);
  const pf = jf >= 0 ? vf[jf]! : r.ch?.c.length ? -val(r.ch.c[0]!) : NaN;
  if (Number.isNaN(pf)) continue;
  const lo = Math.max(0, bf - pf) / EV_SCALE;
  const pl = black ? G.black[r.k]! : G.white[r.k]!;
  for (const t of ["s", "dp", "o"] as const) {
    const d = r[t];
    if (!d || d.c.length < 2) continue;
    const vd = d.c.map(val);
    const bd = Math.max(...vd);
    const jd = d.c.findIndex((c) => c[0] === r.m);
    const hi =
      jd >= 0 ? (bd - vd[jd]!) / EV_SCALE : Math.max(lo, (bd - Math.min(...vd)) / EV_SCALE);
    const best = (cs: SearchRec["c"], vs: number[], b: number) => cs[vs.indexOf(b)]![0];
    pairs[t].push({
      band,
      R,
      pl,
      g: r.k,
      lo,
      hi,
      top: best(r.f.c, vf, bf) === best(d.c, vd, bd),
      both: jf >= 0 && jd >= 0,
    });
    if (t !== "o" && jf >= 0 && jd >= 0) {
      const q = sets[t];
      q.f.push(vf.map((v) => (bf - v) / EV_SCALE));
      q.d.push(vd.map((v) => (bd - v) / EV_SCALE));
      q.kf.push(jf);
      q.kd.push(jd);
      q.pl.push(pl);
      q.band.push(band);
    }
  }
}
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const se = (a: number[]) => {
  const m = mean(a);
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length / a.length);
};
const f3 = (x: number) => x.toFixed(3);
for (const t of ["s", "dp", "o"] as const) {
  console.log(`\n본 채점(300만) ↔ ${{ s: "600만", dp: "1200만", o: "옛 엔진 300만" }[t]}`);
  for (let b = 0; b < EDGES.length - 1; b++) {
    const p = pairs[t].filter((x) => x.band === b);
    if (p.length < 30) continue;
    const d = p.map((x) => x.hi - x.lo);
    const rate = (k: "lo" | "hi", th: number) =>
      (100 * p.filter((x) => x[k] >= th).length) / p.length;
    console.log(
      `  ${EDGES[b]}~${EDGES[b + 1]} n=${p.length} 손실 ${f3(mean(p.map((x) => x.lo)))}→${f3(mean(p.map((x) => x.hi)))} ` +
        `(차 ${f3(mean(d))}±${f3(se(d))}) · δ≥0.5 ${rate("lo", 0.5).toFixed(1)}→${rate("hi", 0.5).toFixed(1)}% · ` +
        `δ≥1.5 ${rate("lo", 1.5).toFixed(1)}→${rate("hi", 1.5).toFixed(1)}% · 1순위 같음 ${((100 * p.filter((x) => x.top).length) / p.length).toFixed(0)}%`,
    );
  }
}
const toSet = (rows: number[], d: number[][], k: number[], pl: number[]): ChoiceSet => {
  const delta = new Float32Array(rows.length * 6).fill(NaN);
  rows.forEach((r, i) => d[r]!.forEach((x, j) => (delta[i * 6 + j] = x)));
  return {
    n: rows.length,
    m: 6,
    delta,
    chosen: Uint8Array.from(rows, (r) => k[r]!),
    cluster: Int32Array.from(rows, (r) => pl[r]!),
  };
};
for (const t of ["s", "dp"] as const) {
  const q = sets[t];
  console.log(
    `\ns · c 맞춤(둔 수가 두 목록에 다 있는 국면) 300만 → ${t === "s" ? "600만" : "1200만"}`,
  );
  for (let b = 0; b < EDGES.length - 1; b++) {
    const rows = q.band.flatMap((x, i) => (x === b ? [i] : []));
    if (rows.length < 200) continue;
    const A = fitRegan(toSet(rows, q.f, q.kf, q.pl));
    const B = fitRegan(toSet(rows, q.d, q.kd, q.pl));
    console.log(
      `  ${EDGES[b]}~${EDGES[b + 1]} n=${rows.length} s ${f3(A.s)}→${f3(B.s)} (±${f3(A.s * A.seLnS)}) · c ${f3(A.c)}→${f3(B.c)} (±${f3(A.c * A.seLnC)}) · ll ${f3(A.ll)}→${f3(B.ll)}`,
    );
  }
}

// 치우침 없는 부분집합(둔 수가 두 목록에 다 있음)과 레이팅 환산. 깊이가 모든 구간을 똑같이 올리면 같은 잣대로 잰
// 봇과의 대조(a · b)에서 지워진다. 남는 건 구간마다 다른 몫이고, 그것을 «300만 노드 손실의 100점당 기울기»로 나눈다.
const clusterSe = (p: Pair[], d: number[]) => {
  const m = mean(d);
  const c = new Map<number, number>();
  p.forEach((x, i) => c.set(x.pl, (c.get(x.pl) ?? 0) + d[i]! - m));
  return Math.sqrt([...c.values()].reduce((s, v) => s + v * v, 0)) / d.length;
};
for (const t of ["s", "dp"] as const) {
  console.log(
    `\n레이팅 환산 300만 → ${t === "s" ? "600만" : "1200만"} (치우침 없는 부분집합 | 전체)`,
  );
  const bands = EDGES.slice(0, -1).map((_, b) => b);
  for (const only of [true, false]) {
    const stat = bands.map((b) => {
      const p = pairs[t].filter((x) => x.band === b && (!only || x.both));
      const d = p.map((x) => x.hi - x.lo);
      const rating = mean(p.map((x) => x.R));
      return {
        b,
        n: p.length,
        lo: mean(p.map((x) => x.lo)),
        d: mean(d),
        se: clusterSe(p, d),
        rating,
      };
    });
    const w = stat.reduce((s, x) => s + x.n, 0);
    const avg = stat.reduce((s, x) => s + x.d * x.n, 0) / w;
    console.log(`  ${only ? "부분집합" : "전체"} · 평균 변화 ${f3(avg)}`);
    stat.forEach((x, i) => {
      const a = stat[Math.max(0, i - 1)]!;
      const z = stat[Math.min(stat.length - 1, i + 1)]!;
      const slope = (a.lo - z.lo) / (z.rating - a.rating);
      console.log(
        `    ${EDGES[x.b]}~${EDGES[x.b + 1]} n=${x.n} 변화 ${f3(x.d)}±${f3(x.se)} · 평균과의 차 → 레이팅 ${(-(x.d - avg) / slope).toFixed(0)}±${(x.se / slope).toFixed(0)}점`,
      );
    });
  }
}
