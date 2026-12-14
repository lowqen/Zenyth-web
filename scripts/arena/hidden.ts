/**
 * 두 번째 잣대: 숨은 위협 응수(4단계 P2, docs/봇-대국-설계.md §8 «4단계: 판단 규칙»). 봇이 채점된 국면에서 «상대의
 * 마지막 수에 모양 위협이 없고 결판 전인데 기준 엔진의 여섯 후보 안에 지는 수(−M)가 있는» 국면을 B1h 와 같은 규칙
 * (`scripts/b1h/stats.ts` 의 `hidden`)으로 세고, 지는 수를 둔 비율을 사람 레이팅대 표(`human-stats.json` 의
 * `threats.hidden`, 짧음 · 중간)에 대어 사람 레이팅을 낸다(이항 최대우도, 레이팅대 가운데 사이는 직선 보간).
 * 손실 분포로 낸 사람 닮음(`scale.ts --out` 의 `anchors`)과 견줘, 평균 차이가 2 SE 를 넘으면 그 차이를 «잣대» 몫에 넣는다.
 *
 *   pnpm exec tsx scripts/arena/hidden.ts --games work/arena/final --scores work/arena/score \
 *     --scale work/arena/scale-final.json [--boot 500] [--out work/arena/hidden.json]
 *
 * `--scale` 없이 `--all` 이면 모든 봇의 놓침과 닮은 레이팅(대진 쌍 부트스트랩 95%)을 내요(사람 닮음 점검,
 * `human-check.ts`). 사람 표의 끝(약 1,450 · 2,850)에서 잘려요.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Grid, colorToMove } from "../../src/core/bots/grid";
import { MATE_VALUE, rawValue } from "../../src/core/bots/values";
import { fromKey } from "../../src/core/model/move";
import { EV_SCALE } from "../../src/core/bots/values";
import { mix32, type SearchRec } from "../b1h/common";
import { shapeResponse } from "../b1h/response";
import type { GameResult } from "./game";
import { pairOf } from "./plans";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const BOOT = Number(opt("boot", "500"));
const DECIDED = Math.log(19) * EV_SCALE;
const LOST = -15_000;
const LENGTHS = ["short", "medium"] as const;

const read = <T>(dir: string, prefix: string): T[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith(prefix) && f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );
const games = new Map(
  opt("games")
    .split(",")
    .flatMap((d) => read<GameResult>(resolve(d), "games-"))
    .map((g) => [g.id, g]),
);
const scores = read<ScoreRec>(resolve(opt("scores")), "scores-");
const raw = ([k, ev, mate]: SearchRec["c"][number]) => rawValue({ move: fromKey(k, 15), ev, mate });

/** 쌍 → 봇 → [길이(0 짧음 · 1 중간), 놓침] 목록. */
const byPair = new Map<number, Map<string, [number, number][]>>();
for (const s of scores) {
  const g = games.get(s.id);
  if (!g) continue;
  const grid = new Grid(15);
  let placed = 0;
  for (const p of s.p) {
    for (; placed < p.i; placed++) {
      const m = fromKey(g.moves[placed]!, 15);
      grid.set(m.x, m.y, colorToMove(placed));
    }
    if (!p.f || p.f.c.length < 2 || p.i < 2) continue;
    const v = p.f.c.map(raw);
    const best = Math.max(...v);
    const worst = Math.min(...v);
    if (best <= -DECIDED || best >= DECIDED || worst > LOST) continue;
    const played = g.moves[p.i]!;
    const r = shapeResponse(
      grid,
      fromKey(g.moves[p.i - 1]!, 15),
      colorToMove(p.i),
      fromKey(played, 15),
      fromKey(g.moves[p.i - 2]!, 15),
    );
    if (r.cls) continue;
    const moves = Math.ceil((worst + MATE_VALUE) / 20);
    if (moves >= 9) continue;
    const at = p.f.c.findIndex((c) => c[0] === played);
    const own = at >= 0 ? v[at]! : p.ch?.c.length ? -raw(p.ch.c[0]!) : null;
    if (own === null) continue;
    const bot = p.i % 2 === 0 ? g.black : g.white;
    const m = byPair.get(pairOf(s.id)) ?? new Map<string, [number, number][]>();
    byPair.set(pairOf(s.id), m);
    const rows = m.get(bot) ?? [];
    m.set(bot, rows);
    rows.push([moves < 5 ? 0 : 1, own <= LOST ? 1 : 0]);
  }
}

// 사람 표: 레이팅대 가운데(끝 구간은 100 폭으로 본다) → 놓침 비율.
const human = (
  JSON.parse(readFileSync(resolve("content/bots/human-stats.json"), "utf8")) as {
    threats: {
      hidden: Record<
        string,
        { from: number | null; to: number | null; n: number; missRate: number }[]
      >;
    };
  }
).threats.hidden;
const curve = LENGTHS.map((l) =>
  human[l]!.filter((b) => b.n >= 50).map((b) => ({
    r: b.from === null ? b.to! - 50 : b.to === null ? b.from + 50 : (b.from + b.to) / 2,
    p: Math.min(0.99, Math.max(0.005, b.missRate)),
  })),
);
const rateAt = (l: number, r: number) => {
  const c = curve[l]!;
  if (r <= c[0]!.r) return c[0]!.p;
  if (r >= c.at(-1)!.r) return c.at(-1)!.p;
  const i = c.findIndex((x) => x.r >= r);
  const t = (r - c[i - 1]!.r) / (c[i]!.r - c[i - 1]!.r);
  return c[i - 1]!.p + t * (c[i]!.p - c[i - 1]!.p);
};
const LO = Math.min(...curve.map((c) => c[0]!.r));
const HI = Math.max(...curve.map((c) => c.at(-1)!.r));
/** 길이별 [기회, 놓침] → 최대우도 레이팅(10점 격자). */
function estimate(t: number[][]): number {
  let bestR = LO;
  let bestL = -Infinity;
  for (let r = LO; r <= HI; r += 10) {
    let ll = 0;
    for (let l = 0; l < 2; l++) {
      const p = rateAt(l, r);
      ll += t[l]![1]! * Math.log(p) + (t[l]![0]! - t[l]![1]!) * Math.log(1 - p);
    }
    if (ll > bestL) [bestL, bestR] = [ll, r];
  }
  return bestR;
}
const tally = (pairs: readonly number[]) => {
  const out = new Map<string, number[][]>();
  for (const p of pairs)
    for (const [bot, rows] of byPair.get(p) ?? []) {
      const t = out.get(bot) ?? [
        [0, 0],
        [0, 0],
      ];
      out.set(bot, t);
      for (const [l, miss] of rows) {
        t[l]![0]!++;
        t[l]![1]! += miss;
      }
    }
  return out;
};

