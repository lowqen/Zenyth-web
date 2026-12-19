/**
 * 알려진 문제 고치기(2026-12-19, docs/봇-대국-설계.md §8 «4단계» 남은 문제)의 세기 맞추기. `fix2` 대진표의 판을 앵커 표
 * (`arena-anchors.json`, 4단계 final 값)에 고정해 맞춘다 — `final` 판 전체가 없어도(개발 PC 밖, Actions) 같은 척도로 잰다.
 *
 *   pnpm exec tsx scripts/arena/fix2.ts --games work/fix2/fix2 [--profile work/fix2/profile.json]
 *     [--write 21=2440x5g,22=2800x5s0.07g]
 *
 *  - 후보(앵커 표에 없는 `FIX2_BOTS`)는 앵커를 모두 고정하고 함께 맞춰요.
 *  - 지금 봇(앵커 표에 있는 `FIX2_BOTS`)은 하나씩 «그 봇만 풀고» 자기 판(후보와 둔 판 빼고)으로 다시 재, 표의 값을
 *    되찾는지 봐요(이 방법의 점검).
 *  - `--profile`: `profile.ts --no-human --json` 의 균형 개시 중반(15~29수) 터짐 비율과 95%. 사람 곡선(`work/b1h/agg`)
 *    없이 견주는 대리 잣대예요: 사람 곡선은 레이팅이 오를수록 터짐이 줄어서, 비율이 통과한 20단계(`2319g`) 이하면
 *    닮은 레이팅도 그 이상이에요.
 *  - `--write`: 그 단계의 정의 · 레이팅을 `engine-levels.json` 에, 새 봇의 아레나 값을 `arena-anchors.json` 에 써요.
 *    `levels.ts` 의 `LEVELS` 를 먼저 고쳐 둬야 해요(사람이 보고 커밋).
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBot, type BotDefinition } from "../../src/core/bots/definition";
import { arenaBot } from "./anchors";
import { fitEloFixed, type Pairing } from "./elo";
import type { GameResult } from "./game";
import { LEVELS, SCALE_LINE, toDisplay } from "./levels";
import { ANCHOR_TABLE, FIX2_BOTS, assertFreshAnchors, currentDef, pairOf, plan } from "./plans";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TOLERANCE = 50;
/** 이번에 정의를 바꾼 단계의 판본(final-fix 는 5). */
const FIX2_VERSION = 6;
const r0 = (x: number) => Math.round(x);
const sgn = (x: number) => (x >= 0 ? `+${r0(x)}` : `${r0(x)}`);

const ids = new Set(plan("fix2").map((g) => g.id));
const games: GameResult[] = opt("games")
  .split(",")
  .filter(Boolean)
  .flatMap((d) =>
    (readdirSync(resolve(d), { recursive: true }) as string[])
      .filter((f) => /^games-\d+\.jsonl$/.test(f.split(/[\\/]/).pop()!))
      .flatMap((f) =>
        readFileSync(join(resolve(d), f), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as GameResult),
      ),
  )
  .filter((g) => ids.has(g.id));
const pairings: Pairing[] = games.map((g) => ({ ...g, pair: pairOf(g.id) }));
console.log(`fix2 판 ${games.length} / ${ids.size}`);

const table = new Map(Object.entries(ANCHOR_TABLE.ratings).map(([n, r]) => [n, r.arena]));
const opponents = [...new Set(games.flatMap((g) => [g.black, g.white]))].filter(
  (n) => !FIX2_BOTS.some((x) => x.bot === n),
);
assertFreshAnchors([...opponents, ...FIX2_BOTS.map((x) => x.bot).filter((n) => table.has(n))]);
const A = ANCHOR_TABLE.blackAdvantage;
const fresh = FIX2_BOTS.map((x) => x.bot).filter((n) => !table.has(n));
const cand = fitEloFixed(pairings, table, A);

interface Row {
  bot: string;
  arena: number;
  se: number;
  games: number;
  display: number;
  ci: number;
  /** 표의 값(지금 봇만). */
  was?: number;
}
const count = (n: string) => games.filter((g) => g.black === n || g.white === n).length;
const rows: Row[] = FIX2_BOTS.map(({ bot }) => {
  if (fresh.includes(bot)) {
    const arena = cand.rating.get(bot)!;
    const se = cand.se.get(bot)!;
    return {
      bot,
      arena,
      se,
      games: count(bot),
      display: toDisplay(arena),
      ci: 1.96 * se * SCALE_LINE.a,
    };
  }
  const fixed = new Map(table);
  fixed.delete(bot);
  const own = pairings.filter(
    (g) =>
      (g.black === bot || g.white === bot) && !fresh.includes(g.black) && !fresh.includes(g.white),
  );
  const f = fitEloFixed(own, fixed, A);
  const arena = f.rating.get(bot)!;
  const se = f.se.get(bot)!;
  return {
    bot,
    arena,
    se,
    games: own.length,
    display: toDisplay(arena),
    ci: 1.96 * se * SCALE_LINE.a,
    was: table.get(bot)!,
  };
});

