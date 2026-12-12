/**
 * 엔진 봇 25단계(docs/봇-대국-설계.md §4.2). 목표는 사람 척도(표시 레이팅)이고, 봇은 아레나 이름(`anchors.ts` 의
 * `arenaBot`)으로 정한다. 이름은 «세기 곡선»(앵커의 아레나 레이팅, §4.4)을 거꾸로 읽어 골랐다:
 * 목표 → 아레나(`arena-scale.json` 의 식을 거꾸로) → 그 아레나 레이팅이 나오는 공칭 · 후보 수 · s · 경계 실수.
 *
 * 25단계는 노드 상한의 엔진 최대(`max`)이고 잰 값을 그대로 보인다. 그 값이 3000 보다 낮아 21~24 는 2400 과 그 값
 * 사이를 다섯으로 나눴다(§4.2).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface Level {
  level: number;
  /** 표시 레이팅 목표. 25단계는 `null`(잰 값). */
  target: number | null;
  /** 아레나 이름. 정의를 바꾸면 이름이 바뀌어, 옛 정의의 판이 새 봇에 섞이지 않는다. */
  bot: string;
}

export const LEVELS: readonly Level[] = (
  [
    [250, "457L"],
    [400, "595L"],
    [550, "720L"],
    [700, "868L"],
    [850, "976L"],
    [1000, "1102L"],
    [1100, "1240L"],
    [1200, "1400x16b0.5"],
    [1300, "1400x16"],
    [1400, "1400"],
    [1500, "1485"],
    [1600, "1556"],
    [1700, "1640"],
    [1800, "1749"],
    [1900, "1851"],
    [2000, "1957"],
    [2100, "2055"],
    [2200, "2189"],
    [2300, "2355"],
    [2400, "2552"],
    [2490, "2734"],
    [2570, "2800x4s0.2"],
    [2660, "2800x3"],
    [2750, "2800x2s0.05"],
    [null, "max"],
  ] as const
).map(([target, bot], i) => ({ level: i + 1, target, bot }));

/** 봇 → 사람 척도 식(§4.1 1차 보정). */
export const SCALE_LINE = (
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../content/bots/arena-scale.json", import.meta.url)),
      "utf8",
    ),
  ) as { line: { a: number; b: number } }
).line;

export const toDisplay = (arena: number): number => SCALE_LINE.a * arena + SCALE_LINE.b;
export const toArena = (display: number): number => (display - SCALE_LINE.b) / SCALE_LINE.a;

/**
 * 2026-12-12 까지 잰 봇의 아레나 레이팅(사다리 두 번째 · 틈 메우기 · 환산식 대국 6,050판을 한 번에, 2000 고정).
 * 단계 봇의 대국 상대를 고르는 데만 쓴다 — 단계의 레이팅은 새 대국까지 모두 넣어 다시 맞춘다.
 */
export const MEASURED: Readonly<Record<string, number>> = {
  "250L": 164,
  "400L": 206,
  "550L": 355,
  "700L": 536,
  "850L": 676,
  "1000L": 879,
  "1150L": 1045,
  "1300L": 1118,
  "1450L": 1140,
  "1400x16": 1295,
  "1400x12": 1331,
  "1400": 1383,
  "1500": 1494,
  "1600": 1638,
  "1700": 1722,
  "1800": 1817,
  "1900": 1913,
  "2000": 2000,
  "2100": 2109,
  "2200": 2163,
  "2300": 2188,
  "2400": 2310,
  "2500": 2319,
  "2600": 2383,
  "2700": 2420,
  "2800": 2476,
  "2800x4": 2560,
  "2800x3": 2595,
  "2800x2": 2668,
  max: 2774,
};

/** 아레나 레이팅 `r` 에 가장 가까운 잰 봇 `k` 개(자기 자신은 뺀다). */
export function nearestMeasured(r: number, k: number, except: string): string[] {
  return Object.entries(MEASURED)
    .filter(([n]) => n !== except)
    .sort((a, b) => Math.abs(a[1] - r) - Math.abs(b[1] - r))
    .slice(0, k)
    .map(([n]) => n);
}
