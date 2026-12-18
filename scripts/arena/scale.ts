/**
 * 봇 점수 → 사람 레이팅 환산식(docs/봇-대국-설계.md §4.1 «1차 보정»). 두 가지를 견준다.
 *
 *   아레나: 모든 대국(사다리 · 틈 메우기 · scale)을 한 번에 Bradley-Terry 로 맞춘 봇 레이팅.
 *   사람 닮음: scale 대국에서 봇이 실제로 둔 수의 손실 분포가 가장 닮은 사람 레이팅(B1h 손실 곡선, 세 단계 함께).
 *
 * 사람 자료가 닿는 앵커로 `사람 = a × 아레나 + b` 를 맞추고, 직선 · 2000 에서 꺾인 직선 · 단조 스플라인을 앵커 하나씩
 * 떼어 두는 교차 검증으로 견준다. 오차는 대국 쌍을 다시 뽑는 부트스트랩(아레나와 손실을 함께), B1h 방법 검증, 앵커가
 * 직선에서 벗어나는 정도(잡음으로 설명되지 않는 몫)를 합친다.
 *
 *   pnpm exec tsx scripts/arena/scale.ts --games work/arena/ladder2,work/arena/gap-low,work/arena/gap-top,work/arena/scale \
 *     --scores work/arena/scale [--boot 1000] [--out content/bots/arena-scale.json]
 *
 * 4단계(§8 «4단계: 판단 규칙» P2): `--final` 이면 앵커 후보가 `FINAL` 의 L · `max` 밖 봇이고, 오차 예산을 미리 정한
 * 규칙대로 낸다 — √(부트스트랩² + 흩어짐² + 방법² + 무게² + 잣대²). 방법 몫은 앵커 수와 무관하게 √16 으로 나누고(앵커가
 * 같은 계열이라), 무게 몫은 60수 앞만 쓴 식과의 차이의 절반, 잣대 몫은 `--cross <1σ>` 또는 `--cross <p3-cross.json>`
 * (P3 결과, 표시 레이팅별 1σ 를 직선으로 잇고 바깥은 끝값). P3 전에는 95% 바닥 ±150 을 두고, `--cross` 를 주면 바닥을 걷는다.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sum } from "../b1h/bands";
import { lossBin } from "../b1h/rating-from-loss";
import { mix32 } from "../b1h/common";
import { fitElo, type Pairing } from "./elo";
import type { GameResult } from "./game";
import { HUMAN_PLY, centers, human, jointEstimator, plyBin } from "./human-loss";
import { PHASES, emptyHist, moveLoss, phaseOf } from "./loss";
import { FINAL, SCALE, pairOf } from "./plans";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const BOOT = Number(opt("boot", "1000"));
const ANCHOR = "2000";
/** 사람 자료가 닿는 범위: 가장 낮은 · 높은 레이팅대의 평균. 이 안의 앵커로만 맞춘다. */
const [LO, HI] = [centers[0]!, centers[centers.length - 1]!];
/** 꺾인 직선의 꺾는 점(M · H 경계). */
const KNOT = 2000;

const read = <T>(dir: string, prefix: string): T[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith(prefix) && f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );

const dirs = opt("games")
  .split(",")
  .map((d) => resolve(d));
const games = dirs.flatMap((d) => read<GameResult>(d, "games-"));
if (new Set(games.map((g) => g.id)).size !== games.length) throw new Error("판 번호가 겹쳐요");
const scores = new Map(read<ScoreRec>(resolve(opt("scores")), "scores-").map((s) => [s.id, s]));
const byId = new Map(games.map((g) => [g.id, g]));

