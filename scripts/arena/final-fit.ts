/**
 * 4단계 최종 레이팅(docs/봇-대국-설계.md §8 «4단계: 판단 규칙» P1). `final` 대진표의 판만으로 엔진 단계 · 환산식 앵커 ·
 * 명단 봇을 한 번에 Bradley-Terry 로 맞춘다(`2000` 을 2000 에 고정, 흑 이점 하나). 그 전의 판은 섞지 않는다.
 * 오차(1σ, 2000 기준)는 헤세 샌드위치와 대진 쌍 부트스트랩 중 큰 쪽이다. 표시 레이팅은 `arena-scale.json` 의 식이다.
 *
 *   pnpm exec tsx scripts/arena/final-fit.ts --games work/arena/s4a [--extra work/arena/final-fix] \
 *     [--replay work/arena/s4a/part-0/p0/replay.json] [--boot 1000] [--write]
 *
 * `--replay`(P0): 옛 판을 다시 둬서 먼저 갈린 적이 있는 봇은 판본 3(사용자 결정), 아니면 판본 그대로다.
 * `--extra`(±50 규칙의 `final-fix`): 그 판의 새 봇만 `final` 앵커 표에 고정해 맞춘다.
 * `--write` 는 `content/bots/arena-anchors.json` · `engine-levels.json` · `roster.json` 을 고친다(사람이 보고 커밋).
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBot, strengthHash, type BotDefinition } from "../../src/core/bots/definition";
import { BOT_ENGINE } from "../../src/core/bots/engine-port";
import { ROSTER } from "../../src/core/bots/roster";
import { mix32 } from "../b1h/common";
import { N_CAP, arenaBot, rosterName } from "./anchors";
import { fitElo, fitEloFixed, type Pairing } from "./elo";
import type { GameResult } from "./game";
import { LEVELS, SCALE_LINE, toDisplay } from "./levels";
import { currentDef, pairOf, policyHash } from "./plans";
import { WASM_FILE, sha } from "./pool";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BOOT = Number(opt("boot", "1000"));
const TOLERANCE = 50;
/** final-fix 로 정의를 바꾼 단계의 판본(명단 봇은 roster.json 에서 직접 올린다). */
const FIX_VERSION = 5;
const engine = sha(join(ROOT, WASM_FILE));

function readGames(dirs: string): GameResult[] {
  const out = new Map<number, GameResult>();
  for (const d of dirs.split(",").filter(Boolean)) {
    const dir = resolve(d);
    if (!existsSync(dir)) throw new Error(`폴더가 없어요: ${dir}`);
    for (const f of readdirSync(dir, { recursive: true }) as string[]) {
      const name = f.split(/[\\/]/).pop()!;
      if (name.startsWith("meta-") && name.endsWith(".json")) {
        const meta = JSON.parse(readFileSync(join(dir, f), "utf8")) as {
          engine: string;
          plan: string;
        };
        if (meta.engine !== engine) throw new Error(`다른 엔진으로 둔 판이에요: ${f}`);
      }
      if (/^games-\d+\.jsonl$/.test(name))
        for (const l of readFileSync(join(dir, f), "utf8").split("\n"))
          if (l) {
            const g = JSON.parse(l) as GameResult;
            out.set(g.id, g);
          }
    }
  }
  return [...out.values()];
}

const games = readGames(opt("games")).filter((g) => g.id >= 1_000_000 && g.id < 3_000_000);
const pairings: Pairing[] = games.map((g) => ({ ...g, pair: pairOf(g.id) }));
const fit = fitElo(pairings, "2000", 2000);

