/**
 * P3 «다른 잣대»(docs/봇-대국-설계.md §8 P3) — 같은 표본을 Rapfi 와 KataGomo 로 각각 재서 사람 곡선 · 봇 사람 닮음 ·
 * 환산식을 따로 만들고, 표시 레이팅(1600 · 2000 · 2400)의 차이 Δ 를 낸다.
 *
 *   pnpm exec tsx scripts/p3/analyze.ts --dir work/p3/main --decided 0.99 --rows work/p3/main/rows-99.json
 *   pnpm exec tsx scripts/p3/cross.ts --rows work/p3/main/rows-99.json [--also work/p3/main/rows-95.json] \
 *     [--boot 1000] [--out content/bots/p3-cross.json]
 *
 * `--also` 는 수를 세는 다른 방식(다른 결판 기준)의 파일이다. 주 파일과 `--also` 파일마다 «잣대마다 잴 수 있는 수» ·
 * «두 잣대 모두 잰 수만» 두 방식의 Δ 를 내고, 그 모두의 제곱 평균을 «잣대» 몫(1σ)으로 쓴다(사용자 결정 2026-12-18:
 * 환산식은 P2 직선 그대로 두고, Δ 가 수를 세는 방식에 따라 흔들리는 만큼을 오차로 넣는다).
 *
 * 방법은 P2(`scripts/arena/scale.ts`)와 같다: 레이팅대 · 단계(초반 · 중반 · 끝)마다 손실 구간 비율을 레이팅의 2차식으로
 * 매끄럽게 하고, 봇 수는 사람 표본의 수 번호 비율로 무게를 주어 세 단계를 함께 놓고 가장 그럴듯한 레이팅을 찾는다.
 * 사람 자료 범위(레이팅대 평균의 처음 · 끝) 안의 앵커로 직선을 맞춘다. 아레나 레이팅은 P2 의 값(`arena-scale.json`)을
 * 두 잣대에 똑같이 쓴다. 다른 점은 사람 곡선이 B1h 전체가 아니라 P3 표본(6~59수 토막)이라는 것뿐이고, 두 잣대가 같은
 * 표본을 쓰니 Δ 에는 잣대 차이만 남는다.
 *
 * 부트스트랩: 사람 판과 봇 판을 판째 다시 뽑아 두 잣대를 함께 다시 잰다(Δ 의 짝지은 오차도 낸다).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sum } from "../b1h/bands";
import { mix32 } from "../b1h/common";
import { lossBin } from "../b1h/rating-from-loss";
import { PLY_EDGES, human, jointEstimator, plyBin, smooth } from "../arena/human-loss";
import { PHASES, emptyHist, phaseOf } from "../arena/loss";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string => {
  const i = args.indexOf(`--${k}`);
  const v = i >= 0 ? args[i + 1] : d;
  if (v === undefined) throw new Error(`--${k} 가 필요해요`);
  return v;
};
const BOOT = Number(opt("boot", "1000"));
/** 표시 레이팅을 견줄 점(P2 직선으로 이 표시가 나오는 아레나에서). */
const AT = [1600, 2000, 2400];

type RowT = [0 | 1, number, number | string, number, number | null, number | null];
interface Input {
  decided: number;
  visits: number;
  rows: RowT[];
}
const readInput = (p: string) => JSON.parse(readFileSync(resolve(p), "utf8")) as Input;
const input = readInput(opt("rows"));
const scale = JSON.parse(readFileSync(resolve("content/bots/arena-scale.json"), "utf8")) as {
  line: { a: number; b: number };
  anchors: { bot: string; arena: number; human: number; used: boolean }[];
};
const arenaOf = new Map(scale.anchors.map((x) => [x.bot, x.arena]));
const P2 = scale.line;

const BANDS = (human.bands as unknown as { from?: number; to?: number }[]).map(
  (b) => [b.from ?? -Infinity, b.to ?? Infinity] as const,
);
const bandOf = (r: number) => BANDS.findIndex(([lo, hi]) => r >= lo && r < hi);

// ── 판마다 묶기: 부트스트랩은 판째 다시 뽑는다 ─────────────────────────────────────────────
interface Mv {
  side: number | string;
  ply: number;
  loss: [number | null, number | null];
}
function gamesOf(inp: Input) {
  const humanGames = new Map<number, Mv[]>();
  const botGames = new Map<number, Mv[]>();
  let skipped = 0;
  for (const [k, g, side, ply, kata, rapfi] of inp.rows) {
    if (k === 1 && !arenaOf.has(side as string)) {
      skipped++;
      continue;
    }
    const m = k === 0 ? humanGames : botGames;
    const list = m.get(g) ?? [];
    m.set(g, list);
    list.push({ side, ply, loss: [rapfi, kata] });
  }
  return { hList: [...humanGames.values()], bList: [...botGames.values()], skipped };
}
const { hList, bList, skipped } = gamesOf(input);
const YARD = ["Rapfi", "KataGomo"] as const;
type Variant = "own" | "both";