// ── 사람 닮음: 쌍마다 봇별 · 단계별 손실 구간 수(무게 전) ──────────────────────────────────
type Hist = number[][];
const newHist = (): Hist => PHASES.map(emptyHist);
/** 쌍 → 봇 → 수 번호 구간마다 [단계, 손실 구간] 수. 무게는 봇 전체의 수 번호 분포로 나중에 준다. */
const posOf = new Map<number, Map<string, { ply: number; bin: number }[]>>();
const plyCount = new Map<string, number[]>();
let used = 0;
for (const [id, s] of scores) {
  const g = byId.get(id);
  if (!g) throw new Error(`채점만 있고 판이 없어요: ${id}`);
  const pair = pairOf(id);
  const m = posOf.get(pair) ?? new Map<string, { ply: number; bin: number }[]>();
  posOf.set(pair, m);
  for (const x of s.p) {
    const d = moveLoss(x, g.moves[x.i]!, human.scoring.childOffset);
    if (d === null) continue;
    const bot = x.i % 2 === 0 ? g.black : g.white;
    const rows = m.get(bot) ?? [];
    m.set(bot, rows);
    rows.push({ ply: x.i, bin: lossBin(d) });
    const c = plyCount.get(bot) ?? HUMAN_PLY.map(() => 0);
    plyCount.set(bot, c);
    c[plyBin(x.i)]!++;
    used++;
  }
}
/** 수 번호 구간마다 무게: 사람 기보 비율 ÷ 봇 비율. 합은 봇의 국면 수와 같게. */
const weightOf = new Map(
  [...plyCount].map(([bot, c]) => {
    const total = sum(c);
    const filled = HUMAN_PLY.map((h, i) => (c[i] ? h : 0));
    const hz = sum(filled);
    return [bot, c.map((n, i) => (n ? ((filled[i]! / hz) * total) / n : 0))];
  }),
);
const FINAL_MODE = args.includes("--final");
/** 잣대 몫(1σ)을 표시 레이팅으로. 숫자면 어디서나 같고, 파일이면 P3 의 `yardstick`(표시 · 1σ) 을 잇는다. */
const CROSS: ((display: number) => number) | null = (() => {
  const v = opt("cross");
  if (!v) return null;
  if (Number.isFinite(Number(v))) return () => Number(v);
  const y = (
    JSON.parse(readFileSync(resolve(v), "utf8")) as {
      yardstick: { display: number[]; sd: number[] };
    }
  ).yardstick;
  return (d: number) => {
    const xs = y.display;
    if (d <= xs[0]!) return y.sd[0]!;
    for (let i = 1; i < xs.length; i++)
      if (d <= xs[i]!)
        return (
          y.sd[i - 1]! + ((y.sd[i]! - y.sd[i - 1]!) * (d - xs[i - 1]!)) / (xs[i]! - xs[i - 1]!)
        );
    return y.sd.at(-1)!;
  };
})();
const CROSS_ARG = opt("cross") || null;
const scaleBots = (
  FINAL_MODE ? FINAL.filter((b) => !b.endsWith("L") && b !== "max") : SCALE
).filter((b) => plyCount.has(b));
const est = jointEstimator(1000, 3300, 5);

/**
 * 국면 무게: 사람 기보의 수 번호 비율(기본) · 무게 없이 · 60수 앞만(무게 있음). 뒤의 둘은 민감도 확인용이다. 봇의 긴
 * 비김 판은 사람 기보에 드문 쉬운 끝내기 국면이 많아, 무게 없이 재면 봇이 세 보일 수 있다.
 */
type Variant = "weighted" | "raw" | "cut60";
/** 쌍 목록(같은 쌍이 여러 번 나올 수 있다)으로 봇마다 무게를 준 손실 구간 수. */
function histsOf(pairs: readonly number[], variant: Variant): Map<string, Hist> {
  const out = new Map(scaleBots.map((b) => [b, newHist()]));
  for (const p of pairs)
    for (const [bot, rows] of posOf.get(p) ?? []) {
      const t = out.get(bot);
      const w = weightOf.get(bot);
      if (!t || !w) continue; // 앵커 후보가 아닌 봇(명단 · L)의 국면
      for (const r of rows)
        if (variant !== "cut60" || r.ply < 60)
          t[phaseOf(r.ply)]![r.bin]! += variant === "raw" ? 1 : w[plyBin(r.ply)]!;
    }
  return out;
}

// ── 아레나 ───────────────────────────────────────────────────────────────────────────────
const pairing = (g: GameResult): Pairing => ({ ...g, pair: pairOf(g.id) });
const allPairs = [...new Set(games.map((g) => pairOf(g.id)))];
const gamesOfPair = new Map<number, GameResult[]>();
// 제자리에 덧붙인다(예전의 펼쳐 복사는 판 수의 제곱이었다). 순서는 같다.
for (const g of games) {
  const list = gamesOfPair.get(pairOf(g.id));
  if (list) list.push(g);
  else gamesOfPair.set(pairOf(g.id), [g]);
}
/** 대진(두 봇)마다 쌍 목록 — 부트스트랩은 대진 안에서 쌍을 다시 뽑아 대진표의 모양을 지킨다. */
const strata = new Map<string, number[]>();
for (const p of allPairs) {
  const g = gamesOfPair.get(p)![0]!;
  const k = [g.black, g.white].sort().join("|");
  const list = strata.get(k);
  if (list) list.push(p);
  else strata.set(k, [p]);
}

