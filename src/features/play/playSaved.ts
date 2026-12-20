import { ADAPTIVE, adaptiveBot, adaptiveDefinition, startLevel } from "../../core/bots/adaptive";
import { ENGINE_LEVELS } from "../../core/bots/levels";
import { anyBot } from "../../core/bots/roster";
import { newBotGameState } from "../../core/bots/policy";
import { moveKey, type Move } from "../../core/model/move";
import { msg } from "../../i18n/i18n";
import { useMyRatingStore } from "./myRatingStore";
import {
  DEFAULT_SETUP,
  MODE_LIMITS,
  type PlayRule,
  type RenjuOpening,
  type PlayMode,
  type PlayCategory,
  type PlaySetup,
  type PlayGame,
  BLIND_CHOICES,
  BOARD,
} from "./playTypes";
import { readJsonPref, writeJsonPref } from "../../data/prefs";

/**
 * «봇과 대국»을 이 브라우저에 남기고 다시 읽는다 — 고르기와 두던 판(`STORE_KEY`), 적응형 봇의 다음 시작 단계
 * (`ADAPT_KEY`). 옛 판본 · 손댄 저장소의 값은 걸러 읽는다.
 */

export const STORE_KEY = "zenyth.play.v1";
/** 적응형 봇마다 다음 판의 시작 단계(내 추정이 아직 없을 때 쓴다). */
const ADAPT_KEY = "zenyth.adaptive.v1";

function rememberedLevels(): Record<string, number> {
  try {
    return (readJsonPref(ADAPT_KEY) ?? {}) as Record<string, number>;
  } catch {
    return {};
  }
}

/**
 * 적응형 봇의 이번 판 시작 단계 — 내 추정이 확정이면 그 근처, 아니면 지난 판이 남긴 단계. «추정 중» 값은 판이 적어
 * 1900 사전값에 끌려 있어 시작 단계로 쓰지 않는다.
 */
export function adaptiveStart(id: string): number {
  const b = adaptiveBot(id) ?? ADAPTIVE[0]!;
  const est = useMyRatingStore.getState().estimate;
  const remembered = typeof localStorage === "undefined" ? undefined : rememberedLevels()[b.id];
  return startLevel(b, est?.confirmed ? est.rating : null, remembered ?? null);
}

/** 적응형 봇의 다음 판 시작 단계를 남긴다(첫 판의 결과로만). */
export function rememberAdaptiveLevel(id: string, level: number): void {
  writeJsonPref(ADAPT_KEY, { ...rememberedLevels(), [id]: level });
}

const oneOf = <T extends string>(v: unknown, xs: readonly T[], d: T): T =>
  xs.includes(v as T) ? (v as T) : d;
const isInt = (v: unknown, lo: number, hi: number): v is number =>
  Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

/** 고르는 화면의 값 — 모르는 값은 기본값으로(옛 판본 · 손댄 저장소). */
export function cleanSetup(x: Partial<PlaySetup> | undefined): PlaySetup {
  const s = x ?? {};
  return {
    // 기준 대국 고르기는 남기지 않는다(공개 레이팅을 넣고 다시 연다).
    category: oneOf(
      s.category,
      ["intro", "beginner", "intermediate", "style", "adaptive", "engine"] as const,
      "engine",
    ),
    botId: typeof s.botId === "string" ? s.botId : null,
    level: isInt(s.level, 1, ENGINE_LEVELS.length) ? s.level : DEFAULT_SETUP.level,
    rule: oneOf(s.rule, ["renju", "taraguchi10"] as const, "renju"),
    // RIF(뺐다) · 균형(기준 대국 전용)은 자유로.
    opening: oneOf(s.opening, ["none", "swapFirst"] as const, "none"),
    color: oneOf(s.color, ["black", "white", "random"] as const, DEFAULT_SETUP.color),
    first: oneOf(s.first, ["me", "bot", "random"] as const, DEFAULT_SETUP.first),
    mode: oneOf(s.mode, ["challenge", "friendly", "custom"] as const, "challenge"),
    blind: oneOf(s.blind, BLIND_CHOICES, "off"),
  };
}

const isMove = (m: unknown): m is Move =>
  !!m && isInt((m as Move).x, 0, BOARD - 1) && isInt((m as Move).y, 0, BOARD - 1);
const isMoves = (xs: unknown): xs is Move[] =>
  Array.isArray(xs) &&
  xs.every(isMove) &&
  new Set(xs.map((m) => moveKey(m, BOARD))).size === xs.length;

