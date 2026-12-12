/** 아레나 대진표. 이름 하나가 판 목록 하나이고, 판 번호로 작업을 나눈다(같은 쌍은 늘 같은 작업). */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { GameSpec } from "./game";
import { LEVELS, MEASURED, MEASURED_6050, nearestMeasured } from "./levels";

const openings = (
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../bench/sprt/openings-balanced.json", import.meta.url)),
      "utf8",
    ),
  ) as { openings: { name: string; moves: [number, number][] }[] }
).openings;

/** 자유 렌주: 흑 첫 수만 가운데(§4.5). */
const FREE_OPENING = { name: "free", moves: [[7, 7]] as [number, number][] };

/** 두 봇을 균형 개시(`free` 면 가운데 한 점)에서 흑백 바꿔 `pairs` 쌍. 판 번호 2k · 2k+1 이 한 쌍이다. */
function match(a: string, b: string, pairs: number, from: number, free = false): GameSpec[] {
  return Array.from({ length: pairs }, (_, p) => {
    const o = free ? FREE_OPENING : openings[p % openings.length]!;
    const spec = (id: number, black: string, white: string): GameSpec => ({
      id,
      black,
      white,
      opening: o.moves.map(([x, y]) => y * 15 + x),
      openingName: o.name,
    });
    return [spec(from + 2 * p, a, b), spec(from + 2 * p + 1, b, a)];
  }).flat();
}

/** 약한 쪽부터. 모양 점수 봇(L) 뒤에 엔진 봇(사람 1400~2700 에 맞춘 값)이 이어지고, 끝은 실수 없는 봇이다. */
export const LADDER: readonly string[] = [
  ...[250, 400, 550, 700, 850, 1000, 1150, 1300].map((r) => `${r}L`),
  ...[1400, 1500, 1600, 1700, 1800, 1900, 2000, 2100, 2200, 2300, 2400, 2500, 2600, 2700].map(
    String,
  ),
  "max",
];

/** 사다리에서 200점 넘게 벌어진 두 곳 — 모양 점수와 엔진의 경계, 맨 위. 후보 수를 바꿔 사이를 메워 본다. */
export const GAP_LOW: readonly string[] = [
  "1150L",
  "1300L",
  "1450L",
  "1400x16",
  "1400x12",
  "1400",
  "1500",
];
export const GAP_TOP: readonly string[] = [
  "2500",
  "2700",
  "2800",
  "2800x4",
  "2800x3",
  "2800x2",
  "max",
];

/** 봇 점수를 사람 레이팅으로 옮기는 식(§4.1)을 맞출 앵커. 둔 수를 채점해 손실 분포가 닮은 사람 레이팅을 찾는다. */
export const SCALE: readonly string[] = [
  "1400x16",
  ...LADDER.filter((n) => /^\d+$/.test(n)),
  "2800x4",
  "2800x2",
  "max",
];

/** 앞뒤 `reach` 칸까지의 상대와 모두 `pairs` 쌍씩. */
function ladder(names: readonly string[], reach: number, pairs: number, from: number): GameSpec[] {
  const out: GameSpec[] = [];
  names.forEach((a, i) => {
    for (let j = i + 1; j <= Math.min(names.length - 1, i + reach); j++)
      out.push(...match(a, names[j]!, pairs, from + out.length));
  });
  return out;
}

/**
 * 잰 값이 없는 단계 봇은 목표를 아레나로 옮겨 쓴다. 두 차례 모두 첫 환산식(표시 = 1.030 × 아레나 − 21)으로 상대를
 * 골랐다 — 대진표가 지금 `arena-scale.json` 에 따라 바뀌지 않게 그 식을 적어 둔다.
 */
const guess = (bot: string, target: number | null, table: Readonly<Record<string, number>>) =>
  table[bot] ?? (target === null ? table.max! : (target + 21) / 1.0295);

/**
 * 경계 · 꼭대기에서 손잡이의 기울기를 보려고 단계 봇 옆에 함께 재는 봇과 그 상대. 단계가 목표에서 벗어나면 이 값으로
 * 손잡이를 다시 정한다.
 */
export const LEVEL_PROBES: readonly [string, string[]][] = [
  ["1400x16b0.25", ["1450L", "1400x16"]],
  ["1400x16b1", ["1300L", "1450L"]],
  ["2800x4s0.3", ["2800", "2800x4"]],
  ["2800x2s0.15", ["2800x3", "2800x2"]],
  ["2800x2s0.02", ["2800x2", "max"]],
];