if (args.includes("--all")) {
  const pairs = [...byPair.keys()];
  const full = tally(pairs);
  const boot = new Map<string, number[]>();
  for (let r = 0; r < BOOT; r++) {
    let seed = mix32(20261214, r);
    const rand = () => (seed = mix32(seed, 1)) / 2 ** 32;
    for (const [b, t] of tally(pairs.map(() => pairs[Math.floor(rand() * pairs.length)]!)))
      boot.set(b, [...(boot.get(b) ?? []), estimate(t)]);
  }
  const rows = [...full].map(([bot, t]) => {
    const xs = (boot.get(bot) ?? []).sort((a, b) => a - b);
    return {
      bot,
      hidden: estimate(t),
      ci: [xs[Math.floor(0.025 * xs.length)] ?? NaN, xs[Math.floor(0.975 * xs.length)] ?? NaN],
      short: t[0]!,
      medium: t[1]!,
    };
  });
  for (const r of rows)
    console.log(
      `${r.bot.padEnd(28)} ${String(r.short[1]).padStart(4)}/${String(r.short[0]).padEnd(5)} ${String(r.medium[1]).padStart(4)}/${String(r.medium[0]).padEnd(5)} ${r.hidden} [${r.ci[0]}~${r.ci[1]}]`,
    );
  const out = opt("out");
  if (out)
    writeFileSync(
      resolve(out),
      JSON.stringify({ method: "scripts/arena/hidden.ts --all", lo: LO, hi: HI, rows }, null, 1) +
        "\n",
    );
  process.exit(0);
}

const scale = JSON.parse(readFileSync(resolve(opt("scale")), "utf8")) as {
  anchors: { bot: string; human: number; humanSd: number; used: boolean }[];
};
const anchors = scale.anchors.filter((a) => a.used);
const pairs = [...byPair.keys()];
const full = tally(pairs);
const boots = Array.from({ length: BOOT }, (_, r) => {
  let seed = mix32(20261213, r);
  const rand = () => (seed = mix32(seed, 1)) / 2 ** 32;
  const t = tally(pairs.map(() => pairs[Math.floor(rand() * pairs.length)]!));
  return new Map(anchors.map((a) => [a.bot, t.has(a.bot) ? estimate(t.get(a.bot)!) : NaN]));
});
const sd = (v: number[]) => {
  const ok = v.filter((x) => Number.isFinite(x));
  const m = ok.reduce((s, x) => s + x, 0) / ok.length;
  return Math.sqrt(ok.reduce((s, x) => s + (x - m) ** 2, 0) / (ok.length - 1));
};
const rows = anchors
  .filter((a) => full.has(a.bot))
  .map((a) => {
    const t = full.get(a.bot)!;
    const h = estimate(t);
    return {
      bot: a.bot,
      loss: a.human,
      lossSd: a.humanSd,
      hidden: h,
      hiddenSd: Math.round(sd(boots.map((b) => b.get(a.bot)!))),
      short: t[0]!,
      medium: t[1]!,
      diff: h - a.human,
    };
  });
// 평균 차이와 그 SE(앵커마다 두 잡음을 합쳐 역분산 무게).
const w = rows.map((r) => 1 / (r.lossSd ** 2 + r.hiddenSd ** 2));
const mean = rows.reduce((s, r, i) => s + w[i]! * r.diff, 0) / w.reduce((s, x) => s + x, 0);
const se = Math.sqrt(1 / w.reduce((s, x) => s + x, 0));
const systematic = Math.abs(mean) > 2 * se ? Math.abs(mean) : 0;

console.log("봇            손실 분포     숨은 위협(짧음 · 중간 놓침/기회)          차이");
for (const r of rows)
  console.log(
    `${r.bot.padEnd(13)} ${String(r.loss).padStart(5)} ± ${String(r.lossSd).padStart(3)}   ${String(r.hidden).padStart(5)} ± ${String(r.hiddenSd).padStart(3)}  (${r.short[1]}/${r.short[0]} · ${r.medium[1]}/${r.medium[0]})   ${r.diff >= 0 ? "+" : ""}${r.diff}`,
  );
console.log(
  `\n평균 차이(숨은 위협 − 손실 분포) ${mean.toFixed(0)} ± ${(2 * se).toFixed(0)}(2 SE) → «잣대» 몫에 ${systematic.toFixed(0)}`,
);
const out = opt("out");
if (out)
  writeFileSync(
    resolve(out),
    JSON.stringify({ method: "scripts/arena/hidden.ts", mean, se, systematic, rows }, null, 1) +
      "\n",
  );
