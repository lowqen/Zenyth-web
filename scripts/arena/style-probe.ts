/**
 * 금수 함정 스타일이 왜 수에 안 보이나(2026-12-18, 4단계 «남은 문제»). 함정 스타일 봇이 백으로 둔 판을 배포 WASM 으로
 * 다시 두고, 8 ~ 39수의 백 차례마다 같은 국면에서
 *   - 봇이 본 후보 중 스타일 창 안에 함정 점수(`trapScore`)가 0 보다 큰 후보가 있었나,
 *   - 그 후보들이 가진 확률 몫이 스타일 전(Regan) · 뒤에 얼마였나,
 *   - 실제로 고른 수가 함정 수(`style-check.ts` 의 «둔 수 가까이 흑 금수»)였나 — 봇 그대로 · 중반 확인 읽기를 끈 봇 ·
 *     함정 무게를 0 으로 둔 봇 · 바탕 단계 봇
 * 를 센다. 같은 국면 · 같은 씨앗이라 차이는 정의에서만 나온다.
 *
 * `--axis defense`(수비 스타일, 예: 성벽)는 흑백 모두의 봇 차례에서, 고른 수가 «상대가 두면 3 · 4 가 되는 칸»
 * (스타일 특징 `defense` > 0)인 비율과 `style-check.ts` 의 수비 비율(상대가 방금 만든 열린 3 을 막음)을 함께 센다.
 *
 * `--axis attack`(공격 스타일, 예: 불꽃)은 고른 수가 «내가 두면 3 · 4 가 되는 칸»인 비율이다.
 *
 * **스타일 판정(2026-12-18 사용자 결정으로 `style-check.ts` 대신)**: 같은 국면에서 «봇 그대로 − 그 축 무게 0» 의 축 수
 * 비율 차이를 판 단위 부트스트랩 95% 로 내고, 무게 ≥ 0.5 면 아래 끝 > 0 이어야 통과다(실패면 종료 코드 1).
 *
 *   pnpm exec tsx scripts/arena/style-probe.ts [--bot yeou] [--games 12]
 *   pnpm exec tsx scripts/arena/style-probe.ts --bot seongbyeok --axis defense [--games 12]
 *   pnpm exec tsx scripts/arena/style-probe.ts --bot bulkkot --axis attack [--games 12]
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BotDefinition } from "../../src/core/bots/definition";
import { Grid, colorToMove, opponentOf } from "../../src/core/bots/grid";
import {
  chooseMove,
  newBotGameState,
  trapScore,
  type BotDecision,
} from "../../src/core/bots/policy";
import { seededRng } from "../../src/core/bots/rng";
import { ROSTER } from "../../src/core/bots/roster";
import { EQUAL_BAND, reganWeights } from "../../src/core/bots/select";
import { EV_SCALE } from "../../src/core/bots/values";
import { RENJU, threatsAt, threatsIfPlaced } from "../../src/core/bots/shapes";
import { fromKey, type Move } from "../../src/core/model/move";
import { nativePort } from "../bot-native-port";
import { arenaBot, rosterName } from "./anchors";
import { playGame } from "./game";
import { LEVELS } from "./levels";
import { plan } from "./plans";
import { wasmEngine } from "./pool";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const id = opt("bot", "yeou");
const nGames = Number(opt("games", "12"));
const axis = opt("axis", "trap");
if (axis !== "trap" && axis !== "defense" && axis !== "attack")
  throw new Error(`--axis 는 trap · defense · attack: ${axis}`);

const AXIS_LABEL = { trap: "함정", defense: "수비", attack: "공격" } as const;
const def = ROSTER.find((b) => b.id === id);
if (!def) throw new Error(`명단에 없는 봇: ${id}`);
const name = rosterName(def);
const baseLevel = LEVELS.reduce((a, l) =>
  Math.abs((l.target ?? 9999) - def.target) < Math.abs((a.target ?? 9999) - def.target) ? l : a,
);
const variants: [string, BotDefinition][] = [
  ["봇 그대로", def],
  ["확인 읽기 끔", { ...def, skill: (({ midGuard: _, ...k }) => k)(def.skill) }],
  [`${AXIS_LABEL[axis]} 0`, { ...def, style: { ...def.style, [axis]: 0 } }],
  [`바탕 ${baseLevel.level}단계`, arenaBot(baseLevel.bot)],
];

const e = wasmEngine(ROOT);
await e.start({ boardSize: 15, rule: 4 });
const port = nativePort(e);

const near2 = (a: Move, b: Move) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 2;
const sameMove = (a: Move, b: Move) => a.x === b.x && a.y === b.y;
/** 고른 수가 이 축의 수인가. 함정: 둔 수 가까이 흑 금수(style-check 의 함정 수). 수비: 상대가 두면 3 · 4 가 되는 칸. */
/** 공격은 내가 두면 3 · 4 가 되는 칸(정책의 `attack` 특징과 같음). */
const isAxisMove = async (moves: Move[], m: Move) => {
  if (axis === "trap") return (await port.forbidden([...moves, m])).some((b) => near2(b, m));
  const g = Grid.fromMoves(moves, 15);
  const me = colorToMove(moves.length);
  return threatsIfPlaced(g, m, axis === "attack" ? me : opponentOf(me), RENJU).length > 0;
};
/** 정책이 쓰는 특징 값(> 0 이면 스타일이 닿는다). */
const feature = async (grid: Grid, moves: Move[], m: Move) => {
  if (axis === "trap") return trapScore(grid, m, await port.forbidden([...moves, m]), RENJU);
  const me = colorToMove(moves.length);
  return threatsIfPlaced(grid, m, axis === "attack" ? me : opponentOf(me), RENJU).length;
};
/** style-check 의 수비: 상대가 방금 만든 열린 3 의 막는 칸에 둠. */
const blocksThree = (moves: Move[], m: Move) => {
  const last = moves.at(-1);
  if (!last) return false;
  const g = Grid.fromMoves(moves, 15);
  return threatsAt(g, last, RENJU).some(
    (t) => t.kind === "three" && t.points.some((p) => sameMove(p, m)),
  );
};

