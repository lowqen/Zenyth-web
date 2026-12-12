/**
 * 사람 눈 검수 전에 아레나 판을 훑어 봇마다 «어색해 보이는 수»의 비율을 낸다(docs/봇-대국-설계.md §8 B4,
 * 검출기는 `src/core/bots/awkward.ts`). 비율이 튀는 봇 · 종류를 골라 검수 화면(`/dev/bot-review`)에서 그 판을 본다.
 *
 *   pnpm exec tsx scripts/arena/awkward.ts --games work/arena/levels-1,work/arena/roster [--json 파일] [--examples 5]
 *
 * 봇은 25단계와 명단 봇만 센다(앵커 이름이 단계 봇이면 단계로 적는다). 비율은 «그 봇이 둔 수 100수당»이다.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AWKWARD_KINDS, awkwardMoves, type AwkwardKind } from "../../src/core/bots/awkward";
import { ROSTER } from "../../src/core/bots/roster";
import { fromKey } from "../../src/core/model/move";
import { rosterName } from "./anchors";
import type { GameResult } from "./game";
import { LEVELS } from "./levels";

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const label = new Map<string, { name: string; order: number }>();
for (const l of LEVELS) label.set(l.bot, { name: `엔진 ${l.level}단계`, order: l.level * 100 });
for (const b of ROSTER)
  label.set(rosterName(b), { name: `${b.name.ko}(${b.id})`, order: (b.rating ?? b.target) / 30 });

const seen = new Map<string, GameResult>();
for (const d of (opt("games") ?? "").split(",").filter(Boolean)) {
  const dir = resolve(d);
  if (!existsSync(dir)) throw new Error(`폴더가 없어요: ${dir}`);
  for (const f of (readdirSync(dir, { recursive: true }) as string[]).filter((f) =>
    /games-\d+\.jsonl$/.test(f),
  ))
    for (const l of readFileSync(join(dir, f), "utf8").split("\n"))
      if (l) {
        const g = JSON.parse(l) as GameResult;
        seen.set(`${g.id}|${g.black}|${g.white}`, g);
      }
}

interface Tally {
  moves: number;
  games: number;
  n: Record<AwkwardKind, number>;
  examples: Record<AwkwardKind, { id: number; ply: number; black: string; white: string }[]>;
}
const tally = new Map<string, Tally>();
const empty = (): Tally => ({
  moves: 0,
  games: 0,
  n: Object.fromEntries(AWKWARD_KINDS.map((k) => [k, 0])) as Record<AwkwardKind, number>,
  examples: Object.fromEntries(AWKWARD_KINDS.map((k) => [k, []])) as unknown as Tally["examples"],
});
const keep = Number(opt("examples") ?? 3);

for (const g of seen.values()) {
  const moves = g.moves.map((k) => fromKey(k, 15));
  const marks = awkwardMoves(moves, g.opening.length);
  for (const [side, name] of [
    [0, g.black],
    [1, g.white],
  ] as const) {
    if (!label.has(name)) continue;
    const t = tally.get(name) ?? empty();
    tally.set(name, t);
    t.games++;
    for (let i = g.opening.length; i < moves.length; i++) if (i % 2 === side) t.moves++;
    for (const m of marks)
      if (m.ply % 2 === side) {
        t.n[m.kind]++;
        if (t.examples[m.kind].length < keep)
          t.examples[m.kind].push({ id: g.id, ply: m.ply, black: g.black, white: g.white });
      }
  }
}

const rows = [...tally]
  .map(([name, t]) => ({ name, label: label.get(name)!, t }))
  .sort((a, b) => a.label.order - b.label.order);
const per100 = (t: Tally, k: AwkwardKind) => (100 * t.n[k]) / Math.max(1, t.moves);
console.log(`${seen.size}판 · 100수당 비율`);
console.log(
  [
    "봇".padEnd(22),
    "판".padStart(5),
    "수".padStart(6),
    ...AWKWARD_KINDS.map((k) => k.padStart(13)),
  ].join(" "),
);
for (const r of rows)
  console.log(
    [
      r.label.name.padEnd(22),
      String(r.t.games).padStart(5),
      String(r.t.moves).padStart(6),
      ...AWKWARD_KINDS.map((k) => per100(r.t, k).toFixed(2).padStart(13)),
    ].join(" "),
  );

const json = opt("json");
if (json) {
  writeFileSync(
    resolve(json),
    JSON.stringify(
      rows.map((r) => ({
        bot: r.label.name,
        arenaName: r.name,
        games: r.t.games,
        moves: r.t.moves,
        per100: Object.fromEntries(AWKWARD_KINDS.map((k) => [k, +per100(r.t, k).toFixed(3)])),
        examples: r.t.examples,
      })),
      null,
      2,
    ) + "\n",
  );
  console.log(`썼어요: ${json}`);
}