/**
 * 저장된 판을 다시 읽는다. 모양이 틀렸거나(옛 판본 · 손댄 저장소) 이어 둘 수 없는 판(뺀 RIF 개시 · 업데이트로 사라진
 * 봇)이면 걷고 그 까닭을 돌려준다 — 조용히 다른 봇으로 바뀌어 그 이름으로 기록되지 않게. 옛 판에 없던 칸은 채운다.
 */
export function restoreGame(raw: unknown): { game: PlayGame | null; note: string | null } {
  if (raw === null || raw === undefined) return { game: null, note: null };
  const BAD = { game: null, note: msg("저장된 판을 이어 둘 수 없어 걷었어요") };
  const g = raw as Partial<PlayGame> & { setup?: Partial<PlaySetup> };
  const s = g.setup;
  if (!s || typeof s !== "object") return BAD;
  if ((s.opening as string) === "rif")
    return { game: null, note: msg("RIF 개시를 뺀 판본이라 두던 RIF 판을 걷었어요") };
  const modes = Object.keys(MODE_LIMITS) as PlayMode[];
  const rules: PlayRule[] = ["renju", "taraguchi10"];
  const openings: RenjuOpening[] = ["none", "swapFirst", "balanced"];
  const cats: PlayCategory[] = [
    "intro",
    "beginner",
    "intermediate",
    "style",
    "adaptive",
    "engine",
    "reference",
  ];
  if (
    !modes.includes(s.mode as PlayMode) ||
    !rules.includes(s.rule as PlayRule) ||
    !openings.includes(s.opening as RenjuOpening) ||
    !cats.includes(s.category as PlayCategory) ||
    !isInt(s.level, 1, ENGINE_LEVELS.length) ||
    typeof g.botId !== "string" ||
    !isMoves(g.moves) ||
    typeof g.humanBlack !== "boolean" ||
    !Number.isFinite(g.seed) ||
    !isCount(g.hints) ||
    !isCount(g.undos)
  )
    return BAD;
  if (
    s.rule === "taraguchi10" &&
    (!g.t10 || !Array.isArray(g.t10.offers) || !isMoves(g.t10.offers))
  )
    return BAD;
  if (s.opening === "balanced" && !g.reference) return BAD;
  const adaptive = adaptiveBot(g.botId);
  const known = anyBot(g.botId) ?? adaptive;
  if (!known) return { game: null, note: msg("두던 판의 봇이 이 판본에 없어 판을 걷었어요") };
  if (adaptive && (!g.adaptive || !isInt(g.adaptive.level, 1, ENGINE_LEVELS.length))) return BAD;
  const result =
    g.result &&
    (g.result.winner === null || g.result.winner === "black" || g.result.winner === "white") &&
    typeof g.result.end === "string"
      ? g.result
      : null;
  const setup: PlaySetup = {
    ...DEFAULT_SETUP,
    ...s,
    color: oneOf(s.color, ["black", "white", "random"] as const, DEFAULT_SETUP.color),
    first: oneOf(s.first, ["me", "bot", "random"] as const, DEFAULT_SETUP.first),
    botId: typeof s.botId === "string" ? s.botId : null,
    blind: oneOf(s.blind, BLIND_CHOICES, "off"),
  } as PlaySetup;
  const startedAt = Number.isFinite(g.startedAt) ? g.startedAt! : Date.now();
  const game: PlayGame = {
    ...(g as PlayGame),
    setup,
    result,
    startedAt,
    gameId: typeof g.gameId === "string" ? g.gameId : `${startedAt}-${g.seed}`,
    swapFirstDone: g.swapFirstDone === true,
    swaps: Array.isArray(g.swaps) ? g.swaps.filter((n) => isCount(n)) : [],
    botState: g.botState && isCount(g.botState.lapsesUsed) ? g.botState : newBotGameState(),
    saved: g.saved === true,
    undoStack: Array.isArray(g.undoStack) ? g.undoStack : [],
  };
  if (!Number.isFinite(g.botVersion))
    game.botVersion = (adaptive ? adaptiveDefinition(adaptive, g.adaptive!.level) : known).version;
  return { game, note: null };
}

export function loadSaved(): { setup: PlaySetup; game: PlayGame | null; note: string | null } {
  try {
    const x = (readJsonPref(STORE_KEY) ?? null) as {
      setup?: Partial<PlaySetup>;
      game?: unknown;
    } | null;
    return { setup: cleanSetup(x?.setup), ...restoreGame(x?.game) };
  } catch {
    return { setup: DEFAULT_SETUP, game: null, note: null };
  }
}
