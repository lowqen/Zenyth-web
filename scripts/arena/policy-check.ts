/**
 * 수 번호 곡선 확인(docs/봇-대국-설계.md §4.4)의 잡음을 줄인 판 — 같은 국면에서 곡선을 켠 봇과 끈 봇의 선택 확률
 * 전체로 초반 · 중반 · 끝의 손실 분포를 내고, 세 단계가 가리키는 사람 레이팅의 벌어짐을 견준다.
 * 오차는 대국 쌍을 다시 뽑는 부트스트랩의 95% 범위다.
 *
 *   pnpm exec tsx scripts/arena/policy-check.ts --games <games·scores 폴더> --in <policy 폴더> [--own] [--out 파일]
 *   --own   앵커마다 그 앵커가 둔 판의 국면만(기본은 세 앵커의 국면 모두)
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { seededRng } from "../../src/core/bots/rng";
import { fromKey } from "../../src/core/model/move";
import { sum } from "../b1h/bands";
import { estimator, lossCurve } from "../b1h/rating-from-loss";
import { anchor } from "./anchors";
import type { GameResult } from "./game";
import { PHASES, addLoss, emptyHist, lossOf, moveLoss, phaseOf } from "./loss";
import { CURVE_CHECK, pairOf } from "./plans";
import { choiceProbs } from "./policy-loss";
import type { PolicyRec } from "./policy-score";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const own = args.includes("--own");
const BOOT = 1000;
const read = <T>(dir: string, prefix: string): T[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith(prefix) && f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );
const human = JSON.parse(readFileSync(resolve("content/bots/human-stats.json"), "utf8")) as {
  scoring: { childOffset: number };
  bands: { rating: number; phaseHist: number[][] }[];
};
const offset = human.scoring.childOffset;
const centers = human.bands.map((b) => b.rating);
const est = PHASES.map((_, h) =>
  estimator(
    lossCurve(
      centers,
      human.bands.map((b) => b.phaseHist[h]!),
    ),
    600,
    3400,
  ),
);

const gamesDir = resolve(opt("games"));
const games = new Map(read<GameResult>(gamesDir, "games-").map((g) => [g.id, g]));
const pos = new Map(
  read<ScoreRec>(gamesDir, "scores-").flatMap((s) => s.p.map((p) => [`${s.id}:${p.i}`, p])),
);
const recs = read<PolicyRec>(resolve(opt("in")), "policy-");
console.log(`국면 ${recs.length}개 · 판 ${games.size}판`);

type Hist = number[][];
const zero = (): Hist => PHASES.map(emptyHist);
const add = (t: Hist, h: Hist) => h.forEach((row, p) => row.forEach((v, b) => (t[p]![b]! += v)));
const pct = (h: number[], from: number, to = h.length) =>
  (100 * sum(h.slice(from, to))) / sum(h) || 0;

const out: unknown[] = [];
for (const r of CURVE_CHECK) {
  const bots = { on: anchor(r), off: anchor(r, true) };
  const pairs = new Map<number, { on: Hist; off: Hist }>();
  /** 맞대 보기: 이 앵커가 실제로 둔 국면에서, 둔 수의 손실과 선택 확률로 낸 손실. */
  const played = { real: zero(), model: zero() };
  let lost = 0;
  let total = 0;
  for (const rec of recs) {
    const g = games.get(rec.id)!;
    const mover = rec.i % 2 === 0 ? g.black : g.white;
    const mine = mover === `${r}` || mover === `${r}-flat`;
    if (own && !mine) continue;
    const p = pos.get(`${rec.id}:${rec.i}`)!;
    const cands = rec.a[r]!.map(([k, ev, mate]) => ({ move: fromKey(k, 15), ev, mate }));
    if (!cands.length) continue;
    const loss = rec.a[r]!.map(([k]) => lossOf(p, k, rec.ch[k], offset));
    const pair = pairs.get(pairOf(rec.id)) ?? { on: zero(), off: zero() };
    pairs.set(pairOf(rec.id), pair);
    const h = phaseOf(rec.i);
    for (const side of ["on", "off"] as const) {
      const w = choiceProbs(bots[side], cands, rec.i);
      loss.forEach((d, i) => {
        total += w[i]!;
        if (d === null) lost += w[i]!;
        else {
          addLoss(pair[side][h]!, d, w[i]!);
          if (mover === (side === "on" ? `${r}` : `${r}-flat`)) addLoss(played.model[h]!, d, w[i]!);
        }
      });
    }
    if (mine) {
      const d = moveLoss(p, g.moves[rec.i]!, offset);
      if (d !== null) addLoss(played.real[h]!, d);
    }
  }
  const list = [...pairs.values()];
  const summary = (rows: typeof list) => {
    const one = (side: "on" | "off") => {
      const t = zero();
      for (const x of rows) add(t, x[side]);
      const R = t.map((h, k) => est[k]!(h));
      return { R, spread: Math.max(...R) - Math.min(...R), t };
    };
    return { on: one("on"), off: one("off") };
  };
  const base = summary(list);
  const rng = seededRng(r);
  const boot = Array.from({ length: BOOT }, () =>
    summary(list.map(() => list[Math.floor(rng.next() * list.length)]!)),
  );
  const ci = (f: (x: typeof base) => number): [number, number] => {
    const v = boot.map(f).sort((a, b) => a - b);
    return [v[Math.floor(0.025 * BOOT)]!, v[Math.ceil(0.975 * BOOT) - 1]!];
  };
  console.log(`\n앵커 ${r} · 값을 못 잰 선택 ${((100 * lost) / total).toFixed(1)}%`);
  for (const side of ["on", "off"] as const)
    console.log(
      `  곡선 ${side === "on" ? "켬" : "끔"}  ` +
        PHASES.map((p, q) => {
          const h = base[side].t[q]!;
          return `${p} ${base[side].R[q]} [${ci((x) => x[side].R[q]!).join("~")}] (${sum(h).toFixed(0)}국면, 최선 ${pct(h, 0, 1).toFixed(1)}%, δ≥0.5 ${pct(h, 4).toFixed(1)}%)`;
        }).join(" · ") +
        ` · 벌어짐 ${base[side].spread} [${ci((x) => x[side].spread).join("~")}]`,
    );
  const change = base.on.spread - base.off.spread;
  const gap = ci((x) => x.on.spread - x.off.spread);
  const shift = PHASES.map((_, q) => ({
    value: base.on.R[q]! - base.off.R[q]!,
    ci95: ci((x) => x.on.R[q]! - x.off.R[q]!),
  }));
  console.log(
    `  켬 − 끔: ` +
      PHASES.map((p, q) => `${p} ${shift[q]!.value} [${shift[q]!.ci95.join("~")}]`).join(" · ") +
      ` · 벌어짐 ${change} [${gap.join("~")}]`,
  );
  console.log(
    `  맞대 보기(실제로 둔 수 / 선택 확률) ` +
      PHASES.map(
        (p, q) =>
          `${p} 최선 ${pct(played.real[q]!, 0, 1).toFixed(0)}/${pct(played.model[q]!, 0, 1).toFixed(0)}% ` +
          `δ≥0.5 ${pct(played.real[q]!, 4).toFixed(0)}/${pct(played.model[q]!, 4).toFixed(0)}%`,
      ).join(" · "),
  );
  const side = (s: "on" | "off") => ({
    R: base[s].R,
    ci95: PHASES.map((_, q) => ci((x) => x[s].R[q]!)),
    spread: base[s].spread,
    hist: base[s].t.map((h) => h.map((v) => Math.round(v * 10) / 10)),
  });
  out.push({
    anchor: r,
    on: side("on"),
    off: side("off"),
    shift,
    spreadChange: { value: change, ci95: gap },
  });
}
if (opt("out")) writeFileSync(resolve(opt("out")), JSON.stringify(out, null, 1) + "\n");