const specs = plan("final")
  .filter((g) => g.white === name || (axis !== "trap" && g.black === name))
  .slice(0, nGames);
let positions = 0;
let withTrapCand = 0;
let windowSize = 0;
let massBefore = 0;
let massAfter = 0;
const reasons = new Map<string, number>();
const chosen = variants.map(() => 0);
const selectOnly = variants.map(() => 0);
const blocked = variants.map(() => 0);
/** 판마다 [국면 수, 봇 그대로의 축 수, 무게 0 의 축 수] — 판정용. */
const perGame: [number, number, number][] = [];
let selectN = 0;

for (const g of specs) {
  const r = await playGame(g, port);
  const moves = r.moves.map((k) => fromKey(k, 15));
  const side = r.white === name ? 1 : 0;
  perGame.push([0, 0, 0]);
  for (let i = Math.max(8, r.opening.length); i < Math.min(40, moves.length); i++) {
    if (i % 2 !== side) continue; // 봇 차례(함정은 백만)
    perGame.at(-1)![0]++;
    const pre = moves.slice(0, i);
    const decs: BotDecision[] = [];
    for (const [, bot] of variants)
      decs.push(
        await chooseMove({
          moves: pre,
          bot,
          rng: seededRng(g.id * 100 + i),
          engine: port,
          state: newBotGameState(),
        }),
      );
    positions++;
    const d0 = decs[0]!;
    reasons.set(d0.reason, (reasons.get(d0.reason) ?? 0) + 1);
    for (let v = 0; v < variants.length; v++) {
      if (await isAxisMove(pre, decs[v]!.move)) {
        chosen[v]!++;
        if (v === 0) perGame.at(-1)![1]++;
        if (v === 2) perGame.at(-1)![2]++;
        if (d0.reason === "select") selectOnly[v]!++;
      }
      if (blocksThree(pre, decs[v]!.move)) blocked[v]!++;
    }
    if (d0.reason !== "select" || d0.considered.length === 0) continue;
    selectN++;
    // 스타일 창 안의 후보와 그 함정 점수(정책과 같은 식).
    const values = d0.considered.map((c) => c.value);
    const best = Math.max(...values);
    const grid = Grid.fromMoves(pre, 15);
    const traps: number[] = [];
    for (const c of d0.considered)
      traps.push(
        (best - c.value) / EV_SCALE > def.style.window ? 0 : await feature(grid, pre, c.move),
      );
    windowSize += values.filter((v) => (best - v) / EV_SCALE <= def.style.window).length;
    if (traps.some((t) => t > 0)) withTrapCand++;
    const before = reganWeights(values, def.skill.s, def.skill.c, EQUAL_BAND);
    const sum = (w: number[]) => w.reduce((s, x) => s + x, 0) || 1;
    const after = d0.considered.map((c) => c.weight);
    massBefore += before.reduce((s, w, k) => s + (traps[k]! > 0 ? w : 0), 0) / sum(before);
    massAfter += after.reduce((s, w, k) => s + (traps[k]! > 0 ? w : 0), 0) / sum(after);
  }
  process.stdout.write(".");
}
e.stop();

