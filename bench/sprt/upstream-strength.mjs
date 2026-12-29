/**
 * 여러 몫의 고정 판 수 대국(runner.mjs --fixed)을 합쳐 «Elo 95% 하한 > 기준» 을 판정한다.
 *   node bench/sprt/upstream-strength.mjs <games-*.jsonl · summary-*.json 폴더> <기대 판 수> <기준 Elo>
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { scoreToElo, summarize } from "./stats.mjs";

const [dir, wantGames, bar] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
const files = readdirSync(dir);
const games = files
  .filter((f) => f.endsWith(".jsonl"))
  .flatMap((f) =>
    readFileSync(join(dir, f), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => ({ ...JSON.parse(l), part: f })),
  );

const tally = { wins: 0, draws: 0, losses: 0, penta: [0, 0, 0, 0, 0] };
const pairs = new Map();
const byOpening = new Map();
const broken = { new: 0, old: 0 };
for (const g of games) {
  const black = g.result === "1-0" ? 1 : g.result === "0-1" ? 0 : 0.5;
  const s = g.black === "new" ? black : 1 - black;
  tally[s === 1 ? "wins" : s === 0 ? "losses" : "draws"]++;
  const key = `${g.part}:${g.pair}`;
  pairs.set(key, [...(pairs.get(key) ?? []), s]);
  byOpening.set(g.opening, [...(byOpening.get(g.opening) ?? []), s]);
  if (["timeout", "crash", "time"].includes(g.reason)) broken[g.loser]++;
}
for (const p of pairs.values()) if (p.length === 2) tally.penta[(p[0] + p[1]) * 2]++;
const pair = summarize(tally).pentanomial;

// 같은 개시의 판은 서로 닮는다. 개시를 한 묶음으로 본 비 추정량의 선형화 분산.
const n = games.length;
const mean = (tally.wins + tally.draws / 2) / n;
const k = byOpening.size;
const dev = [...byOpening.values()].map((a) => a.reduce((x, y) => x + y, 0) - mean * a.length);
const se = Math.sqrt(((k / (k - 1)) * dev.reduce((x, d) => x + d * d, 0)) / n ** 2);
const T = 2.001; // t(59), 95%
const cl = [scoreToElo(mean - T * se), scoreToElo(mean + T * se)];

const speed = { A: [0, 0, 0], B: [0, 0, 0] };
for (const f of files.filter((x) => x.startsWith("summary-"))) {
  const s = JSON.parse(readFileSync(join(dir, f), "utf8")).search;
  for (const x of ["A", "B"])
    if (s?.[x]?.nps) {
      const w = s[x].moves * s[x].avgMoveMs;
      speed[x][0] += s[x].nps * w;
      speed[x][1] += w;
      speed[x][2] += s[x].avgDepth * w;
    }
}
const f1 = (x) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
const low = Math.min(pair.eloLow, cl[0]);
const bad = broken.new + broken.old;
const valid = n === wantGames && bad <= n * 0.01;
console.log(`판 ${n}/${wantGames}, 새 엔진 승 ${tally.wins} 무 ${tally.draws} 패 ${tally.losses}`);
console.log(`쌍 점수 분포(0, 0.5, 1, 1.5, 2점) ${tally.penta.join(" ")}`);
console.log(`Elo ${f1(scoreToElo(mean))}`);
console.log(`  쌍 단위 95% ${f1(pair.eloLow)} ~ ${f1(pair.eloHigh)}`);
console.log(`  개시 묶음 95% ${f1(cl[0])} ~ ${f1(cl[1])} (개시 ${k}개)`);
console.log(`고장 · 시간 초과: 새 ${broken.new}, 지금 ${broken.old}`);
for (const x of ["A", "B"])
  if (speed[x][1])
    console.log(
      `${x === "A" ? "새" : "지금"} 엔진 ${Math.round(speed[x][0] / speed[x][1])} NPS, 평균 깊이 ${(speed[x][2] / speed[x][1]).toFixed(2)}`,
    );
console.log(
  valid
    ? `판정: 하한 ${f1(low)}, 기준 +${bar} → ${low > bar ? "통과" : "미달"}`
    : "판정: 무효(판이 모자라거나 고장이 1% 를 넘음)",
);
if (!valid) process.exitCode = 1;
