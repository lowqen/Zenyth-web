/**
 * 수 번호 곡선 확인(docs/봇-대국-설계.md §4.4) — 곡선을 켠 앵커와 끈 앵커의 대국을 읽어 두 가지를 낸다.
 *   1. 켠 봇 − 끈 봇의 레이팅 차이
 *   2. 초반 · 중반 · 끝의 손실 분포가 가리키는 사람 레이팅과, 세 값의 벌어짐(가장 높은 값 − 가장 낮은 값)
 * 오차는 대국 쌍을 다시 뽑는 부트스트랩의 95% 범위다.
 *
 *   pnpm exec tsx scripts/arena/curve-check.ts --in work/arena/curve-check [--out work/arena/curve-check.json]
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { seededRng } from "../../src/core/bots/rng";
import { sum } from "../b1h/bands";
import { estimator, lossCurve } from "../b1h/rating-from-loss";
import { fitElo } from "./elo";
import type { GameResult } from "./game";
import { PHASES, addLoss, emptyHist, moveLoss, phaseOf } from "./loss";
import { CURVE_CHECK, pairOf, plan } from "./plans";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const dir = resolve(opt("in", "work/arena/curve-check"));
const BOOT = 400;

interface HumanStats {
  scoring: { childOffset: number };
  bands: { rating: number; phaseHist: number[][] }[];
}
const human = JSON.parse(
  readFileSync(resolve("content/bots/human-stats.json"), "utf8"),
) as HumanStats;
const est = PHASES.map((_, h) =>
  estimator(
    lossCurve(
      human.bands.map((b) => b.rating),
      human.bands.map((b) => b.phaseHist[h]!),
    ),
    600,
    3400,
  ),
);

const read = <T>(prefix: string): T[] =>
  readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );
const games = new Map(read<GameResult>("games-").map((g) => [g.id, g]));
const scores = new Map(read<ScoreRec>("scores-").map((s) => [s.id, s]));
const specs = plan(opt("plan", "curve-check"));
const missing = specs.filter((g) => !games.has(g.id) || !scores.has(g.id)).length;
if (missing) console.log(`주의: ${missing}판이 빠졌어요`);

/** 쌍마다 [봇][단계] 손실 구간 수. */
interface PairRec {
  games: GameResult[];
  hist: Map<string, number[][]>;
}
const out: unknown[] = [];
const pct = (h: number[], from: number) => (100 * sum(h.slice(from))) / sum(h);
for (const r of CURVE_CHECK) {
  const on = `${r}`;
  const off = `${r}-flat`;
  const pairs = new Map<number, PairRec>();
  for (const s of specs) {
    const g = games.get(s.id);
    const sc = scores.get(s.id);
    if (!g || !sc || (g.black !== on && g.white !== on)) continue;
    const p = pairs.get(pairOf(g.id)) ?? {
      games: [],
      hist: new Map([on, off].map((b) => [b, PHASES.map(emptyHist)])),
    };
    p.games.push(g);
    for (const x of sc.p) {
      const d = moveLoss(x, g.moves[x.i]!, human.scoring.childOffset);
      if (d !== null) addLoss(p.hist.get(x.i % 2 === 0 ? g.black : g.white)![phaseOf(x.i)]!, d);
    }
    pairs.set(pairOf(g.id), p);
  }
  const list = [...pairs.values()];
  if (!list.length) continue;
  const all = list.flatMap((p) => p.games);
  const elo = fitElo(
    all.map((g) => ({ black: g.black, white: g.white, score: g.score, pair: pairOf(g.id) })),
    off,
  );
  const d = elo.diff(on, off);
  const total = (bot: string, rows: PairRec[]) =>
    PHASES.map((_, h) => {
      const t = emptyHist();
      for (const p of rows) p.hist.get(bot)![h]!.forEach((v, b) => (t[b]! += v));
      return t;
    });
  const summary = (rows: PairRec[]) => {
    const one = (bot: string) => {
      const R = total(bot, rows).map((h, k) => est[k]!(h));
      return { R, spread: Math.max(...R) - Math.min(...R) };
    };
    return { on: one(on), off: one(off) };
  };
  const base = summary(list);
  const rng = seededRng(r);
  const boot = Array.from({ length: BOOT }, () =>
    summary(list.map(() => list[Math.floor(rng.next() * list.length)]!)),
  );
  const ci = (f: (x: typeof base) => number) => {
    const v = boot.map(f).sort((a, b) => a - b);
    return [v[Math.floor(0.025 * BOOT)]!, v[Math.ceil(0.975 * BOOT) - 1]!];
  };
  console.log(
    `\n앵커 ${r}: ${all.length}판 · 평균 ${(sum(all.map((g) => g.moves.length)) / all.length).toFixed(0)}수 · ` +
      `비김 ${all.filter((g) => g.score === 0.5).length} · 켠 봇 − 끈 봇 ${d.elo.toFixed(0)} ± ${(1.96 * d.se).toFixed(0)}점 · ` +
      `흑 이점 ${elo.blackAdvantage.toFixed(0)} ± ${(1.96 * elo.blackAdvantageSe).toFixed(0)}점`,
  );
  for (const [label, bot, k] of [
    ["곡선 켬", on, "on"],
    ["곡선 끔", off, "off"],
  ] as const) {
    const h = total(bot, list);
    console.log(
      `  ${label}  ` +
        PHASES.map((p, q) => {
          const [lo, hi] = ci((x) => x[k].R[q]!);
          return `${p} ${base[k].R[q]} [${lo}~${hi}] (${sum(h[q]!)}수, 최선 ${(100 - pct(h[q]!, 1)).toFixed(0)}%, δ≥0.5 ${pct(h[q]!, 4).toFixed(0)}%)`;
        }).join(" · ") +
        ` · 벌어짐 ${base[k].spread} [${ci((x) => x[k].spread).join("~")}]`,
    );
  }
  const gap = ci((x) => x.on.spread - x.off.spread);
  console.log(`  벌어짐 변화(켬 − 끔) ${base.on.spread - base.off.spread} [${gap.join("~")}]`);
  out.push({
    anchor: r,
    games: all.length,
    eloOnMinusOff: { elo: Math.round(d.elo), ci95: Math.round(1.96 * d.se) },
    on: base.on,
    off: base.off,
    spreadChange: { value: base.on.spread - base.off.spread, ci95: gap },
  });
}
if (opt("out", "")) writeFileSync(resolve(opt("out", "")), JSON.stringify(out, null, 1) + "\n");
