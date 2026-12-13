/**
 * 큰 실수 진단(2026-12-13 체감 «적힌 레이팅보다 약하고 한 수에 판이 터진다»). 봇이 아레나에서 둔 수와 B1h 사람
 * 기보를 **같은 기준**(3M 노드 채점, 결판 · 외길 · 레이팅 흐린 선수 제외, 60수 앞)으로 재서 견준다.
 *
 *  - 수당 큰 실수 비율: δ ≥ 1.0 · 1.5 · 2.0(승률 로짓).
 *  - 한 방 실수: 최선은 지지 않는데 둔 수가 상대에게 짧은 승리 수순(공격 4수 이하, −M)을 내준 수.
 *  - 30수(자기 수)마다 δ ≥ 2 실수의 기대 수.
 *
 *   pnpm exec tsx scripts/arena/blunder-diag.ts --games work/arena/s4a --scores work/arena/s4a [--human work/b1h/agg]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { EV_SCALE, MATE_VALUE, rawValue } from "../../src/core/bots/values";
import { fromKey } from "../../src/core/model/move";
import type { SearchRec } from "../b1h/common";
import { NBEST, NONE, readFeatures } from "../b1h/features";
import type { GameResult } from "./game";
import { human } from "./human-loss";
import { LEVELS, toDisplay } from "./levels";
import { moveLoss } from "./loss";
import { ANCHOR_TABLE } from "./plans";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const MIN_PLY = Number(opt("from", "0"));
const MAX_PLY = Number(opt("to", "60"));
const LOST = -15_000;
const SHORT = 4;
const TH = [1, 1.5, 2] as const;
const CLAMP = 1000;
const DECIDED = Math.log(19) * EV_SCALE;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const raw = ([k, ev, mate]: SearchRec["c"][number]) => rawValue({ move: fromKey(k, 15), ev, mate });
const killMoves = (v: number) => (v <= LOST ? Math.ceil((v + MATE_VALUE) / 20) : Infinity);

interface Tally {
  n: number;
  big: number[];
  kill: number;
  /** 팽팽한 국면(승률 25~75%)에서 둔 수 · 그 수로 승률 5% 아래가 된 수(터짐). */
  even: number;
  burst: number;
  /** δ ≥ 2 중 4 로짓 넘게 잃은 수. */
  huge: number;
  killOfBig: number;
  bigForKill: number;
  loss: number;
  /** δ ≥ 1.5 중 바로 다음 국면의 빠른 탐색(1만 노드)이 이미 1 로짓 넘게 손해를 본 수 — 얕게 읽어도 보이는 실수. */
  visible: number;
  visibleOf: number;
}
const newTally = (): Tally => ({
  n: 0,
  big: TH.map(() => 0),
  kill: 0,
  even: 0,
  burst: 0,
  huge: 0,
  killOfBig: 0,
  bigForKill: 0,
  loss: 0,
  visible: 0,
  visibleOf: 0,
});
function add(t: Tally, d: number, own: number, best: number, quickNext: number | null) {
  t.n++;
  t.loss += d;
  TH.forEach((x, k) => d >= x && t.big[k]!++);
  const killed = best > LOST && killMoves(own) <= SHORT;
  if (killed) t.kill++;
  const pct = (v: number) => 1 / (1 + Math.exp(-clamp(v) / EV_SCALE));
  if (pct(best) >= 0.25 && pct(best) <= 0.75) {
    t.even++;
    if (pct(own) <= 0.05) t.burst++;
  }
  if (d >= 4) t.huge++;
  if (d >= 1.5) {
    t.bigForKill++;
    if (killed) t.killOfBig++;
    if (quickNext !== null) {
      t.visibleOf++;
      if ((clamp(best) + clamp(quickNext)) / EV_SCALE >= 1) t.visible++;
    }
  }
}
/** 외길 국면(최선과 둘째의 차이 ≥ 2 로짓, 결판 전): 손실 분포 맞춤에서 빠지는 국면. [국면, 놓침(δ ≥ 1), 한 방]. */
type Forced = [number, number, number];
function addForced(t: Forced, vals: number[], own: number) {
  const v = vals.map(clamp).sort((a, b) => b - a);
  if (v.length < 2 || Math.abs(v[0]!) >= DECIDED || (v[0]! - v[1]!) / EV_SCALE < 2) return;
  t[0]++;
  if ((v[0]! - clamp(own)) / EV_SCALE >= 1) t[1]++;
  if (Math.max(...vals) > LOST && killMoves(own) <= SHORT) t[2]++;
}
const forcedLine = (t: Forced) =>
  `${String(t[0]).padStart(7)}  ${pc(t[1], t[0])}  ${pc(t[2], t[0])}`;