/** 판 목록(같은 판이 여러 번 나올 수 있다)으로 한 잣대의 환산식. */
function fit(hg: readonly Mv[][], bg: readonly Mv[][], y: 0 | 1, variant: Variant) {
  const ok = (m: Mv) => m.loss[y] !== null && (variant === "own" || m.loss[1 - y] !== null);
  // 사람 곡선: 레이팅대 · 단계 · 손실 구간 수, 레이팅대 평균 레이팅, 수 번호 구간 수(봇 무게용).
  const hist = BANDS.map(() => PHASES.map(emptyHist));
  const rsum = BANDS.map(() => 0);
  const rn = BANDS.map(() => 0);
  const hPly = new Array<number>(PLY_EDGES.length - 1).fill(0);
  for (const g of hg)
    for (const m of g) {
      if (!ok(m)) continue;
      const b = bandOf(m.side as number);
      if (b < 0) continue;
      hist[b]![phaseOf(m.ply)]![lossBin(m.loss[y]!)]!++;
      rsum[b]! += m.side as number;
      rn[b]!++;
      hPly[plyBin(m.ply)]!++;
    }
  const live = BANDS.map((_, b) => b).filter((b) => rn[b]! > 0);
  const at = live.map((b) => rsum[b]! / rn[b]!);
  const curves = PHASES.map((_, q) =>
    smooth(
      live.map((b) => hist[b]![q]!),
      at,
    ),
  );
  const est = jointEstimator(1000, 3300, 5, curves);
  const [LO, HI] = [at[0]!, at[at.length - 1]!];
  // 봇: 수 번호 구간마다 사람 표본 비율 ÷ 봇 비율로 무게.
  const rows = new Map<string, { ply: number; bin: number }[]>();
  for (const g of bg)
    for (const m of g) {
      if (!ok(m)) continue;
      const list = rows.get(m.side as string) ?? [];
      rows.set(m.side as string, list);
      list.push({ ply: m.ply, bin: lossBin(m.loss[y]!) });
    }
  const bots = [...rows].map(([bot, rs]) => {
    const c = hPly.map(() => 0);
    for (const r of rs) c[plyBin(r.ply)]!++;
    const filled = hPly.map((h, i) => (c[i] ? h : 0));
    const w = c.map((n, i) => (n ? ((filled[i]! / sum(filled)) * rs.length) / n : 0));
    const t = PHASES.map(emptyHist);
    for (const r of rs) t[phaseOf(r.ply)]![r.bin]! += w[plyBin(r.ply)]!;
    return { bot, arena: arenaOf.get(bot)!, human: est(t), n: rs.length };
  });
  const pts = bots.filter((b) => b.human >= LO && b.human <= HI);
  const mx = sum(pts.map((p) => p.arena)) / pts.length;
  const my = sum(pts.map((p) => p.human)) / pts.length;
  const a =
    sum(pts.map((p) => (p.arena - mx) * (p.human - my))) / sum(pts.map((p) => (p.arena - mx) ** 2));
  const b = my - a * mx;
  // P2 직선으로 표시 AT 가 나오는 아레나에서 이 잣대의 표시 레이팅.
  const disp = AT.map((d) => a * ((d - P2.b) / P2.a) + b);
  return { a, b, disp, bots, anchors: pts.length, range: [LO, HI], at, n: sum(rn) };
}

const VARIANTS: Variant[] = ["own", "both"];
const full = VARIANTS.map((v) => [fit(hList, bList, 0, v), fit(hList, bList, 1, v)] as const);

const boot: number[][][][] = VARIANTS.map(() => [[], []]); // [variant][yard][rep][AT]
const pick = <T>(xs: readonly T[], rand: () => number) =>
  xs.map(() => xs[Math.floor(rand() * xs.length)]!);
for (let r = 0; r < BOOT; r++) {
  let seed = mix32(20261218, r);
  const rand = () => (seed = mix32(seed, 1)) / 2 ** 32;
  const hg = pick(hList, rand);
  const bg = pick(bList, rand);
  VARIANTS.forEach((v, i) => {
    for (const y of [0, 1] as const) boot[i]![y]!.push(fit(hg, bg, y, v).disp);
  });
}
const sd = (v: readonly number[]) => {
  const m = sum(v) / v.length;
  return Math.sqrt(sum(v.map((x) => (x - m) ** 2)) / (v.length - 1));
};
const r0 = (x: number) => Math.round(x);

