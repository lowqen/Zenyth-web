/**
 * 사다리 대국(`plans.ts` 의 ladder)의 레이팅표 — 공칭 순서가 지켜지는지, 이웃 간격이 ±200 안인지 본다(§4.4).
 *
 *   pnpm exec tsx scripts/arena/ladder.ts --in <games 폴더> [--plan gap-top] [--anchor 2000]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { sum } from "../b1h/bands";
import { fitElo } from "./elo";
import type { GameResult } from "./game";
import { GAP_LOW, GAP_TOP, LADDER, pairOf } from "./plans";

const args = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const dir = resolve(opt("in", "work/arena/ladder"));
const NAMES = { ladder: LADDER, "gap-low": GAP_LOW, "gap-top": GAP_TOP }[opt("plan", "ladder")]!;
const anchor = opt("anchor", "2000");
const games = (readdirSync(dir, { recursive: true }) as string[])
  .filter((f) => f.split(/[\\/]/).pop()!.startsWith("games-") && f.endsWith(".jsonl"))
  .flatMap((f) =>
    readFileSync(join(dir, f), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as GameResult),
  );
const fit = fitElo(
  games.map((g) => ({ ...g, pair: pairOf(g.id) })),
  anchor,
  Number(anchor.replace(/\D.*$/, "")),
);
const scoreOf = (a: string, b: string) => {
  const s = games.flatMap((g) =>
    g.black === a && g.white === b
      ? [g.score]
      : g.black === b && g.white === a
        ? [1 - g.score]
        : [],
  );
  return s.length ? `${((100 * sum(s)) / s.length).toFixed(0)}%` : "";
};
console.log(
  `${games.length}판 · 흑 이점 ${fit.blackAdvantage.toFixed(0)} ± ${(1.96 * fit.blackAdvantageSe).toFixed(0)}점`,
);
NAMES.forEach((n, i) => {
  const mine = games.filter((g) => g.black === n || g.white === n);
  if (!mine.length) return;
  const prev = NAMES[i - 1];
  const gap = prev && fit.rating.has(prev) ? fit.diff(n, prev) : null;
  const lapses = sum(
    mine.map((g) => g.lapses.filter((k) => (k % 2 === 0 ? g.black : g.white) === n).length),
  );
  console.log(
    `${n.padStart(6)}  ${fit.rating.get(n)!.toFixed(0).padStart(5)}` +
      (gap
        ? `  앞과 ${gap.elo >= 0 ? "+" : ""}${gap.elo.toFixed(0)} ± ${(1.96 * gap.se).toFixed(0)} (맞대결 ${scoreOf(n, prev!)})`
        : "") +
      `  · 평균 ${(sum(mine.map((g) => g.moves.length)) / mine.length).toFixed(0)}수 · 지각 실수 ${(lapses / mine.length).toFixed(2)}/판`,
  );
});