const pc = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : "—").padStart(5);
const line = (t: Tally) =>
  `${String(t.n).padStart(7)}  ${TH.map((_, k) => pc(t.big[k]!, t.n)).join("  ")}   ${(
    (30 * t.big[2]!) /
    t.n
  ).toFixed(
    2,
  )}   ${pc(t.kill, t.n)}  ${pc(t.burst, t.even)}  ${pc(t.huge, t.big[2]!)}   ${pc(t.killOfBig, t.bigForKill)}   ${pc(t.visible, t.visibleOf)}   ${(t.loss / t.n).toFixed(3)}`;

// ── 봇 ────────────────────────────────────────────────────────────────────────────────────
const read = <T>(dir: string, re: RegExp): T[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => re.test(f.split(/[\\/]/).pop()!))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );
const games = new Map(
  read<GameResult>(resolve(opt("games")), /^games-\d+\.jsonl$/).map((g) => [g.id, g]),
);
const scores = read<ScoreRec>(resolve(opt("scores")), /^scores-\d+\.jsonl$/);
const bots = new Map<string, Tally>();
const botForced = new Map<string, Forced>();
for (const s of scores) {
  const g = games.get(s.id)!;
  for (const p of s.p) {
    if (p.i < MIN_PLY || p.i >= MAX_PLY) continue;
    const played = g.moves[p.i]!;
    if (p.f && p.f.c.length >= 2) {
      const at0 = p.f.c.find((c) => c[0] === played);
      const own0 = at0 ? raw(at0) : p.ch?.c.length ? -raw(p.ch.c[0]!) : null;
      if (own0 !== null) {
        const who = p.i % 2 === 0 ? g.black : g.white;
        const ft = botForced.get(who) ?? [0, 0, 0];
        botForced.set(who, ft);
        addForced(ft, p.f.c.map(raw), own0);
      }
    }
    const d = moveLoss(p, played, human.scoring.childOffset);
    if (d === null) continue;
    const at = p.f!.c.find((c) => c[0] === played);
    const own = at ? raw(at) : -raw(p.ch!.c[0]!);
    const best = Math.max(...p.f!.c.map(raw));
    const bot = p.i % 2 === 0 ? g.black : g.white;
    const t = bots.get(bot) ?? newTally();
    bots.set(bot, t);
    const nx = s.p.find((x) => x.i === p.i + 1);
    add(t, d, own, best, nx?.q.c.length ? raw(nx.q.c[0]!) : null);
  }
}
const shown = (bot: string) => {
  const r = ANCHOR_TABLE.ratings[bot]?.arena;
  return r === undefined ? NaN : toDisplay(r);
};
const level = new Map(LEVELS.map((l) => [l.bot, l.level]));