console.log(
  `결판 기준 ${input.decided} · ${input.visits} visits · 사람 판 ${hList.length} · 봇 판 ${bList.length}` +
    (skipped ? ` · 아레나 값 없는 봇의 수 ${skipped}` : "") +
    ` · 부트스트랩 ${BOOT}`,
);
console.log(`P2 공식 직선: 표시 = ${P2.a} × 아레나 + ${P2.b}`);
const result = VARIANTS.map((v, i) => {
  const [R, K] = full[i]!;
  console.log(`\n[${v === "own" ? "잣대마다 잴 수 있는 수" : "두 잣대 모두 잰 수만"}]`);
  for (const [y, f] of [R, K].entries())
    console.log(
      `  ${YARD[y]!.padEnd(8)} 사람 수 ${f.n} · 자료 범위 ${r0(f.range[0]!)}~${r0(f.range[1]!)} · 앵커 ${f.anchors}개 · ` +
        `표시 = ${f.a.toFixed(4)} × 아레나 ${f.b >= 0 ? "+" : "−"} ${Math.abs(f.b).toFixed(1)}`,
    );
  const per = AT.map((d, k) => {
    const sR = sd(boot[i]![0]!.map((x) => x[k]!));
    const sK = sd(boot[i]![1]!.map((x) => x[k]!));
    const dl = K.disp[k]! - R.disp[k]!;
    const sD = sd(boot[i]![1]!.map((x, j) => x[k]! - boot[i]![0]![j]![k]!));
    const lim = 2 * Math.hypot(sR, sK);
    const within = Math.abs(dl) <= lim;
    console.log(
      `  P2 표시 ${d}: Rapfi ${r0(R.disp[k]!)} ± ${r0(sR)} · KataGomo ${r0(K.disp[k]!)} ± ${r0(sK)} · ` +
        `Δ ${dl >= 0 ? "+" : ""}${r0(dl)} (짝지은 오차 ${r0(sD)}) · 기준 2√(σR²+σK²) = ${r0(lim)} → ` +
        (within
          ? `안 → 잣대 몫 ${r0(Math.abs(dl))}`
          : `밖 → 평균 식 · 잣대 몫 ${r0(Math.abs(dl) / 2)}`),
    );
    return {
      display: d,
      rapfi: r0(R.disp[k]!),
      rapfiSd: r0(sR),
      kata: r0(K.disp[k]!),
      kataSd: r0(sK),
      delta: r0(dl),
      deltaSd: r0(sD),
      limit: r0(lim),
      within,
    };
  });
  return {
    variant: v,
    lines: [R, K].map((f, y) => ({
      yard: YARD[y],
      a: +f.a.toFixed(4),
      b: +f.b.toFixed(1),
      anchors: f.anchors,
      humanMoves: f.n,
      range: f.range.map(r0),
      bots: f.bots.map((x) => ({ bot: x.bot, arena: x.arena, human: x.human, moves: x.n })),
    })),
    at: per,
  };
});

// 봇마다 두 잣대의 사람 닮음(잣대마다 잴 수 있는 수).
console.log(`\n봇마다 사람 닮음(잣대마다 잴 수 있는 수): 봇 아레나 → Rapfi · KataGomo (수)`);
const [R0, K0] = full[0]!;
for (const x of [...R0.bots].sort((p, q) => p.arena - q.arena)) {
  const k = K0.bots.find((z) => z.bot === x.bot);
  console.log(
    `  ${x.bot.padEnd(18)} ${x.arena} → ${x.human} · ${k?.human ?? "-"} (${x.n} · ${k?.n ?? 0})`,
  );
}

// ── 잣대 몫: 수를 세는 방식마다의 Δ 의 제곱 평균 ────────────────────────────────────────
const deltas: { name: string; delta: number[] }[] = [];
const addDeltas = (name: string, fits: (typeof full)[number][]) =>
  fits.forEach(([R, K], i) =>
    deltas.push({
      name: `${name} · ${VARIANTS[i] === "own" ? "잣대마다" : "모두 잰 수만"}`,
      delta: AT.map((_, k) => Math.round(K.disp[k]! - R.disp[k]!)),
    }),
  );
addDeltas(`결판 ${input.decided}`, full);
for (const p of args.includes("--also") ? opt("also").split(",") : []) {
  const inp = readInput(p);
  const g = gamesOf(inp);
  addDeltas(
    `결판 ${inp.decided}`,
    VARIANTS.map((v) => [fit(g.hList, g.bList, 0, v), fit(g.hList, g.bList, 1, v)] as const),
  );
}
const spread = AT.map((_, k) =>
  Math.round(Math.sqrt(sum(deltas.map((d) => d.delta[k]! ** 2)) / deltas.length)),
);
console.log(`\n수를 세는 방식마다 Δ(${AT.join(" · ")}):`);
for (const d of deltas)
  console.log(`  ${d.name.padEnd(22)} ${d.delta.map((x) => (x >= 0 ? "+" : "") + x).join(" · ")}`);
