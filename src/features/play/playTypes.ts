import type { AdaptState } from "../../core/bots/adaptive";
import type { BotGameState } from "../../core/bots/policy";
import type { ReferenceProfile } from "../../core/bots/reference";
import type { T10State } from "../../core/bots/taraguchi";
import type { StoneColor } from "../../core/model/game";
import type { Move } from "../../core/model/move";
import type { BotGameRow } from "../../data/db";

/** «봇과 대국»의 값 모양 — 고르기(`PlaySetup`), 한 판(`PlayGame`), 결과, 물음. 스토어는 `playStore`. */

/** 봇 대국의 판 크기. */
export const BOARD = 15;

export type PlayRule = "renju" | "taraguchi10";
/**
 * `balanced` 는 기준 대국 전용(아레나의 균형 5수 개시, §4.6). 고르는 화면에는 없다. RIF 는 뺐다(설계 «마무리 2단계» —
 * 흑이 세 수를 놓기만 하고 교환 · 5수 제시가 없어 흑 필승 주형을 고를 수 있었다).
 */
export type RenjuOpening = "none" | "swapFirst" | "balanced";
export type ColorChoice = "black" | "white" | "random";
export type FirstChoice = "me" | "bot" | "random";
/** `reference` 는 기준 대국(§4.6) — 도움 없이, 규칙 · 개시 · 색이 정해져 있다. */
export type PlayMode = "challenge" | "friendly" | "custom" | "reference";
/**
 * 블라인드 변형(B6): 판에 최근 몇 수의 돌만 보여요(`off` 는 다 보임, `0` 은 모두 숨김). 승패 · 금수는 진짜 판으로
 * 판정하고, 판이 끝나면 다 보여요. 이 판은 내 레이팅 추정에 넣지 않아요.
 */
export type PlayBlind = "off" | "8" | "4" | "2" | "0";
export const BLIND_CHOICES: readonly PlayBlind[] = ["off", "8", "4", "2", "0"];
/** 보이는 최근 수의 개수. 블라인드가 아니면 null. */
export const blindShown = (b: PlayBlind | undefined): number | null =>
  b === undefined || b === "off" ? null : Number(b);

/** 고르는 화면의 분류(§6). 엔진 · 기준 대국은 슬라이더, 나머지는 목록이다. 기준 대국은 레이팅 카드에서 연다. */
export type PlayCategory =
  "intro" | "beginner" | "intermediate" | "style" | "adaptive" | "engine" | "reference";

export interface PlaySetup {
  category: PlayCategory;
  /** 목록 분류에서 고른 봇. 엔진 분류면 쓰지 않는다. */
  botId: string | null;
  /** 고른 엔진 단계(1..25). */
  level: number;
  rule: PlayRule;
  opening: RenjuOpening;
  /** 렌주에서 내 색. */
  color: ColorChoice;
  /** 타라구치-10 에서 처음 흑을 쥘 쪽. */
  first: FirstChoice;
  mode: PlayMode;
  /** 블라인드 변형(B6). 옛 판본의 판에는 없어요(= `off`). */
  blind: PlayBlind;
}

export const DEFAULT_SETUP: PlaySetup = {
  category: "engine",
  botId: null,
  level: 10,
  rule: "renju",
  opening: "none",
  color: "black",
  first: "random",
  mode: "challenge",
  blind: "off",
};

/** 모드마다 쓸 수 있는 힌트 · 무르기 수(§7 «모드»). */
export const MODE_LIMITS: Readonly<Record<PlayMode, { hints: number; undos: number }>> = {
  challenge: { hints: 0, undos: 0 },
  friendly: { hints: 3, undos: 3 },
  custom: { hints: Infinity, undos: Infinity },
  reference: { hints: 0, undos: 0 },
};

export type PlayEnd = BotGameRow["end"];

export interface PlayResult {
  /** 이긴 색, 비기면 null. */
  winner: StoneColor | null;
  end: PlayEnd;
}

/** 봇 수 하나를 두기 전의 봇 상태 — 무르기가 걷은 봇 수만큼 되돌린다. */
export interface BotSnapshot {
  /** 그 봇 수의 수 번호(0부터, 둔 뒤 `moves.length − 1`). */
  ply: number;
  botState: BotGameState;
  talk: { lastPly: number; prevValue: number | null };
  adaptive?: AdaptState;
}

export interface PlayGame {
  setup: PlaySetup;
  /** 실제로 두는 봇(자유 렌주 색 보정으로 고른 단계와 다를 수 있다). */
  botId: string;
  /** 판 하나의 이름 — 끝난 뒤 무르고 다시 끝난 판 · 다른 탭이 같이 기록한 판을 한 판으로 묶는다. */
  gameId: string;
  /** 판을 시작할 때 봇의 판본. 판 도중에 봇을 다시 재도 시작 때 값으로 기록한다(추정이 «판본»으로 거른다). */
  botVersion: number;
  seed: number;
  moves: Move[];
  /** 지금 사람이 흑을 쥐었는가(교환으로 바뀐다). */
  humanBlack: boolean;
  t10: T10State | null;
  /** 첫 수 이후 교환의 결정을 마쳤는가. */
  swapFirstDone: boolean;
  /** 교환이 있었던 수 번호. */
  swaps: number[];
  botState: BotGameState;
  hints: number;
  undos: number;
  result: PlayResult | null;
  startedAt: number;
  /** 지금의 끝을 기록에 넣었는가. */
  saved: boolean;
  /** 한 번 끝난 적이 있다 — 끝난 뒤 무르고 이어 둔 판. 다시 끝나면 «이어진 끝»으로 적고 첫 기록은 그대로 둔다. */
  endedOnce?: boolean;
  /** 봇 수마다 그 수를 두기 전의 봇 상태(`undo` 가 되돌린다). */
  undoStack?: BotSnapshot[];
  /** 말풍선: 마지막으로 말한 수 번호와 지난 봇 수의 값(대국 중 말을 고른다, `core/bots/lines.ts`). */
  talk?: { lastPly: number; prevValue: number | null };
  /** 적응형 봇이면 지금 단계(§6). */
  adaptive?: AdaptState;
  /** 기준 대국이면 그때의 공개 레이팅과 개시 이름(§4.6). */
  reference?: { profile: ReferenceProfile; opening: string };
}

/** 사람에게 기다리는 판 바깥의 결정. */
export type PlayAsk =
  | { kind: "swap"; after: number }
  | { kind: "t10choice" }
  | { kind: "t10offer" }
  | { kind: "t10pick" };