// ── 사람 ──────────────────────────────────────────────────────────────────────────────────
const EDGES = [
  0, 1500, 1600, 1700, 1800, 1900, 2000, 2100, 2200, 2300, 2400, 2500, 2600, 2700, 2800, 9999,
];
const F = readFeatures(resolve(opt("human", "work/b1h/agg")));
const { pos: P, games: G } = F;
const humans = EDGES.slice(1).map(newTally);
const humanForced = EDGES.slice(1).map((): Forced => [0, 0, 0]);
for (let i = 0; i < F.nPos; i++) {
  const n = P.nc[i]!;
  if (n < 2 || P.ply[i]! < MIN_PLY || P.ply[i]! >= MAX_PLY) continue;
  const black = P.ply[i]! % 2 === 0;
  if ((black ? G.sb : G.sw)[P.game[i]!]! > 80) continue;
  let top = -Infinity;
  let second = -Infinity;
  let bestRaw = -Infinity;
  for (let j = 0; j < n; j++) {
    const r = P.v[i * NBEST + j]!;
    bestRaw = Math.max(bestRaw, r);
    const x = clamp(r);
    if (x > top) [second, top] = [top, x];
    else if (x > second) second = x;
  }
  const pi = P.pi[i]!;
  const ch = P.ch[i]!;
  if (pi < 0 && ch === NONE) continue;
  const own = pi >= 0 ? P.v[i * NBEST + pi]! : ch;
  const rr = (black ? G.rb : G.rw)[P.game[i]!]!;
  addForced(
    humanForced[EDGES.findIndex((e, k) => rr >= e && rr < EDGES[k + 1]!)]!,
    Array.from(P.v.subarray(i * NBEST, i * NBEST + n)),
    own,
  );
  if (Math.abs(top) >= DECIDED || (top - second) / EV_SCALE >= 2) continue;
  const v =
    pi >= 0 ? clamp(own) : clamp(Math.abs(ch) >= CLAMP ? ch : ch + human.scoring.childOffset);
  const d = Math.max(0, top - v) / EV_SCALE;
  const r = (black ? G.rb : G.rw)[P.game[i]!]!;
  const b = EDGES.findIndex((e, k) => r >= e && r < EDGES[k + 1]!);
  const nq =
    i + 1 < F.nPos &&
    P.game[i + 1] === P.game[i] &&
    P.ply[i + 1] === P.ply[i]! + 1 &&
    P.q[i + 1] !== NONE
      ? P.q[i + 1]!
      : null;
  add(humans[b]!, d, own, bestRaw, nq);
}

const head =
  "                 국면    δ≥1.0  δ≥1.5  δ≥2.0  30수당δ≥2  한방   터짐  δ≥2중4+  큰실수중한방  얕게보임  평균δ";
console.log("사람(B1h, 60수 앞)\n" + head);
EDGES.slice(1).forEach((e, k) =>
  console.log(`${`${EDGES[k]}~${e === 9999 ? "" : e}`.padEnd(16)} ${line(humans[k]!)}`),
);
console.log(
  "\n봇(4단계 final 채점, 지금 정책, 60수 앞)\n단계 봇            표시 " + head.trimStart(),
);
for (const [bot, t] of [...bots].sort((x, y) => shown(x[0]) - shown(y[0])))
  console.log(
    `${String(level.get(bot) ?? "").padStart(2)}  ${bot.padEnd(13)} ${shown(bot).toFixed(0).padStart(5)}  ${line(t)}`,
  );

console.log(
  "\n외길 국면(손실 분포 맞춤에서 빠지는 국면): 최선만 버티는데 다른 수를 둔 비율(δ ≥ 1), 한 방",
);
console.log("사람            국면     놓침   한방");
EDGES.slice(1).forEach((e, k) =>
  console.log(`${`${EDGES[k]}~${e === 9999 ? "" : e}`.padEnd(14)} ${forcedLine(humanForced[k]!)}`),
);
console.log("봇               표시   국면     놓침   한방");
for (const [bot, t] of [...botForced].sort((x, y) => shown(x[0]) - shown(y[0])))
  console.log(`${bot.padEnd(13)} ${shown(bot).toFixed(0).padStart(5)} ${forcedLine(t)}`);