function arena(pairs: readonly number[]) {
  const list: Pairing[] = [];
  pairs.forEach((p, k) =>
    gamesOfPair.get(p)!.forEach((g) => list.push({ ...pairing(g), pair: k })),
  );
  return fitElo(list, ANCHOR, Number(ANCHOR));
}

// ── 맞추는 식 ─────────────────────────────────────────────────────────────────────────────
interface Pt {
  x: number;
  y: number;
}
type Model = (pts: readonly Pt[]) => (x: number) => number;

function lsq(X: number[][], y: number[]): number[] {
  const n = X[0]!.length;
  const A = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j) => sum(X.map((r) => r[i]! * r[j]!))),
  );
  const b = Array.from({ length: n }, (_, i) => sum(X.map((r, k) => r[i]! * y[k]!)));
  for (let c = 0; c < n; c++)
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      for (let j = c; j < n; j++) A[r]![j]! -= f * A[c]![j]!;
      b[r]! -= f * b[c]!;
    }
  return b.map((v, i) => v / A[i]![i]!);
}
const line: Model = (pts) => {
  const [b, a] = lsq(
    pts.map((p) => [1, p.x]),
    pts.map((p) => p.y),
  );
  return (x) => a! * x + b!;
};
const lineAB = (pts: readonly Pt[]) => {
  const f = line(pts);
  const b = f(0);
  return { a: f(1) - b, b };
};
const hinge: Model = (pts) => {
  const [b, a, k] = lsq(
    pts.map((p) => [1, p.x, Math.max(0, p.x - KNOT)]),
    pts.map((p) => p.y),
  );
  return (x) => a! * x + b! + k! * Math.max(0, x - KNOT);
};
/** 단조 스플라인: 크기 순서로 PAVA(같은 값 묶음) → 묶음 평균점을 단조 3차 보간(Fritsch–Carlson), 바깥은 끝 기울기의 직선. */
const monotone: Model = (pts) => {
  const s = [...pts].sort((p, q) => p.x - q.x);
  const blocks: { x: number; y: number; n: number }[] = [];
  for (const p of s) {
    blocks.push({ x: p.x, y: p.y, n: 1 });
    while (blocks.length > 1 && blocks.at(-2)!.y >= blocks.at(-1)!.y) {
      const q = blocks.pop()!;
      const r = blocks.pop()!;
      const n = q.n + r.n;
      blocks.push({ x: (q.x * q.n + r.x * r.n) / n, y: (q.y * q.n + r.y * r.n) / n, n });
    }
  }
  if (blocks.length < 2) return () => blocks[0]!.y;
  const X = blocks.map((b) => b.x);
  const Y = blocks.map((b) => b.y);
  const d = X.slice(1).map((x, i) => (Y[i + 1]! - Y[i]!) / (x - X[i]!));
  const m = X.map((_, i) =>
    i === 0
      ? d[0]!
      : i === X.length - 1
        ? d.at(-1)!
        : d[i - 1]! * d[i]! <= 0
          ? 0
          : (d[i - 1]! + d[i]!) / 2,
  );
  for (let i = 0; i < d.length; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / d[i]!;
    const b = m[i + 1]! / d[i]!;
    const h = a * a + b * b;
    if (h > 9) {
      m[i] = (3 * a * d[i]!) / Math.sqrt(h);
      m[i + 1] = (3 * b * d[i]!) / Math.sqrt(h);
    }
  }
  return (x) => {
    if (x <= X[0]!) return Y[0]! + d[0]! * (x - X[0]!);
    if (x >= X.at(-1)!) return Y.at(-1)! + d.at(-1)! * (x - X.at(-1)!);
    let i = 0;
    while (x > X[i + 1]!) i++;
    const h = X[i + 1]! - X[i]!;
    const t = (x - X[i]!) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * Y[i]! +
      (t3 - 2 * t2 + t) * h * m[i]! +
      (-2 * t3 + 3 * t2) * Y[i + 1]! +
      (t3 - t2) * h * m[i + 1]!
    );
  };
};
const MODELS: [string, Model][] = [
  ["직선", line],
  [`${KNOT} 에서 꺾인 직선`, hinge],
  ["단조 스플라인", monotone],
];

