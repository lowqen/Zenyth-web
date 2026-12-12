/**
 * 타라구치-10 «5수 후보 10개»의 질(docs/봇-대국-설계.md §7.1). RenjuNet 에서 흑이 10개를 낸 판마다 낸 10개(둔 5수 +
 * `alt` 의 아홉)를 엔진으로 읽어, 10개 안에서 가장 좋은 것보다 얼마나 나쁜지(승률 로짓 δ)를 레이팅대별로 낸다. 그리고
 * 같은 4수 국면에서 봇의 바탕(`offerPool`)으로 고를 때 그 평균 δ 가 사람과 같아지는 Regan s 를 찾는다.
 *
 *   pnpm exec tsx scripts/b1h/t10-offers.ts [--rif ../renjunet_v10_20261205.rif] [--features work/b1h/agg]
 *     [--engine ../Rapfi-engine] [--out content/bots/t10-offers.json]
 *
 * `alt` 는 «그 칸에 나중에 둔 수의 번호» 또는 좌표(`i7`)다. 레이팅대는 10개를 낸 사람(판의 흑)의 대국 당시 WHR 이다.
 * 결과는 파생 통계(레이팅대마다 판 수 · δ · s)만 담는다 — 판 id · 선수 · 수순은 담지 않는다.
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { format } from "prettier";
import { Engine } from "../../bench/sprt/engine.mjs";
import { fromKey, fromLabel, type Move } from "../../src/core/model/move";
import { keyOf } from "../../src/core/model/pos-key";
import { candidatesOf, placementsFor } from "../../src/core/bots/engine-port";
import { OFFER_C, offerPool, type OfferOption } from "../../src/core/bots/opening-bot";
import { sampleIndex, seededRng } from "../../src/core/bots/rng";
import { reganWeights } from "../../src/core/bots/select";
import { T10_OFFER } from "../../src/core/bots/taraguchi";
import { EV_SCALE } from "../../src/core/bots/values";
import { nativePort } from "../bot-native-port";
import { pickRapfiEngine } from "../rapfi-engine";
import { COARSE, bandLabel, bandOf, rnd } from "./bands";
import { readFeatures } from "./features";
import { gameCells, loadRif } from "./rif-load";

const args = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
/** 10개를 읽는 노드. 봇의 고르기(`PICK_NODES`)보다 넉넉히. */
const EVAL_NODES = 20_000;
const CLAMP = 1000;
const S_GRID = [0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.7, 1, 1.4, 2, 3, 5, 8, 12];
const DRAWS = 400;

const rif = await loadRif(resolve(opt("rif", "../renjunet_v10_20261205.rif")), { extras: true });
const F = readFeatures(resolve(opt("features", "work/b1h/agg")));
const ratingOf = new Map<number, number>();
for (let k = 0; k < F.nGames; k++) ratingOf.set(F.games.id[k]!, F.games.rb[k]!);
const ex = rif.extras!;
const t10 = [...rif.rules].find(([, n]) => n === "Taraguchi-10")![0];

interface Sample {
  band: number;
  four: Move[];
  offers: Move[];
}
const samples: Sample[] = [];
let skipped = 0;
for (let i = 0; i < rif.games.count; i++) {
  if (rif.games.rule[i] !== t10) continue;
  const toks = ex.alt[i]!.split(",").filter((x) => x && x !== "-");
  if (toks.length < 8) continue;
  const cells = [...gameCells(rif, i)].map((c) => fromKey(c, 15));
  const r = ratingOf.get(rif.games.id[i]!);
  if (cells.length < 5 || r === undefined) {
    skipped++;
    continue;
  }
  const four = cells.slice(0, 4);
  const alt = toks.map((t) =>
    /^\d+$/.test(t) ? (cells[Number(t) - 1] ?? null) : fromLabel(t, 15),
  );
  const offers = [cells[4]!, ...alt.filter((m): m is Move => m !== null)];
  const keys = new Set(offers.map((m) => keyOf([...four, m], 15)));
  if (offers.length !== T10_OFFER || keys.size !== T10_OFFER) {
    skipped++;
    continue;
  }
  samples.push({ band: bandOf(r, COARSE), four, offers });
}
console.log(`10개 제시 판 ${samples.length} · 못 쓴 판 ${skipped}`);

