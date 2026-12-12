import levelsJson from "../../../content/bots/engine-levels.json";
import type { BotDefinition } from "./definition";
import { calibrated } from "./my-rating";

/**
 * 엔진 25단계(docs/봇-대국-설계.md §4.2). 정의와 레이팅은 아레나가 쓴
 * `content/bots/engine-levels.json` 그대로다 — 여기서 숫자를 고치지 않는다.
 */
export interface EngineLevel {
  level: number;
  bot: BotDefinition;
  /** 아레나에서 쓴 이름(앵커 표 `arena-anchors.json` 의 키). */
  arenaBot: string;
}

interface LevelsFile {
  engine: { sha256: string; nodeCap: number };
  levels: { level: number; bot: BotDefinition; arenaBot: string }[];
}

const LEVELS_FILE = levelsJson as unknown as LevelsFile;

export const ENGINE_LEVELS: readonly EngineLevel[] = LEVELS_FILE.levels.map((l) => ({
  level: l.level,
  bot: l.bot,
  arenaBot: l.arenaBot,
}));
/** 봇 레이팅을 잰 배포 엔진의 해시 — 판 기록에 함께 남긴다(§7.2). */
export const LEVELS_ENGINE_SHA = LEVELS_FILE.engine.sha256;

export const levelOf = (n: number): EngineLevel =>
  ENGINE_LEVELS[Math.max(1, Math.min(ENGINE_LEVELS.length, Math.round(n))) - 1]!;

export function findBot(id: string): EngineLevel | undefined {
  return ENGINE_LEVELS.find((l) => l.bot.id === id);
}

/** 봇의 레이팅. 아레나가 아직 안 쟀으면 목표. 봇의 수 고르기(북의 레이팅대 등)는 이 값을 쓴다. */
export const ratingOf = (b: BotDefinition): number => b.rating ?? b.target;

/** 화면에 보이는 레이팅 — 기준 사람 대국으로 교정했으면 그 몫을 더한다(§4.6). 교정 전에는 `ratingOf` 와 같다. */
export const shownRating = (b: BotDefinition): number => calibrated(ratingOf(b));