/** 앵커 하나씩 떼어 두고 맞춘 식으로 그 앵커를 맞힌 오차. */
const loo = (pts: readonly Pt[], model: Model) =>
  pts.map((p, i) => p.y - model(pts.filter((_, j) => j !== i))(p.x));

// ── 계산 ─────────────────────────────────────────────────────────────────────────────────
function measure(pairs: readonly number[], variant: Variant = "weighted") {
  const elo = arena(pairs);
  const hists = histsOf(
    pairs.filter((p) => posOf.has(p)),
    variant,
  );
  return scaleBots.map((bot) => {
    const t = hists.get(bot)!;
    return {
      bot,
      arena: elo.rating.get(bot)!,
      human: est(t),
      phase: PHASES.map((_, q) => est(t, q)),
      n: sum(t.map(sum)),
    };
  });
}
const inRange = (y: number) => y >= LO && y <= HI;

const full = measure(allPairs);
const unweighted = measure(allPairs, "raw");
const cut60 = measure(allPairs, "cut60");
const fullElo = arena(allPairs);
const fitPts = (rows: typeof full): Pt[] =>
  rows.filter((r) => inRange(r.human)).map((r) => ({ x: r.arena, y: r.human }));
const pts = fitPts(full);
const fitBots = full.filter((r) => inRange(r.human)).map((r) => r.bot);

console.log(
  `대국 ${games.length}판 · 쌍 ${allPairs.length} · 채점 ${scores.size}판 · 쓴 국면 ${used}` +
    ` · 흑 이점 ${fullElo.blackAdvantage.toFixed(0)} ± ${(1.96 * fullElo.blackAdvantageSe).toFixed(0)}`,
);

// 부트스트랩: 대진마다 쌍을 다시 뽑아 아레나와 손실을 함께 다시 잰다.
const XS = Array.from({ length: 17 }, (_, i) => 1400 + 100 * i);
const boot: { rows: typeof full; ab: { a: number; b: number }; pred: number[][] }[] = [];
for (let r = 0; r < BOOT; r++) {
  let seed = mix32(20261212, r);
  const rand = () => (seed = mix32(seed, 1)) / 2 ** 32;
  const pairs = [...strata.values()].flatMap((ps) =>
    ps.map(() => ps[Math.floor(rand() * ps.length)]!),
  );
  const rows = measure(pairs);
  // 앵커는 전체 자료에서 고른 그대로 쓴다(뽑을 때마다 앵커가 바뀌지 않게).
  const p = rows.filter((x) => fitBots.includes(x.bot)).map((x) => ({ x: x.arena, y: x.human }));
  boot.push({
    rows,
    ab: lineAB(p),
    pred: MODELS.map(([, m]) => {
      const f = m(p);
      return XS.map(f);
    }),
  });
}
const sd = (v: readonly number[]) => {
  const m = sum(v) / v.length;
  return Math.sqrt(sum(v.map((x) => (x - m) ** 2)) / (v.length - 1));
};
const pct = (v: readonly number[], q: number) =>
  [...v].sort((a, b) => a - b)[Math.floor(q * (v.length - 1))]!;

const sdArena = new Map(scaleBots.map((b, i) => [b, sd(boot.map((x) => x.rows[i]!.arena))]));
const sdHuman = new Map(scaleBots.map((b, i) => [b, sd(boot.map((x) => x.rows[i]!.human))]));

console.log(
  "\n봇       아레나        사람 닮음(세 단계 함께)   초반 · 중반 · 끝      무게 없이 · 60수 앞만  국면",
);
for (const r of full) {
  const u = unweighted.find((x) => x.bot === r.bot)!;
  const c = cut60.find((x) => x.bot === r.bot)!;
  console.log(
    `${r.bot.padEnd(8)} ${r.arena.toFixed(0).padStart(5)} ± ${(1.96 * sdArena.get(r.bot)!).toFixed(0).padStart(3)}` +
      `   ${r.human.toFixed(0).padStart(5)} ± ${(1.96 * sdHuman.get(r.bot)!).toFixed(0).padStart(3)}${inRange(r.human) ? " " : "*"}` +
      `            ${r.phase.map((v) => v.toFixed(0)).join(" · ")}   ${u.human.toFixed(0).padStart(5)} · ${c.human.toFixed(0).padStart(5)}   ${r.n.toFixed(0)}`,
  );
}
console.log(`* 사람 자료 범위(${LO}~${HI}) 밖이라 맞추는 데 쓰지 않음`);

