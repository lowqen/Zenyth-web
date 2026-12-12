import rosterJson from "../../../content/bots/roster.json";
import { parseBot, type BotCategory, type BotDefinition } from "./definition";
import { ENGINE_LEVELS, ratingOf } from "./levels";

/**
 * 엔진 25단계 밖의 봇(docs/봇-대국-설계.md §6): 입문 · 스타일. 정의는 `content/bots/roster.json` 한 파일이고,
 * `rating` · `ratingCi` · `measured` 는 아레나가 쓴다(`scripts/arena/roster-fit.ts`). 봇을 더할 때는 이 파일에
 * 정의만 더하면 된다.
 */
interface RosterFile {
  bots: unknown[];
}

export const ROSTER: readonly BotDefinition[] = (rosterJson as unknown as RosterFile).bots.map(
  (b) => parseBot(b),
);

/** 고르는 화면의 분류 순서. 엔진은 슬라이더라 따로 그린다. */
export const LISTED_CATEGORIES: readonly BotCategory[] = ["intro", "style"];

/** 분류의 봇을 레이팅 순으로. */
export const botsIn = (c: BotCategory): BotDefinition[] =>
  ROSTER.filter((b) => b.category === c).sort((a, b) => ratingOf(a) - ratingOf(b));

/** 어느 분류든 id 로. */
export function anyBot(id: string): BotDefinition | undefined {
  return ROSTER.find((b) => b.id === id) ?? ENGINE_LEVELS.find((l) => l.bot.id === id)?.bot;
}