/** 첫 측정 때의 단계 봇(2026-12-12, 실행 48915729786). 대진표가 늘 같은 판을 내도록 얼려 둔다. */
const LEVELS_1: readonly string[] = [
  "457L",
  "595L",
  "720L",
  "868L",
  "976L",
  "1102L",
  "1240L",
  "1400x16b0.5",
  "1400x16",
  "1400",
  "1485",
  "1556",
  "1640",
  "1749",
  "1851",
  "1957",
  "2055",
  "2189",
  "2355",
  "2552",
  "2734",
  "2800x4s0.2",
  "2800x3",
  "2800x2s0.05",
  "max",
];

/**
 * 단계 측정(§4.2): 이웃 단계끼리, 그리고 단계마다 이미 잰 봇 가장 가까운 둘과 `pairs` 쌍씩. 잰 봇이 이어 주어 지난
 * 대국과 한 번에 맞출 수 있다. `only` 가 있으면 그 봇이 낀 대진만(바뀐 단계만 다시 잴 때).
 */
function levels(
  bots: readonly string[],
  pairs: number,
  from: number,
  table: Readonly<Record<string, number>>,
  only?: ReadonlySet<string>,
): GameSpec[] {
  const out: GameSpec[] = [];
  const add = (a: string, b: string) => {
    if (!only || only.has(a) || only.has(b)) out.push(...match(a, b, pairs, from + out.length));
  };
  bots.forEach((bot, i) => {
    const next = bots[i + 1];
    if (next) add(bot, next);
    if (only && !only.has(bot)) return;
    // 두 차례 모두 24단계 목표가 2750(첫 max 2835 로 나눈 값)이었다.
    const target = i === 23 ? 2750 : LEVELS[i]!.target;
    for (const ref of nearestMeasured(guess(bot, target, table), 2, bot, table)) add(bot, ref);
  });
  return out;
}

/** 자유 렌주 흑 이점(§4.5): 사다리 봇마다 자기 자신과, 그리고 바로 위 봇과 가운데 한 점에서. */
function free(pairs: number, from: number): GameSpec[] {
  const out: GameSpec[] = [];
  LADDER.forEach((a, i) => {
    out.push(...match(a, a, pairs, from + out.length, true));
    const b = LADDER[i + 1];
    if (b) out.push(...match(a, b, pairs, from + out.length, true));
  });
  return out;
}

/**
 * 기준 폰 확인(§4.4 «같은지 확인»): 폰(`/dev/bot-check`)과 CI 가 같은 판을 두고 결과를 견준다. [단계, 단계, 쌍 수].
 * 노드가 적은 단계 · 중간 · 상한 단계에서 하나씩. 폰에서 약 30분.
 */
export const DEVICE_MATCHES: readonly [number, number, number][] = [
  [10, 11, 10],
  [14, 15, 10],
  [19, 20, 8],
];

function device(from: number): GameSpec[] {
  const out: GameSpec[] = [];
  const bot = (k: number) => LEVELS[k - 1]!.bot;
  for (const [a, b, pairs] of DEVICE_MATCHES)
    out.push(...match(bot(a), bot(b), pairs, from + out.length));
  return out;
}

export function plan(name: string): GameSpec[] {
  switch (name) {
    case "ladder":
      return ladder(LADDER, 2, 40, 300_000);
    case "gap-low":
      return ladder(GAP_LOW, 2, 40, 400_000);
    case "gap-top":
      return ladder(GAP_TOP, 2, 40, 410_000);
    case "scale":
      return ladder(SCALE, 1, 25, 500_000);
    case "levels-1": {
      const out = levels(LEVELS_1, 40, 600_000, MEASURED_6050);
      for (const [bot, refs] of LEVEL_PROBES)
        for (const ref of refs) out.push(...match(bot, ref, 40, 600_000 + out.length));
      return out;
    }
    case "levels-2": {
      // 2차(실행 48919089633): 8 · 11 · 12단계를 바꾼 그때의 단계로 얼려 둔다.
      const now = LEVELS_1.map((b, i) => ({ 7: "1400x16b0.7", 10: "1500", 11: "1570" })[i] ?? b);
      return levels(now, 40, 610_000, MEASURED, new Set(now.filter((b) => !LEVELS_1.includes(b))));
    }
    case "free":
      return free(40, 700_000);
    case "device":
      return device(800_000);
    case "smoke":
      return ladder(["700L", "1500", "2000", "max"], 1, 1, 900_000);
    default:
      throw new Error(`모르는 대진표: ${name}`);
  }
}

export const pairOf = (id: number): number => id >> 1;