// 부트스트랩: 대진(두 봇)마다 쌍을 다시 뽑는다.
const strata = new Map<string, number[]>();
const byPair = new Map<number, Pairing[]>();
for (const g of pairings) {
  const list = byPair.get(g.pair);
  if (list) list.push(g);
  else {
    byPair.set(g.pair, [g]);
    const k = [g.black, g.white].sort().join("|");
    strata.set(k, [...(strata.get(k) ?? []), g.pair]);
  }
}
const names = [...fit.rating.keys()];
const boots = new Map(names.map((n) => [n, [] as number[]]));
for (let r = 0; r < BOOT; r++) {
  let seed = mix32(20261213, r);
  const rand = () => (seed = mix32(seed, 1)) / 2 ** 32;
  const list: Pairing[] = [];
  let k = 0;
  for (const ps of strata.values())
    for (let i = 0; i < ps.length; i++) {
      const p = ps[Math.floor(rand() * ps.length)]!;
      for (const g of byPair.get(p)!) list.push({ ...g, pair: k });
      k++;
    }
  const f = fitElo(list, "2000", 2000);
  for (const n of names) boots.get(n)!.push(f.rating.get(n)!);
}
const sd = (v: number[]) => {
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, v.length - 1));
};
const seOf = new Map(
  names.map((n) => [
    n,
    n === "2000" ? 0 : Math.max(fit.diff(n, "2000").se, BOOT ? sd(boots.get(n)!) : 0),
  ]),
);
const countOf = (n: string) => games.filter((g) => g.black === n || g.white === n).length;

// ±50 규칙의 새 봇(`final-fix`): `final` 표에 고정해 맞춘다.
const extra = opt("extra") ? readGames(opt("extra")) : [];
const fixedFit = extra.length
  ? fitEloFixed(
      extra.map((g) => ({ ...g, pair: pairOf(g.id) })),
      fit.rating,
      fit.blackAdvantage,
    )
  : null;
const rating = new Map([...fit.rating, ...(fixedFit?.rating ?? [])]);
if (fixedFit)
  for (const [n, se] of fixedFit.se) {
    const mine = extra.filter((g) => g.black === n || g.white === n);
    const ref = mine.reduce(
      (s, g) => s + (seOf.get(g.black === n ? g.white : g.black) ?? 0) ** 2,
      0,
    );
    seOf.set(n, Math.sqrt(se * se + ref / Math.max(1, mine.length)));
  }

// P0: 먼저 갈린 적이 있는 봇. 초반 가드는 L 밖의 모든 엔진 봇(max 포함)에 걸리는 정책이라, 뽑은 판(봇마다 3~12판)에서
// 우연히 안 갈린 봇도 같은 계열이면 함께 올린다. L(입문)은 다시 둔 판에서 스스로 갈린 적이 없다.
const changed = new Set<string>();
if (opt("replay")) {
  const rep = JSON.parse(readFileSync(resolve(opt("replay")), "utf8")) as {
    report: { bot: string; changedByThisBot: number }[];
  };
  for (const r of rep.report) if (r.changedByThisBot > 0) changed.add(r.bot);
  if ([...changed].some((n) => !n.startsWith("bot:") && !n.endsWith("L"))) {
    for (const l of LEVELS) if (!l.bot.endsWith("L")) changed.add(l.bot);
    for (const b of ROSTER) if (b.tier !== "L") changed.add(rosterName(b));
  }
}

const a = SCALE_LINE.a;
console.log(
  `final ${games.length}판${extra.length ? ` + final-fix ${extra.length}판` : ""} · 흑 이점 ${fit.blackAdvantage.toFixed(0)} ± ${(1.96 * fit.blackAdvantageSe).toFixed(0)}` +
    ` · 표시 = ${a} × 아레나 ${SCALE_LINE.b >= 0 ? "+" : "−"} ${Math.abs(SCALE_LINE.b)}`,
);
console.log("\n봇(아레나 이름)            아레나 ± 1.96σ(헤세 · 부트스트랩)   판");
for (const n of [...rating.keys()].sort((x, y) => rating.get(x)! - rating.get(y)!))
  console.log(
    `${n.padEnd(26)} ${rating.get(n)!.toFixed(0).padStart(5)} ± ${(1.96 * seOf.get(n)!).toFixed(0).padStart(3)}` +
      (fit.rating.has(n)
        ? `  (${(1.96 * (n === "2000" ? 0 : fit.diff(n, "2000").se)).toFixed(0)} · ${(1.96 * sd(boots.get(n)!)).toFixed(0)})`
        : "  (final-fix)") +
      `  ${countOf(n) || extra.filter((g) => g.black === n || g.white === n).length}`,
  );

