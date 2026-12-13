/**
 * 내 렌주 레이팅 추정의 모의 시험(docs/봇-대국-설계.md §7.2 «검증» 1).
 *
 *   pnpm exec tsx scripts/arena/my-rating-sim.ts [--people 200] [--seed 1] [--arena work/arena]
 *
 * 1) 가상의 나: 참값 레이팅 몇 곳마다 `people` 명이 추천 봇과 둔다(`my-rating-check.ts`). 95% 범위가 참값을 덮는 비율,
 *    치우침, RMSE, 범위의 평균 반폭, «추정 중»이 풀린 비율을 판수마다 낸다.
 * 2) 실제 아레나 판(`--arena` 폴더의 games-*.jsonl): 앵커 봇 하나를 «나»로 두고, 그 봇이 둔 판에서 50판을 뽑아 앵커 표의
 *    값으로 추정한다. 봇끼리의 비추이성 같은 모형 밖의 몫이 들어간다. 척도는 같은 눈금이라 척도 몫은 빼고 견준다.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { estimate, type BotInfo, type MyGame } from "../../src/core/bots/my-rating";
import { RATED_BOTS } from "../../src/core/bots/roster";
import { seededRng } from "../../src/core/bots/rng";
import {
  SIM_SHA,
  simulatePlayer,
  summarize,
  type Scenario,
  type SimOutcome,
} from "./my-rating-check";
import { ANCHOR_TABLE } from "./plans";
import { SCALE_LINE, toDisplay } from "./levels";

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v && !v.startsWith("--") ? v : undefined;
};
const people = Number(opt("people") ?? 200);
const rng = seededRng(Number(opt("seed") ?? 1));
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

const TRUTHS = [500, 1000, 1500, 2000, 2500];
const CHECKS = [10, 20, 50, 100];
const bots = RATED_BOTS.map((b) => ({ ...b, version: 1 }));

for (const noScale of [false, true]) {
  const rows: SimOutcome[] = [];
  for (const truth of TRUTHS)
    for (let k = 0; k < people; k++)
      rows.push(...simulatePlayer({ truth, bots, checkpoints: CHECKS, rng, noScale }));
  console.log(
    `\n가상의 나 ${people}명씩${noScale ? " · 척도 오차 없음(판수 · 봇 몫만)" : " · 척도 오차 포함"}`,
  );
  console.log("참값  판수  덮음  치우침  RMSE  범위±  확정  확정만 덮음");
  for (const r of summarize(rows))
    console.log(
      `${String(r.truth).padStart(4)}  ${String(r.games).padStart(4)}  ${pct(r.coverage).padStart(4)}  ` +
        `${r.bias.toFixed(0).padStart(5)}  ${r.rmse.toFixed(0).padStart(4)}  ${r.meanCi95.toFixed(0).padStart(5)}  ${pct(r.confirmed).padStart(4)}  ${r.coverageConfirmed === null ? "   -" : pct(r.coverageConfirmed).padStart(4)}`,
    );
}

// ── 모형 밖의 사람(4단계 P6) ────────────────────────────────────────
const SCENARIOS: readonly Scenario[] = ["tau", "tier", "drift", "grind"];
const tau = Number(opt("tau") ?? 75);
for (const scenario of SCENARIOS) {
  const rows: SimOutcome[] = [];
  for (const truth of TRUTHS)
    for (let k = 0; k < people; k++)
      rows.push(...simulatePlayer({ truth, bots, checkpoints: [50, 100], rng, scenario, tau }));
  const all = summarize(rows);
  const conf = rows.filter((r) => r.confirmed);
  const hit = conf.filter((r) => Math.abs(r.rating - r.truth) <= r.ci95).length;
  console.log(
    `\n시나리오 ${scenario}${scenario === "tau" || scenario === "tier" ? ` (σ ${tau})` : ""}: 확정만 덮음 ${pct(hit / Math.max(1, conf.length))} (${conf.length}건)`,
  );
  console.log("참값  판수  덮음  치우침  RMSE  범위±  확정  확정만 덮음");
  for (const r of all)
    console.log(
      `${String(r.truth).padStart(4)}  ${String(r.games).padStart(4)}  ${pct(r.coverage).padStart(4)}  ` +
        `${r.bias.toFixed(0).padStart(5)}  ${r.rmse.toFixed(0).padStart(4)}  ${r.meanCi95.toFixed(0).padStart(5)}  ${pct(r.confirmed).padStart(4)}  ${r.coverageConfirmed === null ? "   -" : pct(r.coverageConfirmed).padStart(4)}`,
    );
}

// ── 실제 아레나 판 ─────────────────────────────────────────────────────
const dir = opt("arena") ?? "work/arena";
if (existsSync(dir)) {
  interface G {
    id: number;
    black: string;
    white: string;
    score: number;
  }
  const seen = new Map<string, G>();
  for (const f of readdirSync(dir, { recursive: true }) as string[]) {
    const name = f.split(/[\\/]/).pop()!;
    if (!name.startsWith("games-") || !name.endsWith(".jsonl")) continue;
    for (const l of readFileSync(join(dir, f), "utf8").split("\n")) {
      if (!l) continue;
      try {
        const g = JSON.parse(l) as G & { openingName?: string };
        if (g.openingName === "free") continue;
        seen.set(`${g.id}|${g.black}|${g.white}`, g);
      } catch {
        /* 끊긴 줄 */
      }
    }
  }
  const table = ANCHOR_TABLE.ratings as Record<string, { arena: number; se: number }>;
  const shown = (n: string) => toDisplay(table[n]!.arena);
  const info = (n: string): BotInfo => ({
    id: n,
    version: 1,
    rating: shown(n),
    ci95: 1.96 * SCALE_LINE.a * table[n]!.se,
    family: n,
  });
  const games = [...seen.values()].filter((g) => table[g.black] && table[g.white]);
  const byBot = new Map<string, G[]>();
  for (const g of games)
    for (const b of [g.black, g.white]) byBot.set(b, [...(byBot.get(b) ?? []), g]);
  const subjects = [...byBot.entries()].filter(([, gs]) => gs.length >= 200).map(([b]) => b);
  let hit = 0;
  let tries = 0;
  let se = 0;
  const per: string[] = [];
  for (const me of subjects) {
    let h = 0;
    const gs = byBot.get(me)!;
    for (let k = 0; k < 40; k++) {
      const pickN = gs
        .slice()
        .sort(() => rng.next() - 0.5)
        .slice(0, 50);
      const rows: MyGame[] = pickN.map((g, i) => {
        const black = g.black === me;
        return {
          date: Date.UTC(2026, 0, 1) + Math.floor(i / 3) * 86_400_000,
          botId: black ? g.white : g.black,
          botVersion: 1,
          engineSha: SIM_SHA,
          rule: "taraguchi10",
          opening: null,
          humanColor: black ? "black" : "white",
          score: black ? g.score : 1 - g.score,
          mode: "challenge",
          hints: 0,
          undos: 0,
          moves: [i],
        };
      });
      const e = estimate(rows, info, SIM_SHA, Date.UTC(2026, 1, 1), () => 0)!;
      const err = e.rating - shown(me);
      se += err * err;
      if (Math.abs(err) <= e.ci95) h++;
      tries++;
    }
    hit += h;
    per.push(`${me} ${pct(h / 40)}`);
  }
  console.log(
    `\n실제 아레나 판: 앵커 ${subjects.length}개 × 40번(50판씩), 덮음 ${pct(hit / Math.max(1, tries))}, ` +
      `RMSE ${Math.sqrt(se / Math.max(1, tries)).toFixed(0)}`,
  );
  console.log(per.join(" · "));
}
