/**
 * 자유 렌주 흑 이점(docs/봇-대국-설계.md §4.5). `free` 대진표(가운데 한 점에서 자기 자신 · 바로 위 봇과)의 흑 점수를
 * 균형 개시로 잰 레이팅에 대어, 레이팅대마다 `P(흑 승) = logistic((R흑 − R백 + A) / 400)` 의 A 를 맞춘다.
 *
 *   pnpm exec tsx scripts/arena/free.ts --free work/arena/free \
 *     --games work/arena/ladder2,work/arena/gap-low,work/arena/gap-top,work/arena/scale [--out content/bots/free-renju.json]
 *
 * 레이팅 R 은 표시 레이팅(§4.1 1차 환산식)이다. 오차는 대국 쌍을 한 묶음으로 본 샌드위치 추정이다.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fitElo } from "./elo";
import type { GameResult } from "./game";
import { SCALE_LINE, toDisplay } from "./levels";
import { pairOf } from "./plans";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const read = (dir: string): GameResult[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith("games-") && f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as GameResult),
    );

const balanced = opt("games")
  .split(",")
  .flatMap((d) => read(resolve(d)));
const fit = fitElo(
  balanced.map((g) => ({ ...g, pair: pairOf(g.id) })),
  "2000",
  2000,
);
const R = (n: string) => {
  const r = fit.rating.get(n);
  if (r === undefined) throw new Error(`균형 개시 레이팅이 없어요: ${n}`);
  return toDisplay(r);
};
const games = read(resolve(opt("free", "work/arena/free")));

const BANDS: readonly [number, number][] = [
  [0, 1000],
  [1000, 1500],
  [1500, 2000],
  [2000, 2400],
  [2400, 9999],
];
const K = Math.LN10 / 400;
const logistic = (x: number) => 1 / (1 + Math.exp(-x));

interface Band {
  from: number;
  to: number;
  games: number;
  blackScore: number;
  /** 흑 이점(표시 레이팅 점수). 흑이 다 이기면 `null`, 대신 `atLeast`. */
  advantage: number | null;
  ci95: number | null;
  atLeast?: number;
}

const bands: Band[] = BANDS.map(([from, to]) => {
  const gs = games.filter((g) => {
    const m = (R(g.black) + R(g.white)) / 2;
    return m >= from && m < to;
  });
  const d = gs.map((g) => R(g.black) - R(g.white));
  const score = gs.reduce((s, g) => s + g.score, 0) / gs.length;
  const base = { from, to, games: gs.length, blackScore: score };
  if (score >= 1 - 1e-9) {
    // 다 이겼다: 95% 로 «흑 점수 ≥ 0.05^(1/쌍 수)» 인 가장 작은 A.
    const pairs = new Set(gs.map((g) => pairOf(g.id))).size;
    const p = 0.05 ** (1 / pairs);
    return { ...base, advantage: null, ci95: null, atLeast: Math.round(Math.log(p / (1 - p)) / K) };
  }
  let A = 0;
  for (let it = 0; it < 100; it++) {
    let g1 = 0;
    let h = 0;
    gs.forEach((g, i) => {
      const p = logistic(K * (d[i]! + A));
      g1 += (g.score - p) * K;
      h += p * (1 - p) * K * K;
    });
    const step = g1 / h;
    A += Math.max(-400, Math.min(400, step));
    if (Math.abs(step) < 1e-6) break;
  }
  let h = 0;
  const by = new Map<number, number>();
  gs.forEach((g, i) => {
    const p = logistic(K * (d[i]! + A));
    h += p * (1 - p) * K * K;
    by.set(pairOf(g.id), (by.get(pairOf(g.id)) ?? 0) + (g.score - p) * K);
  });
  const v = [...by.values()].reduce((s, u) => s + u * u, 0) / (h * h);
  return { ...base, advantage: Math.round(A), ci95: Math.round(1.96 * Math.sqrt(v)) };
});

const self = [...new Set(games.filter((g) => g.black === g.white).map((g) => g.black))].map((n) => {
  const gs = games.filter((g) => g.black === n && g.white === n);
  return {
    bot: n,
    display: Math.round(R(n)),
    games: gs.length,
    blackScore: Number((gs.reduce((s, g) => s + g.score, 0) / gs.length).toFixed(3)),
    distinct: new Set(gs.map((g) => g.moves.join(","))).size,
  };
});
self.sort((a, b) => a.display - b.display);

console.log(`자유 렌주 ${games.length}판 · 균형 개시 ${balanced.length}판`);
for (const b of bands)
  console.log(
    `${b.from}~${b.to === 9999 ? "" : b.to}  ${b.games}판  흑 점수 ${(100 * b.blackScore).toFixed(0)}%  ` +
      (b.advantage === null ? `A ≥ ${b.atLeast}` : `A = ${b.advantage} ± ${b.ci95}`),
  );
for (const s of self)
  console.log(
    `  ${s.bot.padStart(6)} (${s.display})  자기 자신과 흑 ${(100 * s.blackScore).toFixed(0)}% · 다른 수순 ${s.distinct}/${s.games}`,
  );

const out = opt("out");
if (out) {
  writeFileSync(
    resolve(out),
    JSON.stringify(
      {
        method: "docs/봇-대국-설계.md §4.5, scripts/arena/free.ts",
        opening: "흑 첫 수 가운데, 그 뒤 자유",
        scale: SCALE_LINE,
        games: games.length,
        bands,
        self,
      },
      null,
      1,
    ) + "\n",
  );
  console.log(`썼어요: ${out}`);
}
