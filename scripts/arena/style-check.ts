/**
 * 스타일이 수에 보이나(2026-12-14 전수 조사 개선 계획 F). 명단 봇마다 같은 목표의 엔진 단계(가장 가까운 단계)와
 * 견줘, 아래 비율을 판 단위 붓스트랩 95% 로 낸다. 엔진 없이 판 기록(`games-*.jsonl`)만 읽는다.
 *
 *   pnpm exec tsx scripts/arena/style-check.ts --games <판 기록 폴더> [--out style.json]
 *
 * - 공격: 8 ~ 39수의 봇 수 중 자기 4 · 열린 3 을 만든 수의 비율(상대 4 를 막는 수 빼고).
 * - 수비: 같은 수 중 상대가 방금 만든 열린 3 의 막는 칸(`points`)에 둔 비율.
 * - 금수 함정(백): 백으로 이긴 판 중 «백의 4(5 가 될 칸이 하나)를 흑이 막지 않고 진» 판에서, 그 칸이 흑의
 *   금수였던(엔진 `forbidden`) 판의 비율.
 * - 함정 수(백): 8 ~ 39수의 백 수 중 둔 수 가까이(체비쇼프 2) 흑 금수가 생긴 비율(함정 스타일과 바탕만, 엔진).
 * 스타일 값(`style`)이 0.5 이상(또는 −0.5 이하)인 쪽만 판정한다: 공격 > 0 이면 공격 비율이, 수비 > 0 이면 수비 비율이, 함정 > 0 이면
 * 함정 수 비율이 바탕 단계보다 높아야 한다(95% 범위의 아래 끝 > 바탕의 값).
 *
 * 2026-12-18 부터 스타일 판정은 `style-probe.ts`(같은 국면 짝 비교)가 맡는다. 다른 판끼리 견주는 이 비율은 상대 · 국면
 * 차이에 묻혀서(설계 §8 «4단계 결과» 남은 문제), 여기 판정은 참고로만 남긴다.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Grid, colorToMove } from "../../src/core/bots/grid";
import { ROSTER } from "../../src/core/bots/roster";
import { seededRng } from "../../src/core/bots/rng";
import { threatsAt, type Threat } from "../../src/core/bots/shapes";
import { fromKey, type Move } from "../../src/core/model/move";
import type { GameResult } from "./game";
import { nativePort } from "../bot-native-port";
import { LEVELS } from "./levels";
import { wasmEngine } from "./pool";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const dir = resolve(opt("games") ?? "work/deep/out");
const games: GameResult[] = (readdirSync(dir, { recursive: true }) as string[])
  .filter((f) => /^games-\d+\.jsonl$/.test(f.split(/[\\/]/).pop()!))
  .flatMap((f) =>
    readFileSync(join(dir, f), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as GameResult),
  );

const strong = (t: Threat) => t.kind === "four" || t.kind === "openFour" || t.kind === "three";
const same = (a: Move, b: Move) => a.x === b.x && a.y === b.y;

/** 판 하나에서 봇(흑 0 · 백 1) 쪽 셈. */
interface Tally {
  /** 금수 확인이 필요한 판: 흑이 막지 않은 칸과 그때까지의 수순. */
  ask?: { moves: Move[]; point: Move };
  moves: number;
  attack: number;
  defense: number;
  whiteWin: number;
  trapWin: number;
  /** 백 수 뒤 국면(금수를 물을 것)과 그 수. */
  white: { moves: Move[]; at: Move }[];
  /** 둔 수 가까이(체비쇼프 2) 흑 금수가 생긴 백 수. */
  trapMove: number;
}
function tally(g: GameResult, side: 0 | 1, trap: boolean): Tally {
  const t: Tally = {
    moves: 0,
    attack: 0,
    defense: 0,
    whiteWin: 0,
    trapWin: 0,
    white: [],
    trapMove: 0,
  };
  const grid = new Grid(15);
  const moves = g.moves.map((k) => fromKey(k, 15));
  let prevThreats: Threat[] = [];
  moves.forEach((m, i) => {
    grid.set(m.x, m.y, colorToMove(i));
    const mine = threatsAt(grid, m);
    if (i % 2 === side && i >= 8 && i < 40 && i >= g.opening.length) {
      const mustBlock = prevThreats.some((x) => x.kind === "four" || x.kind === "openFour");
      if (!mustBlock && !mine.some((x) => x.kind === "five")) {
        t.moves++;
        if (trap && side === 1) t.white.push({ moves: moves.slice(0, i + 1), at: m });
        if (mine.some(strong)) t.attack++;
        if (prevThreats.some((x) => x.kind === "three" && x.points.some((p) => same(p, m))))
          t.defense++;
      }
    }
    prevThreats = mine;
  });
  if (side === 1 && g.score === 0) {
    t.whiteWin = 1;
    // 백이 5 를 만든 수의 바로 앞 백 수가 4(5 칸 하나)를 만들었고, 흑이 그 칸을 막지 않았다.
    const n = moves.length;
    if (n >= 3 && (n - 1) % 2 === 1) {
      const g2 = new Grid(15);
      moves.slice(0, n - 2).forEach((m, i) => g2.set(m.x, m.y, colorToMove(i)));
      const prevWhite = moves[n - 3]!;
      const fours = threatsAt(g2, prevWhite).filter((x) => x.kind === "four");
      const blackReply = moves[n - 2]!;
      if (
        fours.length === 1 &&
        fours[0]!.points.length === 1 &&
        !same(fours[0]!.points[0]!, blackReply)
      )
        t.ask = { moves: moves.slice(0, n - 2), point: fours[0]!.points[0]! };
    }
  }
  return t;
}