console.log(`  잣대 몫(제곱 평균, 1σ): ${spread.join(" · ")}`);

// ── 어느 방식이 아레나 결과를 잘 맞히나(§4.1 모형 오차 (2)) ────────────────────────────────
// 이웃 앵커 맞대결(P2 와 같은 쌍 · 같은 식)의 실제 점수를, 그 방식의 사람 닮음 차이(÷ 그 방식의 a)와 흑 이점으로 예측해
// 레이팅 눈금의 RMS 로 견준다. 부트스트랩(사람 · 봇 판째)으로 방식끼리의 차이가 잡음보다 큰지 본다.
const predicted: { name: string; yard: string; rms: number; sd: number; vsBest?: string }[] = [];
if (args.includes("--predict")) {
  const nb = (
    JSON.parse(readFileSync(resolve("content/bots/arena-scale.json"), "utf8")) as {
      neighbours: { a: string; b: string; actual: number; n: number }[];
    }
  ).neighbours;
  const KQ = Math.LN10 / 400;
  const BLACK = 31;
  const lg = (p: number) =>
    Math.log(Math.min(0.99, Math.max(0.01, p)) / (1 - Math.min(0.99, Math.max(0.01, p)))) / KQ;
  const rmsOf = (fx: ReturnType<typeof fit>) => {
    const H = new Map(fx.bots.map((x) => [x.bot, x.human]));
    const e: number[] = [];
    for (const r of nb) {
      const ha = H.get(r.a);
      const hb = H.get(r.b);
      if (ha === undefined || hb === undefined) continue;
      const d = (hb - ha) / fx.a;
      const pr = (A: number) => 1 / (1 + Math.exp(-KQ * (d + A)));
      e.push(lg((pr(BLACK) + pr(-BLACK)) / 2) - lg(r.actual));
    }
    return Math.sqrt(sum(e.map((x) => x * x)) / e.length);
  };
  const PB = Number(opt("predict-boot", "200"));
  const files = [opt("rows"), ...(args.includes("--also") ? opt("also").split(",") : [])];
  const reps: number[][] = [];
  const names: string[] = [];
  for (const p of files) {
    const inp = readInput(p);
    const g = gamesOf(inp);
    for (const v of VARIANTS)
      for (const y of [0, 1] as const) {
        const name = `결판 ${inp.decided} · ${v === "own" ? "잣대마다" : "모두 잰 수만"} · ${YARD[y]}`;
        names.push(name);
        const pts: number[] = [];
        for (let r = 0; r < PB; r++) {
          let seed = mix32(20261219, r);
          const rand = () => (seed = mix32(seed, 1)) / 2 ** 32;
          pts.push(rmsOf(fit(pick(g.hList, rand), pick(g.bList, rand), y, v)));
        }
        reps.push(pts);
        predicted.push({
          name,
          yard: YARD[y]!,
          rms: rmsOf(fit(g.hList, g.bList, y, v)),
          sd: sd(pts),
        });
      }
  }
  // 같은 씨앗이라 사람 · 봇 판 재표집이 파일 안에서 짝지어진다 — 가장 나은 방식과의 차이의 오차.
  const best = predicted.reduce((k, x, i) => (x.rms < predicted[k]!.rms ? i : k), 0);
  console.log(`\n이웃 맞대결 예측 RMS(레이팅 눈금, 부트스트랩 ${PB}번 · 1σ):`);
  predicted.forEach((x, i) => {
    const d = reps[i]!.map((v, j) => v - reps[best]![j]!);
    x.vsBest =
      i === best
        ? "가장 나음"
        : `+${(x.rms - predicted[best]!.rms).toFixed(0)} ± ${sd(d).toFixed(0)}`;
    console.log(`  ${x.name.padEnd(34)} ${x.rms.toFixed(0)} ± ${x.sd.toFixed(0)} · ${x.vsBest}`);
  });
}

const out = args.includes("--out") ? opt("out") : null;
if (out) {
  writeFileSync(
    resolve(out),
    JSON.stringify(
      {
        method: "docs/봇-대국-설계.md §8 P3, scripts/p3/cross.ts",
        decided: input.decided,
        visits: input.visits,
        humanGames: hList.length,
        botGames: bList.length,
        boot: BOOT,
        p2: P2,
        result,
        yardstick: {
          rule: "사용자 결정(2026-12-18): P2 직선을 그대로 두고, 수를 세는 방식마다의 Δ 의 제곱 평균을 표시 레이팅별 «잣대» 몫(1σ)으로 오차 예산에 넣어요. 점 사이는 직선으로 잇고 바깥은 끝값이에요.",
          display: AT,
          sd: spread,
          deltas,
        },
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`\n${out} 에 썼어요`);
}