/** 단계마다 쓸 아레나 이름: `final-fix` 에 새 봇이 있으면 그것. */
const fixOf = new Map<number, string>(
  opt("fix")
    .split(",")
    .filter(Boolean)
    .map((s) => s.split("=") as [string, string])
    .map(([lv, bot]) => [Number(lv), bot]),
);
/** final-fix 로 새로 잰 봇(`final` 판에 없고 `--extra` 판에만 있다). ±50 을 넘어도 다시 고르지 않는다(한 번만). */
const isFix = (level: number, bot: string) =>
  fixOf.has(level) || (!fit.rating.has(bot) && (fixedFit?.rating.has(bot) ?? false));
const rows = LEVELS.map((l) => {
  const bot = fixOf.get(l.level) ?? l.bot;
  const arena = rating.get(bot);
  if (arena === undefined) throw new Error(`${l.level}단계(${bot})의 판이 없어요`);
  return { ...l, bot, arena, se: seOf.get(bot)!, display: toDisplay(arena), games: countOf(bot) };
});
console.log("\n단계  목표  봇            표시   차이   95%   앞 단계와");
const retune: number[] = [];
rows.forEach((r, i) => {
  const prev = rows[i - 1];
  const step = prev ? (r.arena - prev.arena) * a : null;
  const off = r.target === null ? null : r.display - r.target;
  const bad = (off !== null && Math.abs(off) > TOLERANCE) || (step !== null && step <= 0);
  if (bad && !isFix(r.level, r.bot)) retune.push(r.level);
  console.log(
    `${String(r.level).padStart(2)}  ${(r.target ?? "—").toString().padStart(5)}  ${r.bot.padEnd(13)} ${r.display.toFixed(0).padStart(5)}` +
      (off === null ? "       " : `  ${(off >= 0 ? "+" : "") + off.toFixed(0)}`.padEnd(7)) +
      `  ±${(1.96 * r.se * a).toFixed(0).padStart(3)}` +
      (step === null ? "" : `   +${step.toFixed(0)}`) +
      (bad ? "  ✗" : "") +
      (isFix(r.level, r.bot) ? "  (final-fix)" : "") +
      (changed.has(r.bot) ? "  (P0: 수가 바뀐 봇)" : ""),
  );
});
console.log(
  retune.length
    ? `±50 규칙: 다시 고를 단계 ${retune.join(", ")}`
    : "1~24단계 모두 목표 ±50 안, 순서 안 뒤집힘",
);

console.log("\n명단 봇        목표   표시   차이   95%");
const roster = ROSTER.map((b) => {
  const n = rosterName(b);
  const arena = rating.get(n);
  if (arena === undefined) throw new Error(`명단 봇의 판이 없어요: ${b.id}`);
  const display = toDisplay(arena);
  console.log(
    `${b.id.padEnd(12)} ${String(b.target).padStart(5)} ${display.toFixed(0).padStart(6)}  ${(display - b.target >= 0 ? "+" : "") + (display - b.target).toFixed(0)}`.padEnd(
      34,
    ) +
      `±${(1.96 * seOf.get(n)! * a).toFixed(0)}` +
      (changed.has(n) ? "  (P0: 수가 바뀐 봇)" : ""),
  );
  return { b, n, arena, display };
});

