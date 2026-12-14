/**
 * 앵커 길(`anchors.ts` `S_PATH`)이 바뀐 뒤 배포 정의를 그 길에 맞춘다(2026-12-13 중반 확인 읽기).
 *
 *   pnpm exec tsx scripts/arena/apply-path.ts [--version 3]
 *
 * - `engine-levels.json`: 엔진 단계(모양 점수 L 단계 밖)의 `skill` · `tier` 를 `arenaBot(arenaBot)` 로 다시 쓴다.
 * - `roster.json`: M · H 명단 봇의 `s` · `openGuard` · `midGuard` · 지각 실수(4 · 3 놓침) 를 공칭 레이팅(`theta` × 1000)의 길 값으로 다시 쓴다. 노드 · 후보 수 ·
 *   스타일은 그대로다.
 * 세기가 바뀐 봇은 `--version` 으로 판본을 올린다(그 전 판은 내 레이팅 추정에서 빠진다, §7.2). 레이팅 · 범위 값은 그대로
 * 두니(명단 봇은 비운다), 4단계 재측정(`final-fit.ts --write`)이 덮어쓸 때까지는 그전 정책으로 잰 값이다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strengthHash, parseBot } from "../../src/core/bots/definition";
import { OPEN_FREE, PATH_FROM, anchor, arenaBot, pathSkill, visionFor } from "./anchors";
import { LEVELS, toArena } from "./levels";

const args = process.argv.slice(2);
const at = args.indexOf("--version");
const version = at >= 0 ? Number(args[at + 1]) : 4;
const file = (p: string) => fileURLToPath(new URL(`../../content/bots/${p}`, import.meta.url));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const changed: string[] = [];

const levels = JSON.parse(readFileSync(file("engine-levels.json"), "utf8")) as Json;
for (const l of levels.levels as Json[]) {
  if (String(l.arenaBot).endsWith("L")) continue;
  const before = strengthHash(parseBot(l.bot));
  // 이름은 `levels.ts` 의 `LEVELS` 를 따른다(2026-12-14: 목표의 아레나 값).
  l.arenaBot = LEVELS[l.level - 1]!.bot;
  const def = arenaBot(l.arenaBot);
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
  // 앵커 길이 사람에 맞춰져(2026-12-14) 공칭은 목표의 아레나 값이고, 노드 · 시야도 그 값을 따른다.
  const r = Math.round(toArena(b.target));
  const p = pathSkill(r);
  // 지각 실수: 4 · 열린 3 · 띈 3 놓침은 사람 비율(`anchor` 와 같게), 숨은 위협 · 그 밖은 봇마다 그대로.
  const al = anchor(r).skill.lapse;
  b.skill.lapse = {
    ...b.skill.lapse,
    rates: {
      ...b.skill.lapse.rates,
      four: al.rates.four,
      openThree: al.rates.openThree,
      splitThree: al.rates.splitThree,
    },
    diagonalFactor: al.diagonalFactor,
    perGame: Math.max(b.skill.lapse.perGame, al.perGame),
  };
  if (r < PATH_FROM) {
    // 길 아래(불꽃): 잰 s 그대로, 초반은 거리 조건만 · 중반 확인 없음(그 세기의 실수).
    b.skill.openGuard = { ...OPEN_FREE };
    delete b.skill.midGuard;
  } else {
    b.skill.theta = r / 1000;
    b.skill.nodes = p.nodes;
    b.skill.vcfVision = visionFor(p.nodes);
    b.skill.s = p.s;
    b.skill.openGuard = p.openGuard;
    if (p.midGuard) b.skill.midGuard = p.midGuard;
    else delete b.skill.midGuard;
  }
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
