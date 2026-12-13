/**
 * 앵커 길(`anchors.ts` `S_PATH`)이 바뀐 뒤 배포 정의를 그 길에 맞춘다(2026-12-13 중반 확인 읽기).
 *
 *   pnpm exec tsx scripts/arena/apply-path.ts [--version 3]
 *
 * - `engine-levels.json`: 엔진 단계(모양 점수 L 단계 밖)의 `skill` · `tier` 를 `arenaBot(arenaBot)` 로 다시 쓴다.
 * - `roster.json`: M · H 명단 봇의 `s` · `midGuard` 를 공칭 레이팅(`theta` × 1000)의 길 값으로 다시 쓴다. 노드 · 후보 수 ·
 *   스타일은 그대로다.
 * 세기가 바뀐 봇은 `--version` 으로 판본을 올린다(그 전 판은 내 레이팅 추정에서 빠진다, §7.2). 레이팅 · 범위 값은 그대로
 * 두니(명단 봇은 비운다), 4단계 재측정(`final-fit.ts --write`)이 덮어쓸 때까지는 그전 정책으로 잰 값이다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strengthHash, parseBot } from "../../src/core/bots/definition";
import { arenaBot, pathSkill } from "./anchors";

const args = process.argv.slice(2);
const at = args.indexOf("--version");
const version = at >= 0 ? Number(args[at + 1]) : 3;
const file = (p: string) => fileURLToPath(new URL(`../../content/bots/${p}`, import.meta.url));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const changed: string[] = [];

const levels = JSON.parse(readFileSync(file("engine-levels.json"), "utf8")) as Json;
for (const l of levels.levels as Json[]) {
  if (String(l.arenaBot).endsWith("L")) continue;
  const def = arenaBot(l.arenaBot);
  const before = strengthHash(parseBot(l.bot));
  l.bot.skill = def.skill;
  l.bot.tier = def.tier;
  if (strengthHash(parseBot(l.bot)) !== before) {
    l.bot.version = Math.max(l.bot.version, version);
    changed.push(`${l.bot.id}(${l.arenaBot})`);
  }
}
writeFileSync(file("engine-levels.json"), JSON.stringify(levels, null, 2) + "\n");

const roster = JSON.parse(readFileSync(file("roster.json"), "utf8")) as Json;
for (const b of roster.bots as Json[]) {
  if (b.tier === "L") continue;
  const before = strengthHash(parseBot(b));
  const p = pathSkill(Math.round(b.skill.theta * 1000));
  b.skill.s = p.s;
  if (p.midGuard) b.skill.midGuard = p.midGuard;
  else delete b.skill.midGuard;
  if (strengthHash(parseBot(b)) !== before) {
    b.version = Math.max(b.version, version);
    // 명단 봇은 세기가 바뀌면 레이팅을 비우고 목표를 보인다(다시 잴 때까지, `arena.test.ts`).
    b.rating = null;
    b.ratingCi = null;
    changed.push(b.id);
  }
}
writeFileSync(file("roster.json"), JSON.stringify(roster, null, 2) + "\n");
console.log(`바뀐 봇 ${changed.length}: ${changed.join(" ")}`);