if (args.includes("--write")) {
  if (policyHash() === null)
    throw new Error("정책 지문이 없어요: fingerprint.ts --write 를 먼저 돌려요");
  const levelsFile = join(ROOT, "content/bots/engine-levels.json");
  const old = JSON.parse(readFileSync(levelsFile, "utf8")) as {
    levels: { level: number; bot: BotDefinition }[];
  };
  const totalGames = games.length + extra.length;
  const anchorsOut = {
    method: "docs/봇-대국-설계.md §8 «4단계» P1, scripts/arena/final-fit.ts",
    note: "4단계 final 대진표의 판만 한 번에 맞춘 아레나 레이팅(2000 고정)과 1σ(2000 기준, 헤세와 대진 쌍 부트스트랩 중 큰 쪽). 새 봇은 이 값을 고정하고 잰다.",
    engine: { wasm: WASM_FILE, sha256: engine },
    policy: policyHash(),
    games: totalGames,
    blackAdvantage: Math.round(fit.blackAdvantage * 10) / 10,
    ratings: Object.fromEntries(
      [...rating]
        .sort((x, y) => x[1] - y[1])
        .map(([n, r]) => [
          n,
          {
            arena: Math.round(r * 10) / 10,
            se: Math.round(seOf.get(n)! * 10) / 10,
            games: countOf(n) || extra.filter((g) => g.black === n || g.white === n).length,
            def: currentDef(n),
          },
        ]),
    ),
  };
  writeFileSync(
    join(ROOT, "content/bots/arena-anchors.json"),
    JSON.stringify(anchorsOut, null, 1) + "\n",
  );

  const levels = rows.map((r) => {
    const prev = old.levels.find((x) => x.level === r.level)!.bot;
    const base = arenaBot(r.bot);
    // 판본: P0 에서 수가 바뀐 봇은 3 이상, final-fix 로 정의를 바꾼 단계는 5 이상(2026-12-14 B 가 4 로 올렸다). 내리지 않는다.
    const version = isFix(r.level, r.bot)
      ? Math.max(prev.version, FIX_VERSION)
      : changed.has(r.bot)
        ? Math.max(prev.version, 3)
        : prev.version;
    return {
      level: r.level,
      target: r.target,
      arenaBot: r.bot,
      arena: Math.round(r.arena),
      arenaSe: Math.round(r.se),
      games: r.games || extra.filter((g) => g.black === r.bot || g.white === r.bot).length,
      bot: parseBot({
        ...prev,
        skill: base.skill,
        tier: base.tier,
        style: base.style,
        book: base.book,
        version,
        target: r.target ?? Math.round(r.display),
        rating: Math.round(r.display),
        ratingCi: Math.round(1.96 * r.se * a),
      }),
    };
  });
  writeFileSync(
    levelsFile,
    JSON.stringify(
      {
        method: "docs/봇-대국-설계.md §4.2 · §8 «4단계», scripts/arena/final-fit.ts",
        note: "rating 은 4단계 final 대진의 아레나 레이팅을 환산식으로 옮긴 값, ratingCi 는 아레나 측정의 95% 범위(2000 기준)예요. 환산식의 오차는 arena-scale.json 에 따로 있어요.",
        engine: { wasm: WASM_FILE, sha256: engine, botEngine: BOT_ENGINE, nodeCap: N_CAP },
        scale: SCALE_LINE,
        games: totalGames,
        levels,
      },
      null,
      1,
    ) + "\n",
  );

  const rosterFile = join(ROOT, "content/bots/roster.json");
  const rf = JSON.parse(readFileSync(rosterFile, "utf8")) as { bots: BotDefinition[] };
  rf.bots = rf.bots.map((def) => {
    const r = roster.find((x) => x.b.id === def.id)!;
    return {
      ...def,
      version: changed.has(r.n) ? Math.max(def.version, 3) : def.version,
      rating: Math.round(r.display),
      ratingCi: Math.round(1.96 * seOf.get(r.n)! * a),
      measured: {
        defHash: strengthHash(r.b),
        arena: Math.round(r.arena),
        arenaSe: Math.round(seOf.get(r.n)! * 10) / 10,
        games: countOf(r.n),
        engine,
      },
    };
  });
  writeFileSync(rosterFile, JSON.stringify(rf, null, 1) + "\n");
  console.log(
    "\n썼어요: arena-anchors.json · engine-levels.json · roster.json (prettier 를 돌려 주세요)",
  );
}