// 식 견주기
const rmse = (e: readonly number[]) => Math.sqrt(sum(e.map((v) => v * v)) / e.length);
const errs = MODELS.map(([, m]) => loo(pts, m));
console.log(`\n앵커 ${pts.length}개, 하나씩 떼어 둔 오차(RMSE)`);
MODELS.forEach(([name], k) => {
  const d = errs[0]!.map((e, i) => e * e - errs[k]![i]! * errs[k]![i]!);
  const md = sum(d) / d.length;
  const se = sd(d) / Math.sqrt(d.length);
  console.log(
    `  ${name}: ${rmse(errs[k]!).toFixed(0)}` +
      (k ? `  (직선보다 오차² 가 ${md.toFixed(0)} ± ${(2 * se).toFixed(0)} 작음)` : ""),
  );
});
const better = MODELS.map((_, k) => {
  if (!k) return false;
  const d = errs[0]!.map((e, i) => e * e - errs[k]![i]! * errs[k]![i]!);
  return sum(d) / d.length > (2 * sd(d)) / Math.sqrt(d.length);
});
/** 직선보다 확실히 나은 식이 있으면 그중 떼어 둔 오차가 가장 작은 것. */
const ruleChoice = better.reduce((k, ok, i) => (ok && rmse(errs[i]!) < rmse(errs[k]!) ? i : k), 0);
/**
 * `--model 직선`: 규칙이 고른 식 대신 이 식을 쓴다(규칙 예외, 까닭은 설계 문서에 적는다). 2026-12-15 P2 에서 꺾인 직선이
 * 규칙상 골라졌지만, 아래 끝은 사람 자료 바닥(1,421) · 위 끝은 5만 노드 한계에 기대 생긴 착시라 직선을 유지했다.
 */
const forced = opt("model") ? MODELS.findIndex(([n]) => n === opt("model")) : -1;
if (opt("model") && forced < 0) throw new Error(`모르는 식: ${opt("model")}`);
const chosen = forced >= 0 ? forced : ruleChoice;
if (forced >= 0 && forced !== ruleChoice)
  console.log(`규칙 예외: 규칙은 «${MODELS[ruleChoice]![0]}», ${MODELS[forced]![0]} 을 써요`);

// 오차
const { a, b } = lineAB(pts);
const fitted = MODELS[chosen]![1](pts);
const resid = pts.map((p) => p.y - fitted(p.x));
const noise =
  sum(fitBots.map((bot) => sdHuman.get(bot)! ** 2 + (a * sdArena.get(bot)!) ** 2)) / fitBots.length;