const pick = await pickRapfiEngine(opt("engine", "") || undefined);
const engine = new Engine({ name: "rapfi", cmd: pick.exe, cwd: dirname(pick.exe) });
await engine.start({ boardSize: 15, rule: 4 });
const port = nativePort(engine);
const cache = new Map<string, number>();
/** 흑 쪽에서 본 5수 국면의 값(승률 로짓). 5수 뒤는 백 차례라 부호를 바꾼다. */
async function blackLogit(five: Move[]): Promise<number> {
  const k = keyOf(five, 15);
  const hit = cache.get(k);
  if (hit !== undefined) return hit;
  const r = await port.search(placementsFor(five), { nodes: EVAL_NODES, nbest: 1 });
  const c = candidatesOf(r)[0];
  const v = c ? (c.mate !== null ? (c.mate > 0 ? -CLAMP : CLAMP) : -(c.ev ?? 0)) : 0;
  const x = Math.max(-CLAMP, Math.min(CLAMP, v)) / EV_SCALE;
  cache.set(k, x);
  return x;
}
const meanLoss = (v: readonly number[]) => {
  const best = Math.max(...v);
  return v.reduce((s, x) => s + (best - x), 0) / v.length;
};

const human = COARSE.slice(0, -1).map(() => [] as number[]);
const bot = COARSE.slice(0, -1).map(() => S_GRID.map(() => [] as number[]));
const t0 = Date.now();
for (const [n, s] of samples.entries()) {
  const hv: number[] = [];
  for (const m of s.offers) hv.push(await blackLogit([...s.four, m]));
  human[s.band]!.push(meanLoss(hv));
  const pool: OfferOption[] = await offerPool(port, s.four);
  const pv: number[] = [];
  for (const p of pool) pv.push(await blackLogit([...s.four, p.move]));
  const rng = seededRng(n + 1);
  S_GRID.forEach((sv, gi) => {
    let acc = 0;
    for (let d = 0; d < DRAWS; d++) {
      const left = pool.map((p, k) => ({ v: p.value, x: pv[k]! }));
      const got: number[] = [];
      while (got.length < T10_OFFER && left.length > 0) {
        const i = sampleIndex(
          reganWeights(
            left.map((p) => p.v),
            sv,
            OFFER_C,
          ),
          rng,
        );
        got.push(left[i]!.x);
        left.splice(i, 1);
      }
      acc += meanLoss(got);
    }
    bot[s.band]![gi]!.push(acc / DRAWS);
  });
  if ((n + 1) % 20 === 0)
    console.log(`${n + 1}/${samples.length} · ${((Date.now() - t0) / 60_000).toFixed(1)}분`);
}
await engine.stop?.();

const avg = (a: readonly number[]) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
const se = (a: readonly number[]) => {
  const m = avg(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1) / a.length);
};
const bands = human.map((h, b) => {
  const curve = bot[b]!.map(avg);
  let gi = 0;
  curve.forEach((v, i) => {
    if (Math.abs(v - avg(h)) < Math.abs(curve[gi]! - avg(h))) gi = i;
  });
  return {
    ...bandLabel(b, COARSE),
    games: h.length,
    humanLoss: rnd(avg(h)),
    humanLossSe: rnd(se(h)),
    s: S_GRID[gi]!,
    botLoss: rnd(curve[gi]!),
    curve: Object.fromEntries(S_GRID.map((sv, i) => [sv, rnd(curve[i]!)])),
  };
});
// 판이 적은 대(20판 미만)는 옆 대의 값을 쓴다 — 표에 «빌려 씀»을 남긴다.
for (const [b, row] of bands.entries()) {
  if (row.games >= 20) continue;
  const near = bands
    .filter((x) => x.games >= 20)
    .sort((x, y) => Math.abs(bands.indexOf(x) - b) - Math.abs(bands.indexOf(y) - b))[0];
  if (near) Object.assign(row, { s: near.s, borrowed: bandLabel(bands.indexOf(near), COARSE) });
}
for (const r of bands)
  console.log(
    `${r.from ?? "—"}~${r.to ?? "—"}  ${r.games}판  사람 δ ${r.humanLoss} ± ${r.humanLossSe}  → s ${r.s} (봇 δ ${r.botLoss})`,
  );
const out = opt("out", "content/bots/t10-offers.json");
writeFileSync(
  resolve(out),
  await format(
    JSON.stringify({
      method: "docs/봇-대국-설계.md §7.1, scripts/b1h/t10-offers.ts",
      note: "δ 는 낸 10개의 평균 손실(10개 중 가장 좋은 것 대비, 승률 로짓, ±5 에서 자름). 흑 5수 국면을 네이티브 Rapfi 2만 노드로 읽었어요. s 는 봇의 바탕(offerPool)에서 Regan(c 1.5)으로 고를 때 평균 δ 가 사람과 가장 가까운 값이에요.",
      engine: pick.sha256,
      evalNodes: EVAL_NODES,
      games: samples.length,
      bands,
    }),
    { parser: "json" },
  ),
);
console.log(`썼어요: ${out}`);
process.exit(0);
