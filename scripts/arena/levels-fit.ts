/**
 * 25단계의 레이팅(docs/봇-대국-설계.md §4.2 · §4.4). 지금 정의의 봇이 둔 모든 대국을 한 번에 Bradley-Terry 로 맞추고
 * (2000 고정), 환산식(§4.1)으로 표시 레이팅을 낸다. 1~24단계가 목표 ±50 안인지, 세기 순서가 지켜지는지 본다.
 *
 *   pnpm exec tsx scripts/arena/levels-fit.ts --games work/arena/ladder2,work/arena/gap-low,work/arena/gap-top,work/arena/scale,work/arena/levels-1 \
 *     [--out content/bots/engine-levels.json] [--anchors content/bots/arena-anchors.json]
 *
 * 판은 아레나 이름으로 묶인다. 이름이 같으면 정의가 같다(`anchors.ts`) — 정의를 바꾼 옛 대국(첫 사다리 · 경계 시험)은
 * 넣지 않는다. 모든 판의 대국 엔진이 지금 배포 WASM 과 같아야 한다(§4.4 «엔진과 레이팅을 묶어요»).
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BOT_ENGINE } from "../../src/core/bots/engine-port";
import { parseBot, type BotDefinition } from "../../src/core/bots/definition";
import { N_CAP, arenaBot } from "./anchors";
import { fitElo } from "./elo";
import type { GameResult } from "./game";
import { LEVELS, SCALE_LINE, toDisplay } from "./levels";
import { pairOf } from "./plans";
import { WASM_FILE, sha } from "./pool";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TOLERANCE = 50;

const files = (dir: string, prefix: string, ext: string) =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith(prefix) && f.endsWith(ext))
    .map((f) => join(dir, f));

const engine = sha(join(ROOT, WASM_FILE));
const dirs = opt("games")
  .split(",")
  .filter(Boolean)
  .map((d) => resolve(d));
const games: GameResult[] = [];
for (const d of dirs) {
  if (!existsSync(d)) throw new Error(`폴더가 없어요: ${d}`);
  for (const m of files(d, "meta-", ".json")) {
    const meta = JSON.parse(readFileSync(m, "utf8")) as { engine: string };
    if (meta.engine !== engine) throw new Error(`다른 엔진으로 둔 판이에요: ${m}`);
  }
  for (const f of files(d, "games-", ".jsonl"))
    for (const l of readFileSync(f, "utf8").split("\n"))
      if (l) games.push(JSON.parse(l) as GameResult);
}
if (new Set(games.map((g) => g.id)).size !== games.length) throw new Error("판 번호가 겹쳐요");

const fit = fitElo(
  games.map((g) => ({ ...g, pair: pairOf(g.id) })),
  "2000",
  2000,
);
const countOf = (n: string) => games.filter((g) => g.black === n || g.white === n).length;

const rows = LEVELS.map((l) => {
  if (!fit.rating.has(l.bot)) throw new Error(`${l.level}단계(${l.bot})의 판이 없어요`);
  const arena = fit.rating.get(l.bot)!;
  const se = l.bot === "2000" ? 0 : fit.diff(l.bot, "2000").se;
  const display = toDisplay(arena);
  return { ...l, arena, se, display, games: countOf(l.bot) };
});

let failures = 0;
console.log(
  `${games.length}판 · 흑 이점 ${fit.blackAdvantage.toFixed(0)} ± ${(1.96 * fit.blackAdvantageSe).toFixed(0)} · ` +
    `표시 = ${SCALE_LINE.a} × 아레나 ${SCALE_LINE.b >= 0 ? "+" : "−"} ${Math.abs(SCALE_LINE.b)}`,
);
rows.forEach((r, i) => {
  const prev = rows[i - 1];
  const step = prev ? fit.diff(r.bot, prev.bot) : null;
  const off = r.target === null ? null : r.display - r.target;
  const bad = (off !== null && Math.abs(off) > TOLERANCE) || (step !== null && step.elo <= 0);
  if (bad) failures++;
  console.log(
    `${String(r.level).padStart(2)}  ${(r.target ?? "—").toString().padStart(4)}  ${r.bot.padEnd(12)}` +
      `  표시 ${r.display.toFixed(0).padStart(4)}` +
      (off === null ? "      " : `  ${off >= 0 ? "+" : ""}${off.toFixed(0)}`.padEnd(6)) +
      `  ± ${(1.96 * r.se * SCALE_LINE.a).toFixed(0).padStart(3)}` +
      (step
        ? `  앞과 +${(step.elo * SCALE_LINE.a).toFixed(0)} ± ${(1.96 * step.se * SCALE_LINE.a).toFixed(0)}`
        : "") +
      `  · ${r.games}판${bad ? "  ✗" : ""}`,
  );
});
console.log(failures ? `기준 밖 ${failures}단계` : "1~24단계 모두 목표 ±50 안, 순서 안 뒤집힘");

/** 단계 색: 낮은 단계 녹색 → 높은 단계 붉은색. */
const colorOf = (k: number) => {
  const h = 140 - (140 * (k - 1)) / 24;
  const f = (n: number) => {
    const t = (n + h / 30) % 12;
    const v = 0.42 - 0.2 * Math.max(-1, Math.min(t - 3, 9 - t, 1));
    return Math.round(255 * v)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};

// 앵커 표(`--anchors`): 지금 정의의 모든 봇의 아레나 레이팅. 새 봇(입문 · 스타일)은 이 값을 고정하고 잰다
// (§4.4 «앵커 레이팅은 고정해요», `roster-fit.ts`).
const anchorsOut = opt("anchors");
if (anchorsOut) {
  const ratings = Object.fromEntries(
    [...fit.rating]
      .sort((x, y) => x[1] - y[1])
      .map(([n, r]) => [
        n,
        {
          arena: Math.round(r * 10) / 10,
          se: n === "2000" ? 0 : Math.round(fit.diff(n, "2000").se * 10) / 10,
          games: countOf(n),
        },
      ]),
  );
  writeFileSync(
    resolve(anchorsOut),
    JSON.stringify(
      {
        method: "docs/봇-대국-설계.md §4.4, scripts/arena/levels-fit.ts --anchors",
        note: "균형 개시 판 전부를 한 번에 맞춘 아레나 레이팅(2000 고정)과 1σ(2000 기준). 새 봇은 이 값을 고정하고 잰다.",
        engine: { wasm: WASM_FILE, sha256: engine },
        games: games.length,
        blackAdvantage: Math.round(fit.blackAdvantage * 10) / 10,
        ratings,
      },
      null,
      1,
    ) + "\n",
  );
  console.log(`썼어요: ${anchorsOut}`);
}

const out = opt("out");
if (out) {
  const defs: BotDefinition[] = rows.map((r) => {
    const base = arenaBot(r.bot);
    return parseBot({
      ...base,
      id: `engine-${String(r.level).padStart(2, "0")}`,
      version: 1,
      name: { ko: `엔진 ${r.level}단계`, en: `Engine level ${r.level}` },
      category: "engine",
      color: colorOf(r.level),
      target: r.target ?? Math.round(r.display),
      rating: Math.round(r.display),
      ratingCi: Math.round(1.96 * r.se * SCALE_LINE.a),
      think: { minMs: 500, maxMs: 2500 },
    });
  });
  writeFileSync(
    resolve(out),
    JSON.stringify(
      {
        method: "docs/봇-대국-설계.md §4.2, scripts/arena/levels-fit.ts",
        note: "rating 은 아레나 레이팅을 1차 환산식으로 옮긴 값, ratingCi 는 아레나 측정의 95% 범위(2000 기준)예요. 환산식의 오차(95% 최소 ±150)는 arena-scale.json 에 따로 있어요.",
        engine: { wasm: WASM_FILE, sha256: engine, botEngine: BOT_ENGINE, nodeCap: N_CAP },
        scale: SCALE_LINE,
        games: games.length,
        levels: rows.map((r, i) => ({
          level: r.level,
          target: r.target,
          arenaBot: r.bot,
          arena: Math.round(r.arena),
          arenaSe: Math.round(r.se),
          games: r.games,
          bot: defs[i]!,
        })),
      },
      null,
      1,
    ) + "\n",
  );
  console.log(`썼어요: ${out}`);
}
