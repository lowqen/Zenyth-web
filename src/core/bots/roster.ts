import rosterJson from "../../../content/bots/roster.json";
import { parseBot, type BotCategory, type BotDefinition } from "./definition";
import { adaptiveBot } from "./adaptive";
import { ENGINE_LEVELS, ratingOf, shownRating } from "./levels";
import type { BotInfo } from "./my-rating";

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

/** 어느 분류든 id 로(적응형은 단계마다 정의가 달라 여기 없다, `adaptive.ts`). */
export function anyBot(id: string): BotDefinition | undefined {
  return ROSTER.find((b) => b.id === id) ?? ENGINE_LEVELS.find((l) => l.bot.id === id)?.bot;
}

/**
 * 내 렌주 레이팅 추정(§7.2)에 쓰는 봇 값. 계열은 같은 약점을 나누는 봇끼리다: 입문 다섯은 같은 모양 점수 봇이라 한
 * 계열, 스타일 봇은 스타일마다(지금은 모두 다름), 엔진 단계는 단계마다 세기가 달라 저마다 따로다.
 */
function infoOf(b: BotDefinition, family: string): BotInfo {
  return {
    id: b.id,
    version: b.version,
    rating: shownRating(b),
    ci95: b.ratingCi ?? 150,
    family,
  };
}

export const RATED_BOTS: readonly BotInfo[] = [
  ...ENGINE_LEVELS.map((l) => infoOf(l.bot, `engine:${l.level}`)),
  ...ROSTER.map((b) => infoOf(b, b.category === "intro" ? "intro" : `style:${b.id}`)),
];

/** id 로 봇 값. 적응형 봇은 `adaptive` 로 표시해 추정에서 뺀다. */
export function botInfo(id: string): BotInfo | undefined {
  const a = adaptiveBot(id);
  if (a) return { id, version: a.version, rating: 0, ci95: 0, family: "adaptive", adaptive: true };
  return RATED_BOTS.find((b) => b.id === id);
}
