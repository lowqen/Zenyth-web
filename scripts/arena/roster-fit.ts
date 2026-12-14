/**
 * 명단 봇(입문 · 스타일)의 레이팅(docs/봇-대국-설계.md §4.4 «다른 봇»). 앵커의 아레나 레이팅과 흑 이점은
 * `content/bots/arena-anchors.json` 그대로 고정하고, 명단 봇만 Bradley-Terry 로 맞춘다. 표시 레이팅은 §4.1 의 식이다.
 *
 *   pnpm exec tsx scripts/arena/roster-fit.ts --games work/arena/roster,work/arena/roster2 [--write [파일]]
 *
 * 판은 아레나 이름(`bot:<id>@<세기 해시>`)으로 묶여, 지금 정의와 해시가 같은 판만 쓴다. 오차(1σ)는 이 봇의 판에서 온
 * 몫과 상대 앵커의 오차(2000 기준, 판 수로 무게)를 합친 값이라 엔진 단계의 `ratingCi` 와 같은 눈금이다.
 * `--write` 는 `rating` · `ratingCi` · `measured` 를 정의 파일에 쓴다(경로를 주면 그 파일에, CI 는 아티팩트로 올린다).
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { strengthHash } from "../../src/core/bots/definition";
import { ROSTER } from "../../src/core/bots/roster";
import { rosterName } from "./anchors";
import { fitEloFixed, type Pairing } from "./elo";
import type { GameResult } from "./game";
import { SCALE_LINE, toDisplay } from "./levels";
import { ANCHOR_TABLE, assertFreshAnchors } from "./plans";
import { WASM_FILE, sha } from "./pool";

const args = process.argv.slice(2);
const has = (k: string) => args.includes(`--${k}`);
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v && !v.startsWith("--") ? v : undefined;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROSTER_FILE = join(ROOT, "content/bots/roster.json");

const engine = sha(join(ROOT, WASM_FILE));
if (ANCHOR_TABLE.engine.sha256 !== engine) throw new Error("앵커 표의 엔진이 배포 엔진과 달라요");

const files = (dir: string, prefix: string, ext: string) =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith(prefix) && f.endsWith(ext))
    .map((f) => join(dir, f));

const current = new Map(ROSTER.map((b) => [rosterName(b), b]));
const anchors = new Map(Object.entries(ANCHOR_TABLE.ratings).map(([n, r]) => [n, r.arena]));
const known = (n: string) => current.has(n) || anchors.has(n);

const seen = new Map<string, GameResult>();
for (const d of (opt("games") ?? "").split(",").filter(Boolean)) {
  const dir = resolve(d);
  if (!existsSync(dir)) throw new Error(`폴더가 없어요: ${dir}`);
  for (const m of files(dir, "meta-", ".json")) {
    const meta = JSON.parse(readFileSync(m, "utf8")) as { engine: string };
    if (meta.engine !== engine) throw new Error(`다른 엔진으로 둔 판이에요: ${m}`);
  }
  for (const f of files(dir, "games-", ".jsonl"))
    for (const l of readFileSync(f, "utf8").split("\n")) {
      if (!l) continue;
      const g = JSON.parse(l) as GameResult;
      // 같은 대진 · 같은 번호는 같은 판이다(씨앗이 번호에서 나온다). 두 번 받은 것은 하나로.
      seen.set(`${g.id}|${g.black}|${g.white}`, g);
    }
}
const games = [...seen.values()].filter(
  (g) => (current.has(g.black) || current.has(g.white)) && known(g.black) && known(g.white),
);
const pairKeys = new Map<string, number>();
const pairings: Pairing[] = games.map((g) => {
  const k = `${g.id >> 1}|${[g.black, g.white].sort().join("|")}`;
  if (!pairKeys.has(k)) pairKeys.set(k, pairKeys.size);
  return { black: g.black, white: g.white, score: g.score, pair: pairKeys.get(k)! };
});

// 낡은 앵커 값에 대어 맞추면 틀린 레이팅이 나와요(docs/봇-전수조사-2026-12-14.md §2.12).
assertFreshAnchors(
  [...new Set(games.flatMap((g) => [g.black, g.white]))].filter((n) => anchors.has(n)),
);
const fit = fitEloFixed(pairings, anchors, ANCHOR_TABLE.blackAdvantage);
const a = SCALE_LINE.a;

console.log(
  `${games.length}판 · 앵커 ${anchors.size}개 고정 · 흑 이점 ${ANCHOR_TABLE.blackAdvantage} · ` +
    `표시 = ${a} × 아레나 ${SCALE_LINE.b >= 0 ? "+" : "−"} ${Math.abs(SCALE_LINE.b)}`,
);

const rows = ROSTER.map((b) => {
  const name = rosterName(b);
  if (!fit.rating.has(name)) return { b, name, arena: null };
  const mine = games.filter((g) => g.black === name || g.white === name);
  // 상대 앵커의 오차(2000 기준)를 판 수로 무게 준 제곱 평균.
  let ref = 0;
  for (const g of mine) {
    const opp = g.black === name ? g.white : g.black;
    const se = ANCHOR_TABLE.ratings[opp]?.se ?? 0;
    ref += se * se;
  }
  const refSe = Math.sqrt(ref / Math.max(1, mine.length));
  const own = fit.se.get(name)!;
  const arena = fit.rating.get(name)!;
  const score = mine.reduce((s, g) => s + (g.black === name ? g.score : 1 - g.score), 0);
  return {
    b,
    name,
    arena,
    se: Math.sqrt(own * own + refSe * refSe),
    own,
    games: mine.length,
    score: score / mine.length,
    opps: [...new Set(mine.map((g) => (g.black === name ? g.white : g.black)))],
  };
});

for (const r of rows) {
  if (r.arena === null) {
    console.log(`${r.b.id.padEnd(11)} 판 없음`);
    continue;
  }
  const display = toDisplay(r.arena);
  const off = display - r.b.target;
  console.log(
    `${r.b.id.padEnd(11)} 목표 ${String(r.b.target).padStart(4)}  표시 ${display.toFixed(0).padStart(4)}` +
      `  ${off >= 0 ? "+" : ""}${off.toFixed(0)}`.padEnd(6) +
      `  ± ${(1.96 * a * r.se!).toFixed(0).padStart(3)} (판 몫 ${(1.96 * a * r.own!).toFixed(0)})` +
      `  · ${r.games}판 · 점수 ${(100 * r.score!).toFixed(0)}% · 상대 ${r.opps!.join(" ")}`,
  );
}

if (has("write")) {
  const target = resolve(opt("write") ?? ROSTER_FILE);
  const file = JSON.parse(readFileSync(ROSTER_FILE, "utf8")) as {
    bots: Record<string, unknown>[];
  };
  for (const r of rows) {
    if (r.arena === null) continue;
    const def = file.bots.find((x) => x.id === r.b.id)!;
    def.rating = Math.round(toDisplay(r.arena));
    def.ratingCi = Math.round(1.96 * a * r.se!);
    def.measured = {
      defHash: strengthHash(r.b),
      arena: Math.round(r.arena),
      arenaSe: Math.round(r.se! * 10) / 10,
      games: r.games,
      engine,
    };
  }
  writeFileSync(target, JSON.stringify(file, null, 2) + "\n");
  console.log(`썼어요: ${target}`);
}