const dof = pts.length - (chosen === 1 ? 3 : 2);
const residVar = sum(resid.map((v) => v * v)) / dof;
/** 잡음으로 설명되지 않는 앵커의 흩어짐(1σ). 앵커 하나의 «사람 닮음»이 실제 세기와 어긋나는 정도다. */
const scatter = Math.sqrt(Math.max(0, residVar - noise));
const blk = human.validation.blocks.find((x) => x.games === 200)!.lossDistribution;
/** B1h 방법 검증(떼어 둔 선수, 200판 묶음): 치우침과 한 사람의 오차를 앵커 수로 나눈 몫. */
const method = Math.sqrt(blk.bias ** 2 + blk.rmse ** 2 / (FINAL_MODE ? 16 : pts.length));
const FLOOR = FINAL_MODE && CROSS !== null ? 0 : 150;
/** 무게 몫(4단계): 사람 비율 무게로 맞춘 식과 60수 앞만 쓴 식의 차이의 절반. */
const cutLine = line(
  cut60.filter((x) => fitBots.includes(x.bot)).map((x) => ({ x: x.arena, y: x.human })),
);
const weightTerm = (x: number) => Math.abs(cutLine(x) - fitted(x)) / 2;
const band = XS.map((x, i) => {
  const bs = sd(boot.map((r) => r.pred[chosen]![i]!));
  const tot = FINAL_MODE
    ? Math.sqrt(
        bs ** 2 + scatter ** 2 + method ** 2 + weightTerm(x) ** 2 + (CROSS?.(fitted(x)) ?? 0) ** 2,
      )
    : Math.sqrt(bs ** 2 + method ** 2 + scatter ** 2 / pts.length);
  return {
    arena: x,
    display: fitted(x),
    boot: bs,
    weight: weightTerm(x),
    ci95: Math.max(FLOOR, 1.96 * tot),
    raw95: 1.96 * tot,
  };
});
console.log(
  `\n직선: 사람 = ${a.toFixed(3)} × 아레나 + ${b.toFixed(0)}` +
    `   (부트스트랩 95%: a ${pct(
      boot.map((x) => x.ab.a),
      0.025,
    ).toFixed(3)}~${pct(
      boot.map((x) => x.ab.a),
      0.975,
    ).toFixed(3)},` +
    ` b ${pct(
      boot.map((x) => x.ab.b),
      0.025,
    ).toFixed(0)}~${pct(
      boot.map((x) => x.ab.b),
      0.975,
    ).toFixed(0)})`,
);
console.log(`고른 식: ${MODELS[chosen]![0]}`);
console.log(
  `앵커 흩어짐: 잔차 ${Math.sqrt(residVar).toFixed(0)} · 잡음 ${Math.sqrt(noise).toFixed(0)} · 남는 몫 ${scatter.toFixed(0)} (1σ)` +
    ` · 방법 검증 몫 ${method.toFixed(0)} (치우침 ${blk.bias}, 한 사람 ${blk.rmse})`,
);
console.log("아레나 → 표시  부트스트랩(1σ)  95% 범위(그대로 · 최소 ±150 적용)");
for (const r of band)
  console.log(
    `  ${r.arena}  ${r.display.toFixed(0).padStart(5)}  ${r.boot.toFixed(0).padStart(4)}   ±${r.raw95.toFixed(0)} · ±${r.ci95.toFixed(0)}`,
  );

// 민감도: 국면 무게를 바꿔도 식이 얼마나 움직이나(앵커는 같다).
const SENS = [1600, 2000, 2400, 2800];
const sensitivity = (
  [
    ["무게 없이", unweighted],
    ["60수 앞만", cut60],
  ] as const
).map(([name, rows]) => {
  const p = rows.filter((x) => fitBots.includes(x.bot)).map((x) => ({ x: x.arena, y: x.human }));
  const f = line(p);
  return { name, ab: lineAB(p), shift: SENS.map((x) => f(x) - line(pts)(x)) };
});
console.log(`\n민감도(직선, 아레나 ${SENS.join(" · ")} 에서 기본과의 차이)`);
for (const r of sensitivity)
  console.log(
    `  ${r.name}: a ${r.ab.a.toFixed(3)} · b ${r.ab.b.toFixed(0)} → ${r.shift.map((v) => (v >= 0 ? "+" : "") + v.toFixed(0)).join(" · ")}`,
  );

// 실수 분포로 예측한 아레나 승률과 실제 승률(§4.1 모형 오차 (2)): 이웃 앵커 맞대결.
const K = Math.LN10 / 400;
const pairRows: { a: string; b: string; actual: number; predicted: number; n: number }[] = [];
for (let i = 1; i < scaleBots.length; i++) {
  const [p, q] = [scaleBots[i - 1]!, scaleBots[i]!];
  const gs = games.filter(
    (g) => (g.black === p && g.white === q) || (g.black === q && g.white === p),
  );
  const actual = sum(gs.map((g) => (g.black === q ? g.score : 1 - g.score))) / gs.length;
  const hp = full.find((r) => r.bot === p)!.human;
  const hq = full.find((r) => r.bot === q)!.human;
  // 사람 닮음 차이를 아레나 눈금으로 옮겨(÷ a) 흑 이점을 반씩 넣고 예측.
  const diff = (hq - hp) / a;
  const pr = (A: number) => 1 / (1 + Math.exp(-K * (diff + A)));
  const predicted = (pr(fullElo.blackAdvantage) + pr(-fullElo.blackAdvantage)) / 2;
  pairRows.push({ a: p, b: q, actual, predicted, n: gs.length });
}
const logit = (p: number) =>
  Math.log(Math.min(0.99, Math.max(0.01, p)) / (1 - Math.min(0.99, Math.max(0.01, p)))) / K;