const pct = (x: number, n: number) => (n ? `${((100 * x) / n).toFixed(1)}%` : "—");
console.log(
  `\n${def.name.ko}(${name}) ${axis} · ${specs.length}판 · 8~39수 봇 차례 ${positions}국면`,
);
console.log(
  `  고른 까닭: ${[...reasons].map(([k, v]) => `${k} ${pct(v, positions)}`).join(" · ")}`,
);
console.log(
  `  고르기(select) ${selectN}국면: 창 안 후보 평균 ${(windowSize / Math.max(1, selectN)).toFixed(1)}개, ` +
    `${axis} 특징 > 0 후보가 있던 국면 ${pct(withTrapCand, selectN)}`,
);
console.log(
  `  그 후보들의 확률 몫(국면 평균): 스타일 전 ${pct(massBefore, selectN)} → 뒤 ${pct(massAfter, selectN)}`,
);
variants.forEach(([label], v) =>
  console.log(
    `  ${label.padEnd(10)} ${axis} 수 ${pct(chosen[v]!, positions)} (고르기 국면만 ${pct(selectOnly[v]!, selectN)})` +
      (axis === "defense" ? ` · style-check 수비(열린 3 막음) ${pct(blocked[v]!, positions)}` : ""),
  ),
);

// 판정(2026-12-18 규칙 변경, 설계 §8 «4단계 결과» 남은 문제): 같은 국면에서 봇 그대로 − 무게 0 의 축 수 비율 차이를
// 판 단위 부트스트랩(2,000번)으로 내고, 무게가 0.5 이상이면 95% 아래 끝 > 0, −0.5 이하면 위 끝 < 0 이어야 통과다.
const w = def.style[axis] ?? 0;
const diffOf = (gs: [number, number, number][]) => {
  const n = gs.reduce((t, x) => t + x[0], 0);
  return n ? gs.reduce((t, x) => t + x[1] - x[2], 0) / n : 0;
};
const rng = seededRng(20261218);
const boots: number[] = [];
for (let b = 0; b < 2000; b++)
  boots.push(diffOf(perGame.map(() => perGame[Math.floor(rng.next() * perGame.length)]!)));
boots.sort((a, b) => a - b);
const lo = boots[49]!;
const hi = boots[1949]!;
const pass = w >= 0.5 ? lo > 0 : w <= -0.5 ? hi < 0 : null;
const pp = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%p`;
console.log(
  `  판정(무게 ${w}): 봇 − 무게 0 = ${pp(diffOf(perGame))} [${pp(lo)} ~ ${pp(hi)}] ` +
    (pass === null ? "· 무게가 작아 판정 안 함" : pass ? "✓ 통과" : "✗ 실패"),
);
process.exit(pass === false ? 1 : 0);
