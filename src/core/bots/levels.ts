import levelsJson from "../../../content/bots/engine-levels.json";
import freeJson from "../../../content/bots/free-renju.json";
import type { BotDefinition } from "./definition";
import type { Color } from "./grid";
import { BLACK } from "./grid";

/**
 * 엔진 25단계(docs/봇-대국-설계.md §4.2)와 자유 렌주 색 보정(§4.5). 정의와 레이팅은 아레나가 쓴
 * `content/bots/engine-levels.json` 그대로다 — 여기서 숫자를 고치지 않는다.
 */
export interface EngineLevel {
  level: number;
  bot: BotDefinition;
}

interface LevelsFile {
  engine: { sha256: string; nodeCap: number };
  levels: { level: number; bot: BotDefinition }[];
}
interface FreeFile {
  bands: { from: number; to: number; advantage: number; ci95: number }[];
}

const LEVELS_FILE = levelsJson as unknown as LevelsFile;
const FREE = freeJson as unknown as FreeFile;

export const ENGINE_LEVELS: readonly EngineLevel[] = LEVELS_FILE.levels.map((l) => ({
  level: l.level,
  bot: l.bot,
}));
/** 봇 레이팅을 잰 배포 엔진의 해시 — 판 기록에 함께 남긴다(§7.2). */
export const LEVELS_ENGINE_SHA = LEVELS_FILE.engine.sha256;

export const levelOf = (n: number): EngineLevel =>
  ENGINE_LEVELS[Math.max(1, Math.min(ENGINE_LEVELS.length, Math.round(n))) - 1]!;

export function findBot(id: string): EngineLevel | undefined {
  return ENGINE_LEVELS.find((l) => l.bot.id === id);
}

/** 봇의 표시 레이팅. 아레나가 아직 안 쟀으면 목표. */
export const ratingOf = (b: BotDefinition): number => b.rating ?? b.target;

/**
 * 자유 렌주의 흑 이점 A(레이팅 점수, §4.5) — 표시 레이팅대마다 잰 값을 대의 가운데에 두고 그 사이는 곧게 잇는다.
 * `P(흑 승) = logistic((R흑 − R백 + A) / 400)`.
 */
export function freeRenjuAdvantage(rating: number): number {
  const pts = FREE.bands.map((b) => ({
    // 마지막 대는 위가 열려 있다(to 9999) — 아래 끝에서 200 위를 가운데로 친다.
    r: b.to > 5000 ? b.from + 200 : (b.from + b.to) / 2,
    a: b.advantage,
  }));
  if (rating <= pts[0]!.r) return pts[0]!.a;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1]!;
    const q = pts[i]!;
    if (rating <= q.r) return p.a + ((q.a - p.a) * (rating - p.r)) / (q.r - p.r);
  }
  return pts[pts.length - 1]!.a;
}

/** 이 봇이 그 색으로 자유 렌주를 두면 균형 개시의 몇 점짜리 상대로 느껴지는가. */
export function feltRating(b: BotDefinition, botColor: Color): number {
  const r = ratingOf(b);
  const a = freeRenjuAdvantage(r);
  return Math.round(botColor === BLACK ? r + a : r - a);
}

/** 보정이 «됐다»고 보는 체감 차이. 단계 사이가 약 100점이라 그 절반이다. */
export const COLOR_FIT = 50;

export interface ColorPick {
  /** 실제로 둘 단계. */
  level: EngineLevel;
  /** 그 단계가 그 색으로 둘 때의 체감 레이팅. */
  felt: number;
  /** 체감이 고른 봇의 레이팅에서 `COLOR_FIT` 안인가. 아니면 «타라구치-10 을 권해요». */
  fits: boolean;
}

/**
 * 자유 렌주에서 봇의 색 보정(`colorTheta`, §4.5) — 고른 단계의 레이팅 R 에 체감이 가장 가까운 단계를 고른다.
 * 봇이 흑이면 더 낮은 단계, 백이면 더 높은 단계가 된다. 정의의 숫자는 그대로 두고 단계만 바꾼다.
 */
export function freeRenjuPick(chosen: EngineLevel, botColor: Color): ColorPick {
  const target = ratingOf(chosen.bot);
  let best: ColorPick | null = null;
  for (const l of ENGINE_LEVELS) {
    const felt = feltRating(l.bot, botColor);
    const d = Math.abs(felt - target);
    if (!best || d < Math.abs(best.felt - target)) best = { level: l, felt, fits: d <= COLOR_FIT };
  }
  return best!;
}