const pairErr = pairRows.map((r) => logit(r.predicted) - logit(r.actual));
/** 잡음만으로 기대되는 RMS: 두 봇의 사람 닮음 오차(÷ a)와 맞대결 점수의 이항 오차. */
const pairNoise = Math.sqrt(
  sum(
    pairRows.map((r) => {
      const p = Math.min(0.95, Math.max(0.05, r.actual));
      const se = Math.sqrt((p * (1 - p)) / r.n) / (p * (1 - p) * K);
      return (sdHuman.get(r.a)! ** 2 + sdHuman.get(r.b)! ** 2) / a ** 2 + se ** 2;
    }),
  ) / pairRows.length,
);
console.log(
  `\n이웃 맞대결: 실수 분포로 예측한 점수와 실제(아래 봇 기준 위 봇 점수), 레이팅 차로 RMS ${rmse(pairErr).toFixed(0)} · 잡음만이면 약 ${pairNoise.toFixed(0)}`,
);
for (const r of pairRows)
  console.log(
    `  ${r.a} → ${r.b}: 실제 ${(100 * r.actual).toFixed(0)}% · 예측 ${(100 * r.predicted).toFixed(0)}% (${r.n}판)`,
  );

if (opt("out"))
  writeFileSync(
    resolve(opt("out")),
    JSON.stringify(
      {
        method: "docs/봇-대국-설계.md §4.1 1차 보정, scripts/arena/scale.ts",
        games: games.length,
        scoredGames: scores.size,
        positions: used,
        boot: BOOT,
        humanRange: [LO, HI],
        line: {
          a: +a.toFixed(4),
          b: +b.toFixed(1),
          a95: [
            pct(
              boot.map((x) => x.ab.a),
              0.025,
            ),
            pct(
              boot.map((x) => x.ab.a),
              0.975,
            ),
          ].map((v) => +v.toFixed(4)),
          b95: [
            pct(
              boot.map((x) => x.ab.b),
              0.025,
            ),
            pct(
              boot.map((x) => x.ab.b),
              0.975,
            ),
          ].map((v) => +v.toFixed(1)),
        },
        chosen: MODELS[chosen]![0],
        ...(forced >= 0 && forced !== ruleChoice ? { ruleChoice: MODELS[ruleChoice]![0] } : {}),
        looRmse: Object.fromEntries(MODELS.map(([n], k) => [n, +rmse(errs[k]!).toFixed(1)])),
        error: {
          residual: +Math.sqrt(residVar).toFixed(1),
          noise: +Math.sqrt(noise).toFixed(1),
          scatter: +scatter.toFixed(1),
          method: +method.toFixed(1),
          floor95: FLOOR,
          neighbourRms: +rmse(pairErr).toFixed(1),
          neighbourNoise: +pairNoise.toFixed(1),
        },
        ...(FINAL_MODE
          ? {
              budget: {
                method: "√(부트스트랩² + 흩어짐² + 방법² + 무게² + 잣대²)",
                cross: CROSS_ARG,
              },
            }
          : {}),
        band: band.map((r) => ({
          arena: r.arena,
          display: Math.round(r.display),
          boot: Math.round(r.boot),
          ...(FINAL_MODE ? { weight: Math.round(r.weight) } : {}),
          ...(CROSS ? { cross: Math.round(CROSS(r.display)) } : {}),
          ci95: Math.round(r.ci95),
        })),
        sensitivity: sensitivity.map((r) => ({
          name: r.name,
          a: +r.ab.a.toFixed(4),
          b: +r.ab.b.toFixed(1),
          shiftAt: Object.fromEntries(SENS.map((x, i) => [x, Math.round(r.shift[i]!)])),
        })),
        anchors: full.map((r) => ({
          bot: r.bot,
          arena: Math.round(r.arena),
          arenaSd: Math.round(sdArena.get(r.bot)!),
          human: r.human,
          humanSd: Math.round(sdHuman.get(r.bot)!),
          phase: r.phase,
          unweighted: unweighted.find((x) => x.bot === r.bot)!.human,
          before60: cut60.find((x) => x.bot === r.bot)!.human,
          positions: Math.round(r.n),
          used: fitBots.includes(r.bot),
        })),
        neighbours: pairRows.map((r) => ({
          ...r,
          actual: +r.actual.toFixed(3),
          predicted: +r.predicted.toFixed(3),
        })),
      },
      null,
      1,
    ) + "\n",
  );