const goal = (bot: string) => {
  const l = LEVELS.find((x) => x.bot === bot);
  if (l) return { level: l.level, target: l.target };
  const g = FIX2_BOTS.find((x) => x.bot === bot)!.guess;
  const near = LEVELS.filter((x) => x.target !== null).sort(
    (p, q) => Math.abs(toDisplay(g) - p.target!) - Math.abs(toDisplay(g) - q.target!),
  )[0]!;
  return { level: near.level, target: near.target };
};

type Prof = Record<string, { n: number; even: number; burst: number; burstCi: [number, number] }>;
const prof: Prof | null = opt("profile")
  ? (JSON.parse(readFileSync(resolve(opt("profile")), "utf8")) as Prof)
  : null;
const mid = (bot: string) => prof?.[`bal|${bot}|1`];
const pc = (x: number) => (100 * x).toFixed(1);

console.log(
  `\n봇               단계  목표 |  아레나 ± 1σ   판 |  표시 [95%]       목표와 | 표의 값 → 다시 잼` +
    (prof ? " | 중반 터짐% [95%] (팽팽한 국면)" : ""),
);
for (const r of rows) {
  const g = goal(r.bot);
  const d = r.display - g.target!;
  const m = mid(r.bot);
  console.log(
    `${r.bot.padEnd(16)} ${String(g.level).padStart(3)} ${String(g.target).padStart(5)} | ` +
      `${r0(r.arena).toString().padStart(5)} ± ${r0(r.se).toString().padStart(2)} ${String(r.games).padStart(4)} | ` +
      `${r0(r.display).toString().padStart(5)} [±${r0(r.ci)}] ${sgn(d).padStart(5)} ${Math.abs(d) <= TOLERANCE ? "✓" : "✗"} | ` +
      (r.was === undefined
        ? "새 봇".padEnd(16)
        : `${r0(r.was)} → ${r0(r.arena)} (${sgn(r.arena - r.was)})`.padEnd(16)) +
      (prof
        ? ` | ${m ? `${pc(m.burst)} [${pc(m.burstCi[0])}~${pc(m.burstCi[1])}] (${m.even})` : "—"}`
        : ""),
  );
}

const write = opt("write");
if (write) {
  const levelsFile = join(ROOT, "content/bots/engine-levels.json");
  const lf = JSON.parse(readFileSync(levelsFile, "utf8")) as {
    games: number;
    levels: {
      level: number;
      target: number | null;
      arenaBot: string;
      arena: number;
      arenaSe: number;
      games: number;
      bot: BotDefinition;
    }[];
  };
  const anchorsFile = join(ROOT, "content/bots/arena-anchors.json");
  const af = JSON.parse(readFileSync(anchorsFile, "utf8")) as {
    ratings: Record<string, { arena: number; se: number; games: number; def: string | null }>;
  };
  for (const item of write.split(",")) {
    const [lv, bot] = item.split("=") as [string, string];
    const level = Number(lv);
    if (LEVELS[level - 1]?.bot !== bot)
      throw new Error(`levels.ts 의 ${level}단계가 ${bot} 이 아니에요. LEVELS 를 먼저 고쳐요.`);
    const r = rows.find((x) => x.bot === bot);
    if (!r || r.was !== undefined) throw new Error(`fix2 의 새 봇이 아니에요: ${bot}`);
    const at = lf.levels.findIndex((x) => x.level === level);
    const prev = lf.levels[at]!;
    const base = arenaBot(bot);
    lf.levels[at] = {
      level,
      target: prev.target,
      arenaBot: bot,
      arena: r0(r.arena),
      arenaSe: r0(r.se),
      games: r.games,
      bot: parseBot({
        ...prev.bot,
        skill: base.skill,
        tier: base.tier,
        style: base.style,
        book: base.book,
        version: Math.max(prev.bot.version, FIX2_VERSION),
        target: prev.target ?? r0(r.display),
        rating: r0(r.display),
        ratingCi: r0(r.ci),
      }),
    };
    af.ratings[bot] = {
      arena: Math.round(r.arena * 10) / 10,
      se: Math.round(r.se * 10) / 10,
      games: r.games,
      def: currentDef(bot),
    };
    console.log(`썼어요: ${level}단계 = ${bot} (${r0(r.display)} ± ${r0(r.ci)})`);
  }
  af.ratings = Object.fromEntries(
    Object.entries(af.ratings).sort((x, y) => x[1].arena - y[1].arena),
  );
  writeFileSync(levelsFile, JSON.stringify(lf, null, 1) + "\n");
  writeFileSync(anchorsFile, JSON.stringify(af, null, 1) + "\n");
  console.log("engine-levels.json · arena-anchors.json 를 고쳤어요(prettier 를 돌려 주세요)");
}