const STYLE = ROSTER.filter((r) => r.category === "style");
const keyOf = (id: string) =>
  games.map((g) => g.black).find((k) => k === `bot:${id}` || k.startsWith(`bot:${id}@`));
const baseOf = (target: number) =>
  LEVELS.reduce((a, l) =>
    Math.abs((l.target ?? 9999) - target) < Math.abs((a.target ?? 9999) - target) ? l : a,
  );
/** 함정 수를 셀 봇(함정 스타일과 그 바탕 단계). */
const trapBots = new Set(
  STYLE.filter((b) => (b.style?.trap ?? 0) > 0).flatMap((b) => [keyOf(b.id), baseOf(b.target).bot]),
);

/** 봇의 판마다 셈. */
const byBot = new Map<string, Tally[]>();
for (const g of games) {
  if (g.openingName === "t10") continue;
  for (const side of [0, 1] as const) {
    const bot = side === 0 ? g.black : g.white;
    const t = tally(g, side, trapBots.has(bot));
    const xs = byBot.get(bot);
    if (xs) xs.push(t);
    else byBot.set(bot, [t]);
  }
}

// 금수였나(엔진).
const asks = [...byBot.values()].flat().filter((t) => t.ask);
const whites = [...byBot.values()].flat().filter((t) => t.white.length);
if (asks.length || whites.length) {
  const e = wasmEngine(ROOT);
  await e.start({ boardSize: 15, rule: 4 });
  const port = nativePort(e);
  for (const t of asks) {
    const ban = await port.forbidden(t.ask!.moves);
    if (ban.some((b) => same(b, t.ask!.point))) t.trapWin = 1;
  }
  for (const t of whites)
    for (const w of t.white) {
      const ban = await port.forbidden(w.moves);
      if (ban.some((b) => Math.max(Math.abs(b.x - w.at.x), Math.abs(b.y - w.at.y)) <= 2))
        t.trapMove++;
    }
  e.stop();
}

type Key = "attack" | "defense" | "trapWin" | "trapMove";
const ratio = (ts: Tally[], k: Key) => {
  const den = ts.reduce(
    (s, t) => s + (k === "trapWin" ? t.whiteWin : k === "trapMove" ? t.white.length : t.moves),
    0,
  );
  return den ? ts.reduce((s, t) => s + t[k], 0) / den : NaN;
};
function boot(ts: Tally[], k: Key): [number, number] {
  const rng = seededRng(20261214);
  const xs: number[] = [];
  for (let b = 0; b < 400; b++) {
    const s = Array.from({ length: ts.length }, () => ts[Math.floor(rng.next() * ts.length)]!);
    xs.push(ratio(s, k));
  }
  xs.sort((a, b) => a - b);
  return [xs[10]!, xs[389]!];
}

const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : "—");
const rows: unknown[] = [];
let fail = 0;
for (const b of STYLE) {
  const key = keyOf(b.id);
  const base = baseOf(b.target);
  const mine = key ? byBot.get(key)! : [];
  const ref = byBot.get(base.bot) ?? [];
  const out: Record<string, unknown> = { bot: b.id, base: base.level, games: mine.length };
  const parts: string[] = [];
  for (const [k, w] of [
    ["attack", b.style?.attack ?? 0],
    ["defense", b.style?.defense ?? 0],
    ["trapMove", b.style?.trap ?? 0],
    ["trapWin", 0],
  ] as const) {
    if (!mine.length || !ref.length) continue;
    const v = ratio(mine, k);
    const ci = boot(mine, k);
    const r = ratio(ref, k);
    // 무게가 작으면(|w| < 0.5) 수에 드러나길 기대하지 않는다(참고).
    const pass = w >= 0.5 ? ci[0] > r : w <= -0.5 ? ci[1] < r : null;
    if (pass === false) fail++;
    out[k] = { value: v, ci, base: r, pass };
    if (w !== 0 || (k === "trapWin" && (b.style?.trap ?? 0) > 0))
      parts.push(
        `${pass === null ? "·" : pass ? "✓" : "✗"} ${k} ${pct(v)}[${pct(ci[0])}~${pct(ci[1])}] 바탕 ${pct(r)}`,
      );
  }
  rows.push(out);
  console.log(
    `${b.id.padEnd(11)} 바탕 ${base.level}단계 ${mine.length}판  ${parts.join(" · ") || "스타일 값 없음"}`,
  );
}
console.log(`스타일 판정: 실패 ${fail}`);
const outFile = opt("out");
if (outFile) writeFileSync(resolve(outFile), JSON.stringify({ rows }, null, 1) + "\n");
process.exit(fail > 0 ? 1 : 0);
