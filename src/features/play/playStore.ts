import { create } from "zustand";
import {
  ADAPTIVE,
  adaptStep,
  adaptiveBot,
  adaptiveDefinition,
  newAdaptState,
  nextRemembered,
  startLevel,
  type AdaptState,
} from "../../core/bots/adaptive";
import type { BotDefinition, LineEvent } from "../../core/bots/definition";
import {
  BOT_NODE_CAP,
  candidatesOf,
  placementsFor,
  type EnginePort,
} from "../../core/bots/engine-port";
import { BLACK, Grid, WHITE } from "../../core/bots/grid";
import { ENGINE_LEVELS, LEVELS_ENGINE_SHA, levelOf } from "../../core/bots/levels";
import { LINE_CHANCE, LINE_GAP, lineEvent, pickLine } from "../../core/bots/lines";
import { anyBot, botsIn } from "../../core/bots/roster";
import {
  botOffer,
  botOffersTen,
  botPick,
  botRifOpening,
  botWantsSwap,
  botZoneMove,
} from "../../core/bots/opening-bot";
import {
  NoMoveError,
  chooseMove,
  newBotGameState,
  type BotGameState,
} from "../../core/bots/policy";
import {
  REFERENCE_LEVELS,
  clampReferenceLevel,
  referenceRound,
  type ReferenceProfile,
} from "../../core/bots/reference";
import { seededRng, type Rng } from "../../core/bots/rng";
import { threatsAt } from "../../core/bots/shapes";
import {
  T10_DONE_PLY,
  T10_OFFER,
  inZone,
  newT10,
  offerAllowed,
  pendingStep,
  zoneRadius,
  type T10State,
  type T10Step,
} from "../../core/bots/taraguchi";
import { EV_SCALE, rawValue } from "../../core/bots/values";
import type { StoneColor } from "../../core/model/game";
import { center, label, moveKey, sameMove, type Move } from "../../core/model/move";
import { swapAfterFirstMove } from "../../core/model/referee";
import { db, type BotGameRow } from "../../data/db";
import { EngineUnavailableError, storeEnginePort } from "../../engine/bot-port";
import { useEngineStore, type EngineOwner } from "../../engine/engine-state";
import { getLang, t } from "../../i18n/i18n";
import { useClockStore } from "../board/clockStore";
import { useMyRatingStore } from "./myRatingStore";
import { IS_DESKTOP } from "../../app/desktop/platform";

/**
 * «봇과 대국»(docs/봇-대국-설계.md §7) — 사람 대 봇 한 판의 상태 기계. 판은 보드 화면의 판과 따로다(분석 판을
 * 건드리지 않는다). 봇의 수는 `core/bots` 의 정책(아레나와 같은 코드)이 엔진 스토어의 봇 질의로 고른다.
 *
 * **엔진 하나.** 봇 질의 · 힌트 · 평가 막대 · 금수 조회는 모두 한 줄(`serial`)로 선다. 대국 중 이 화면에 있는 동안은
 * 엔진 자물쇠 `"bot"` 을 쥐어 리뷰 · 증명 · 분석이 끼지 않게 하고, 화면을 떠나면 놓는다(판은 그대로 남아 돌아오면
 * 잇는다). 시작할 때 리뷰 · 증명이 엔진을 쥐고 있으면 멈출지 묻는다(`busy`).
 *
 * **판정.** 5 는 봇의 모양 판별(`threatsAt`, 렌주: 흑은 정확히 다섯 · 백은 장목도 5)로 본다 — 아레나의 고리
 * (`match.ts`)와 같다. 흑의 금수는 엔진이 알려 준다(사람이 흑이면 `botForbidden`, 봇이면 정책 안에서).
 */

export type PlayRule = "renju" | "taraguchi10";
/** `balanced` 는 기준 대국 전용(아레나의 균형 5수 개시, §4.6). 고르는 화면에는 없다. */
export type RenjuOpening = "none" | "rif" | "swapFirst" | "balanced";
export type ColorChoice = "black" | "white" | "random";
export type FirstChoice = "me" | "bot" | "random";
/** `reference` 는 기준 대국(§4.6) — 도움 없이, 규칙 · 개시 · 색이 정해져 있다. */
export type PlayMode = "challenge" | "friendly" | "custom" | "reference";
/** 고르는 화면의 분류(§6). 엔진 · 기준 대국은 슬라이더, 나머지는 목록이다. 기준 대국은 레이팅 카드에서 연다. */
export type PlayCategory = "intro" | "style" | "adaptive" | "engine" | "reference";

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

export interface PlayGame {
  setup: PlaySetup;
  /** 실제로 두는 봇(자유 렌주 색 보정으로 고른 단계와 다를 수 있다). */
  botId: string;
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
  /** 기록에 넣었는가(한 번만). */
  saved: boolean;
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

interface PlayState {
  setup: PlaySetup;
  game: PlayGame | null;
  /** 봇이 생각 중(수 · 협상 결정). */
  thinking: boolean;
  /** 힌트 · 평가를 읽는 중. */
  reading: boolean;
  ask: PlayAsk | null;
  /** 사람이 내는 타라구치 후보(아직 다 놓지 않은 것). */
  draftOffers: Move[];
  /** 사람이 흑일 때의 금수 자리. */
  forbidden: Move[];
  /** 금수 자리를 받아 온 국면(수 번호). 사람이 흑이고 금수가 있을 수 있는 국면에서는 이것이 맞아야 둘 수 있다. */
  forbiddenPly: number | null;
  /** 지금 국면의 힌트. */
  hint: { ply: number; move: Move } | null;
  /** 평가 막대(사용자 정의 모드) — 흑의 승률(0~1)과 그 국면. */
  evalBlack: { ply: number; p: number } | null;
  /** 봇의 말풍선. */
  bubble: string | null;
  /** 엔진을 다른 작업이 쥐고 있어 시작 · 이어 두기를 못 한다. */
  busy: Exclude<EngineOwner, "bot"> | null;
  /** 엔진이 답하지 않아 멈췄다(다시 시도). */
  stalled: boolean;
  /** 화면이 떠 있다(자물쇠 · 시계). */
  attached: boolean;

  setSetup: (patch: Partial<PlaySetup>) => void;
  start: () => void;
  /** 리뷰 · 증명을 멈추고 시작한다(`busy` 일 때). */
  stopOtherAndStart: () => void;
  tap: (m: Move) => string | null;
  answerSwap: (yes: boolean) => void;
  chooseT10: (c: "swap" | 1 | 2) => void;
  confirmOffers: () => void;
  undo: () => void;
  askHint: () => void;
  resign: () => void;
  /** 대국을 걷고 고르는 화면으로. */
  leave: () => void;
  rematch: () => void;
  nextBot: () => void;
  retry: () => void;
  attach: () => void;
  detach: () => void;
}

const STORE_KEY = "zenyth.play.v1";
/** 적응형 봇마다 다음 판의 시작 단계(내 추정이 아직 없을 때 쓴다). */
const ADAPT_KEY = "zenyth.adaptive.v1";
const BOARD = 15;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const colorOf = (n: number): StoneColor => (n % 2 === 0 ? "black" : "white");
const humanColor = (g: PlayGame): StoneColor => (g.humanBlack ? "black" : "white");
const humanToMove = (g: PlayGame): boolean => colorOf(g.moves.length) === humanColor(g);
export function botOf(g: PlayGame): BotDefinition {
  const a = g.adaptive && adaptiveBot(g.botId);
  if (a) return adaptiveDefinition(a, g.adaptive!.level);
  return anyBot(g.botId) ?? levelOf(g.setup.level).bot;
}

function rememberedLevels(): Record<string, number> {
  try {
    return (JSON.parse(localStorage.getItem(ADAPT_KEY) ?? "{}") as Record<string, number>) ?? {};
  } catch {
    return {};
  }
}

/** 적응형 봇의 이번 판 시작 단계 — 넣은 판이 셋 이상이면 내 추정 근처, 아니면 지난 판이 남긴 단계. */
export function adaptiveStart(id: string): number {
  const b = adaptiveBot(id) ?? ADAPTIVE[0]!;
  const est = useMyRatingStore.getState().estimate;
  const remembered = typeof localStorage === "undefined" ? undefined : rememberedLevels()[b.id];
  return startLevel(b, est && est.counted >= 3 ? est.rating : null, remembered ?? null);
}

/** 고르는 화면에서 고른 봇. 목록 분류인데 고른 봇이 없으면 그 분류의 첫 봇. */
export function chosenBot(s: PlaySetup): BotDefinition {
  if (s.category === "engine") return levelOf(s.level).bot;
  if (s.category === "reference") return levelOf(clampReferenceLevel(s.level)).bot;
  if (s.category === "adaptive") {
    const a = ADAPTIVE.find((b) => b.id === s.botId) ?? ADAPTIVE[0]!;
    return adaptiveDefinition(a, adaptiveStart(a.id));
  }
  const list = botsIn(s.category);
  return list.find((b) => b.id === s.botId) ?? list[0] ?? levelOf(s.level).bot;
}

/** 끝난 판 뒤 «다음 봇»: 같은 분류에서 레이팅이 바로 위인 봇. 없으면 null. */
export function nextSetup(s: PlaySetup): PlaySetup | null {
  if (s.category === "engine")
    return s.level < ENGINE_LEVELS.length ? { ...s, level: s.level + 1 } : null;
  if (s.category === "reference") {
    const lv = clampReferenceLevel(s.level);
    return lv < REFERENCE_LEVELS.at(-1)! ? { ...s, level: lv + 1 } : null;
  }
  if (s.category === "adaptive") {
    const i = ADAPTIVE.findIndex((b) => b.id === chosenBot(s).id);
    const next = ADAPTIVE[i + 1];
    return next ? { ...s, botId: next.id } : null;
  }
  const list = botsIn(s.category);
  const i = list.findIndex((b) => b.id === chosenBot(s).id);
  const next = list[i + 1];
  return next ? { ...s, botId: next.id } : null;
}

/** 봇의 말 한 줄 — 정의에 없으면 기본 문구. */
function lineOf(
  bot: BotDefinition,
  ev: LineEvent,
  rng: Rng,
  fallback: string | null,
): string | null {
  return pickLine(bot, ev, getLang() === "en" ? "en" : "ko", rng) ?? fallback;
}

/** 판 번호 · 수 번호 · 쓰임마다 다른 씨앗 — 새로고침 뒤 이어 두어도 같은 판이면 같은 수가 나온다. */
function rngFor(g: PlayGame, salt: number): Rng {
  const s =
    (g.seed ^ Math.imul(g.moves.length + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
  return seededRng(s);
}

/** 사람이 흑으로 둘 차례이고 금수가 생길 수 있는 국면인가(흑 돌이 셋 이상). */
export const needsForbidden = (g: PlayGame): boolean =>
  g.humanBlack && colorOf(g.moves.length) === "black" && g.moves.length >= 6;

/** 무르기 바닥 — 개시 협상까지는 무를 수 없다. */
export function undoFloor(g: PlayGame): number {
  if (g.setup.rule === "taraguchi10") return T10_DONE_PLY;
  if (g.setup.opening === "rif") return 3;
  if (g.setup.opening === "balanced") return g.reference ? 5 : 0;
  if (g.setup.opening === "swapFirst") return 1;
  return 0;
}

/** 이 국면에서 기다리는 결정과 그것을 할 쪽. */
function pending(g: PlayGame): { step: T10Step | { kind: "swapFirst" }; byHuman: boolean } | null {
  const n = g.moves.length;
  const toMoveIsHuman = humanToMove(g);
  if (g.setup.rule === "taraguchi10" && g.t10) {
    const step = pendingStep(n, g.t10);
    if (!step) return null;
    // 고르기만 백을 쥔 쪽(둘 차례의 반대)이다.
    return { step, byHuman: step.kind === "pick" ? !toMoveIsHuman : toMoveIsHuman };
  }
  if (g.setup.opening === "swapFirst" && n === 1 && !g.swapFirstDone)
    return { step: { kind: "swapFirst" }, byHuman: toMoveIsHuman };
  return null;
}

/** 다음 수를 누가 두는가 — RIF 의 첫 세 수는 흑을 쥔 쪽이 모두 놓는다. */
function moverIsHuman(g: PlayGame): boolean {
  if (g.setup.rule === "renju" && g.setup.opening === "rif" && g.moves.length < 3)
    return g.humanBlack;
  return humanToMove(g);
}

/** n 번째 수(1부터)의 영역 — 타라구치 1 ~ 5수, RIF 의 1 ~ 3수. */
export function zoneFor(g: PlayGame): number | null {
  const n = g.moves.length + 1;
  if (g.setup.rule === "taraguchi10") {
    if (g.t10?.option === 2 && n === 5) return null; // 후보 10개는 어디든
    return zoneRadius(n);
  }
  if (g.setup.opening === "rif" && n <= 3) return n - 1;
  return null;
}

function judge(moves: readonly Move[]): PlayResult | null {
  const last = moves.at(-1);
  if (!last) return null;
  const grid = Grid.fromMoves(moves, BOARD);
  if (threatsAt(grid, last).some((x) => x.kind === "five"))
    return { winner: colorOf(moves.length - 1), end: "five" };
  if (moves.length >= BOARD * BOARD) return { winner: null, end: "boardFull" };
  return null;
}

function loadSaved(): { setup: PlaySetup; game: PlayGame | null } {
  try {
    const x = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") as {
      setup?: Partial<PlaySetup>;
      game?: PlayGame | null;
    } | null;
    const setup = { ...DEFAULT_SETUP, ...(x?.setup ?? {}) };
    if (!["intro", "style", "adaptive", "engine", "reference"].includes(setup.category))
      setup.category = "engine";
    // 기준 대국 고르기는 남기지 않는다(공개 레이팅을 넣고 다시 연다).
    if (setup.category === "reference") setup.category = "engine";
    if (setup.opening === "balanced") setup.opening = "none";
    if (setup.mode === "reference") setup.mode = "challenge";
    const game = x?.game && Array.isArray(x.game.moves) ? x.game : null;
    return { setup, game };
  } catch {
    return { setup: DEFAULT_SETUP, game: null };
  }
}

const engine = () => useEngineStore.getState();
const clock = () => useClockStore.getState();
const timed = () => IS_DESKTOP && clock().settings.enabled;

/** 엔진 스토어 위의 봇 포트. 시험이 바꿔 끼운다. */
let portFactory = (): EnginePort => {
  const s = engine();
  return storeEnginePort({ botSearch: s.botSearch, botForbidden: s.botForbidden });
};
export function setPlayEnginePortForTest(f: () => EnginePort): void {
  portFactory = f;
}
/** 시험 전용 — 봇의 생각 시간을 건너뛴다. */
let thinkScale = 1;
export function setThinkScaleForTest(k: number): void {
  thinkScale = k;
}

export const usePlayStore = create<PlayState>((set, get) => {
  const saved =
    typeof localStorage === "undefined" ? { setup: DEFAULT_SETUP, game: null } : loadSaved();

  /** 판이 바뀔 때마다 오르는 번호 — 늦게 온 답이 옛 판에 떨어지지 않게. */
  let epoch = 0;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const p = chain.then(f, f);
    chain = p.catch(() => undefined);
    return p;
  };

  const patchGame = (patch: Partial<PlayGame>) => {
    const g = get().game;
    if (g) set({ game: { ...g, ...patch } });
  };

  const holdLock = (): boolean => {
    const why = engine().acquire("bot");
    const owner = engine().owner;
    if (why && owner !== "bot") {
      set({ busy: owner === "prove" ? "prove" : "review" });
      return false;
    }
    set({ busy: null });
    return true;
  };
  const dropLock = () => engine().release("bot");

  const finish = (result: PlayResult) => {
    const g = get().game;
    if (!g || g.result) return;
    epoch++;
    set({
      game: { ...g, result },
      thinking: false,
      ask: null,
      hint: null,
      forbidden: [],
      forbiddenPly: null,
    });
    clock().setActive(false);
    dropLock();
    const bot = botOf(g);
    const me = humanColor(g);
    const rng = rngFor(g, 41);
    set({
      bubble:
        result.winner === null
          ? lineOf(bot, "draw", rng, t("비겼어요. 좋은 판이었어요"))
          : result.winner === me
            ? lineOf(bot, "lose", rng, t("졌어요. 잘 두셨어요"))
            : lineOf(bot, "win", rng, t("이겼어요. 한 판 더 해요")),
    });
    void record({ ...g, result }, bot);
  };

  const record = async (g: PlayGame, bot: BotDefinition) => {
    if (!g.result || g.saved) return;
    patchGame({ saved: true });
    const me = humanColor(g);
    const row: BotGameRow = {
      date: Date.now(),
      botId: bot.id,
      botVersion: bot.version,
      chosenBotId: bot.id,
      engineSha: LEVELS_ENGINE_SHA,
      rule: g.setup.rule,
      opening: g.setup.rule === "renju" ? g.setup.opening : null,
      humanColor: me,
      score: g.result.winner === null ? 0.5 : g.result.winner === me ? 1 : 0,
      end: g.result.end,
      mode: g.setup.mode,
      hints: g.hints,
      undos: g.undos,
      swaps: g.swaps,
      moves: g.moves.map((m) => moveKey(m, BOARD)),
    };
    if (g.reference)
      row.reference = {
        rating: g.reference.profile.rating,
        uncertainty: g.reference.profile.uncertainty,
        lastOfficial: g.reference.profile.lastOfficial,
        opening: g.reference.opening,
      };
    if (g.adaptive) {
      row.adaptiveLevels = g.adaptive.path;
      const a = adaptiveBot(g.botId);
      if (a)
        try {
          localStorage.setItem(
            ADAPT_KEY,
            JSON.stringify({
              ...rememberedLevels(),
              [a.id]: nextRemembered(a, g.adaptive.level, row.score),
            }),
          );
        } catch {
          /* 저장이 안 돼도 대국은 그대로 */
        }
    }
    if (g.reference) useMyRatingStore.getState().nextRound();
    const d = db();
    if (!d) return;
    try {
      await d.botGames.add(row);
    } catch {
      /* 저장이 안 돼도 대국은 그대로 */
    }
    await useMyRatingStore.getState().refresh();
  };

  /** 돌 하나를 둔다(누가 두든). 승패를 보고, 다음 차례로 넘긴다. */
  const place = (m: Move, byHuman: boolean) => {
    const g = get().game;
    if (!g) return;
    const moves = [...g.moves, m];
    set({ game: { ...g, moves }, hint: null, forbidden: [], forbiddenPly: null });
    if (timed()) {
      clock().credit(byHuman ? "human" : "computer");
      clock().start(byHuman ? "computer" : "human");
    }
    const r = judge(moves);
    if (r) finish(r);
  };

  const applySwap = (after: number) => {
    const g = get().game;
    if (!g) return;
    set({ game: { ...g, humanBlack: !g.humanBlack, swaps: [...g.swaps, after] } });
  };

  /** 엔진 질의 하나 — 엔진이 없으면 멈춤 표시. 판이 바뀌었으면 `null`. */
  const ask = async <T>(e: number, f: (port: EnginePort) => Promise<T>): Promise<T | null> => {
    try {
      const v = await serial(() => (e === epoch ? f(portFactory()) : Promise.resolve(null)));
      return e === epoch ? v : null;
    } catch (err) {
      if (e !== epoch) return null;
      if (err instanceof EngineUnavailableError) {
        set({ thinking: false, reading: false, stalled: true });
        return null;
      }
      throw err;
    }
  };

  /** 봇의 «생각 시간» 중 엔진이 쓰고 남은 만큼 기다린다. */
  const waitThink = async (e: number, t0: number, ms: number): Promise<boolean> => {
    const left = ms * thinkScale - (performance.now() - t0);
    if (left > 0) await sleep(left);
    return e === epoch;
  };

  /** 봇 차례의 결정 하나(수 · 교환 · 협상). */
  const botAct = async () => {
    const g0 = get().game;
    if (!g0 || g0.result || !get().attached) return;
    const e = epoch;
    set({ thinking: true, stalled: false });
    if (timed()) clock().start("computer");
    const t0 = performance.now();
    const bot = botOf(g0);
    const p = pending(g0);
    try {
      if (p) {
        const step = p.step;
        if (step.kind === "swapFirst") {
          // 데스크톱의 정해진 판단(`swapAfterFirstMove`)과 같다 — 동전도 판의 씨앗에서.
          const yes = swapAfterFirstMove(g0.moves[0]!, BOARD, rngFor(g0, 7).next() < 0.5);
          if (!(await waitThink(e, t0, 700))) return;
          if (yes) applySwap(1);
          patchGame({ swapFirstDone: true });
          set({ bubble: yes ? t("색을 바꿀게요. 이제 제가 흑이에요") : t("그대로 둘게요") });
        } else if (step.kind === "swap") {
          const yes = await ask(e, (port) =>
            botWantsSwap({ bot, engine: port, moves: g0.moves, rng: rngFor(g0, 11) }),
          );
          if (yes === null || !(await waitThink(e, t0, 900))) return;
          if (yes) applySwap(step.after);
          patchGame({ t10: { ...get().game!.t10!, decided: step.after } });
          set({
            bubble: yes ? t("색을 바꿀게요") : t("그대로 둘게요"),
          });
        } else if (step.kind === "choice") {
          const yes = await ask(e, (port) =>
            botWantsSwap({ bot, engine: port, moves: g0.moves, rng: rngFor(g0, 13) }),
          );
          if (yes === null || !(await waitThink(e, t0, 900))) return;
          if (yes) {
            applySwap(4);
            patchGame({ t10: { ...get().game!.t10!, decided: 4, option: 1 } });
            set({ bubble: t("색을 바꿀게요. 5수는 그쪽 차례예요") });
          } else {
            const ten = botOffersTen(bot, rngFor(g0, 17));
            patchGame({ t10: { ...get().game!.t10!, decided: 4, option: ten ? 2 : 1 } });
            set({
              bubble: ten ? t("5수 후보 열 개를 낼게요") : t("5수를 9×9 안에 둘게요"),
            });
          }
        } else if (step.kind === "offer") {
          const offers = await ask(e, (port) =>
            botOffer({ bot, engine: port, four: g0.moves, rng: rngFor(g0, 19) }),
          );
          if (offers === null || !(await waitThink(e, t0, 1200))) return;
          patchGame({ t10: { ...get().game!.t10!, offers } });
          set({ bubble: t("후보 열 개예요. 하나를 골라 남기세요") });
        } else if (step.kind === "pick") {
          const t10 = g0.t10!;
          const m = await ask(e, (port) =>
            botPick({ bot, engine: port, four: g0.moves, offers: t10.offers, rng: rngFor(g0, 23) }),
          );
          if (m === null || !(await waitThink(e, t0, 1200))) return;
          set({ bubble: t("{cell} 자리를 남길게요", { cell: label(m, BOARD) }) });
          place(m, false);
        }
        set({ thinking: false });
        advance();
        return;
      }

      // 수 두기.
      const n = g0.moves.length;
      let moveTo: Move | null = null;
      let think = 0;
      let nextState: BotGameState | null = null;
      let said: string | null = null;
      let nextAdapt: AdaptState | null = null;
      let talk = g0.talk ?? { lastPly: -LINE_GAP, prevValue: null };
      if (g0.setup.rule === "renju" && g0.setup.opening === "rif" && n === 0) {
        // RIF: 흑을 쥔 봇이 첫 세 수를 한꺼번에.
        const three = botRifOpening(bot, rngFor(g0, 29));
        if (!(await waitThink(e, t0, 1200))) return;
        for (const m of three) {
          place(m, false);
          if (get().game?.result) return;
        }
        set({ thinking: false });
        advance();
        return;
      }
      if (n === 0) {
        // 빈 판의 첫 수는 묻지 않는다 — 첫 수 이후 교환은 데스크톱의 정해진 개시(가장자리 한 수), 그 밖은 천원.
        moveTo =
          g0.setup.opening === "swapFirst" && g0.setup.rule === "renju"
            ? { x: 7, y: 1 }
            : center(BOARD);
        think = 600;
      } else if (zoneFor(g0) !== null) {
        const m = await ask(e, (port) =>
          botZoneMove({ bot, engine: port, moves: g0.moves, rng: rngFor(g0, 31) }),
        );
        if (m === null) return;
        moveTo = m;
        think = 900;
      } else {
        const d = await ask(e, (port) =>
          chooseMove({
            moves: g0.moves,
            bot,
            rng: rngFor(g0, 37),
            engine: port,
            state: g0.botState,
          }),
        );
        if (d === null) return;
        moveTo = d.move;
        think = d.thinkMs;
        nextState = d.state;
        // 말풍선: 봇이 가진 판단(고른 수의 값 · 모양)만으로.
        const grid = Grid.fromMoves(g0.moves, BOARD);
        const last = g0.moves.at(-1);
        const humanThreats = last ? threatsAt(grid, last) : [];
        grid.set(d.move.x, d.move.y, g0.moves.length % 2 === 0 ? BLACK : WHITE);
        const ev = lineEvent({
          bot,
          reason: d.reason,
          value: d.value,
          prevValue: talk.prevValue,
          humanThreats,
          botThreats: threatsAt(grid, d.move),
        });
        const rng = rngFor(g0, 43);
        if (ev && n - talk.lastPly >= LINE_GAP && rng.next() < LINE_CHANCE) {
          said = lineOf(bot, ev, rng, null);
          if (said) talk = { ...talk, lastPly: n };
        }
        talk = { ...talk, prevValue: d.value };
        const ab = g0.adaptive && adaptiveBot(g0.botId);
        if (ab)
          nextAdapt = adaptStep(ab, g0.adaptive!, {
            ply: n,
            value: d.value,
            humanThreats,
            botThreats: threatsAt(grid, d.move),
          });
      }
      if (!(await waitThink(e, t0, think))) return;
      if (nextState) patchGame({ botState: nextState, talk });
      if (nextAdapt) patchGame({ adaptive: nextAdapt });
      // 말이 없으면 지난 말풍선을 걷는다(인사 · 지난 말이 판 내내 남지 않게).
      if (nextState) set({ bubble: said });
      set({ thinking: false });
      place(moveTo, false);
      advance();
    } catch (err) {
      if (e !== epoch) return;
      set({ thinking: false });
      if (err instanceof NoMoveError) {
        finish({ winner: null, end: "noMove" });
        return;
      }
      set({ stalled: true });
    }
  };

  /** 사람 차례의 곁일 — 금수 · 평가 막대. */
  const humanTurn = async () => {
    const g = get().game;
    if (!g) return;
    const e = epoch;
    const ply = g.moves.length;
    if (needsForbidden(g)) {
      const ban = await ask(e, (port) => port.forbidden(g.moves));
      if (ban && get().game?.moves.length === ply) set({ forbidden: ban, forbiddenPly: ply });
    }
    if (g.setup.mode === "custom" && ply > 0) {
      set({ reading: true });
      const v = await ask(e, async (port) => {
        const r = await port.search(placementsFor(g.moves), { nodes: BOT_NODE_CAP, nbest: 1 });
        const c = candidatesOf(r)[0];
        return c ? rawValue(c) : 0;
      });
      set({ reading: false });
      if (v !== null && get().game?.moves.length === ply) {
        const pToMove = 1 / (1 + Math.exp(-v / EV_SCALE));
        set({ evalBlack: { ply, p: colorOf(ply) === "black" ? pToMove : 1 - pToMove } });
      }
    }
  };

  /** 지금 판에서 할 일을 정한다 — 봇의 결정, 사람에게 물음, 아니면 사람 차례. */
  function advance() {
    const g = get().game;
    if (!g || g.result || !get().attached || get().thinking) return;
    const p = pending(g);
    if (p) {
      if (!p.byHuman) {
        set({ ask: null });
        void botAct();
        return;
      }
      const step = p.step;
      set({
        ask:
          step.kind === "swapFirst"
            ? { kind: "swap", after: 1 }
            : step.kind === "swap"
              ? { kind: "swap", after: step.after }
              : step.kind === "choice"
                ? { kind: "t10choice" }
                : step.kind === "offer"
                  ? { kind: "t10offer" }
                  : { kind: "t10pick" },
      });
      return;
    }
    set({ ask: null });
    if (!moverIsHuman(g)) {
      void botAct();
      return;
    }
    if (timed()) clock().start("human");
    void humanTurn();
  }

  const newGame = (chosen: PlaySetup): PlayGame => {
    const profile = useMyRatingStore.getState().profile;
    // 기준 대국: 균형 개시 · 흑백 번갈아 · 도움 없음(§4.6). 공개 레이팅이 없으면 열지 않는다.
    const reference = chosen.category === "reference" && profile;
    const setup: PlaySetup = reference
      ? {
          ...chosen,
          level: clampReferenceLevel(chosen.level),
          rule: "renju",
          opening: "balanced",
          mode: "reference",
        }
      : chosen.category === "reference"
        ? { ...chosen, category: "engine" }
        : chosen;
    // 자유 렌주에서도 고른 봇 그대로 둔다 — 색마다 단계를 바꾸지 않는다(§4.5).
    const bot = chosenBot(setup);
    const rnd = Math.random() < 0.5;
    const round = reference ? referenceRound(useMyRatingStore.getState().round) : null;
    const humanBlack = round
      ? round.humanBlack
      : setup.rule === "taraguchi10"
        ? setup.first === "me" || (setup.first === "random" && rnd)
        : setup.color === "black" || (setup.color === "random" && rnd);
    const adaptive =
      setup.category === "adaptive" ? newAdaptState(adaptiveStart(bot.id)) : undefined;
    return {
      setup,
      botId: bot.id,
      seed: (Math.random() * 2 ** 32) >>> 0,
      moves: round ? [...round.opening.moves] : [],
      humanBlack,
      ...(adaptive ? { adaptive } : {}),
      ...(round && profile ? { reference: { profile, opening: round.opening.name } } : {}),
      t10: setup.rule === "taraguchi10" ? newT10() : null,
      swapFirstDone: false,
      swaps: [],
      botState: newBotGameState(),
      hints: 0,
      undos: 0,
      result: null,
      startedAt: Date.now(),
      saved: false,
      talk: { lastPly: -LINE_GAP, prevValue: null },
    };
  };

  const begin = (setup: PlaySetup) => {
    epoch++;
    const g = newGame(setup);
    set({
      game: g,
      thinking: false,
      reading: false,
      ask: null,
      draftOffers: [],
      forbidden: [],
      forbiddenPly: null,
      hint: null,
      evalBlack: null,
      stalled: false,
      bubble: lineOf(botOf(g), "greet", rngFor(g, 47), t("잘 부탁해요")),
    });
    clock().reset();
    clock().setActive(timed() && get().attached);
    advance();
  };

  return {
    setup: saved.setup,
    game: saved.game,
    thinking: false,
    reading: false,
    ask: null,
    draftOffers: [],
    forbidden: [],
    forbiddenPly: null,
    hint: null,
    evalBlack: null,
    bubble: null,
    busy: null,
    stalled: false,
    attached: false,

    setSetup: (patch) => {
      const setup = { ...get().setup, ...patch };
      setup.level = Math.max(1, Math.min(ENGINE_LEVELS.length, Math.round(setup.level)));
      if (setup.category === "reference") setup.level = clampReferenceLevel(setup.level);
      if (setup.category === "adaptive") {
        if (!ADAPTIVE.some((b) => b.id === setup.botId)) setup.botId = ADAPTIVE[0]!.id;
      } else if (
        setup.category !== "engine" &&
        setup.category !== "reference" &&
        !botsIn(setup.category).some((b) => b.id === setup.botId)
      )
        setup.botId = botsIn(setup.category)[0]?.id ?? null;
      set({ setup });
    },

    start: () => {
      if (!holdLock()) return;
      begin(get().setup);
    },

    stopOtherAndStart: () => {
      const owner = engine().owner;
      if (!owner || owner === "bot") return get().start();
      void (async () => {
        if (owner === "review")
          (await import("../research/review/reviewStore")).useReviewStore.getState().cancel();
        else (await import("../research/prove/proveStore")).useProveStore.getState().cancel();
        // 리뷰 · 증명은 지금 탐색이 끝나야 자물쇠를 놓는다.
        for (let i = 0; i < 100 && engine().owner && engine().owner !== "bot"; i++)
          await sleep(100);
        if (get().game && !get().game!.result) {
          if (holdLock()) advance();
        } else get().start();
      })();
    },

    tap: (m) => {
      const s = get();
      const g = s.game;
      if (!g || g.result) return null;
      if (s.thinking) return t("봇이 생각 중이에요");
      if (s.ask?.kind === "t10offer") {
        const has = s.draftOffers.some((o) => sameMove(o, m));
        if (has) {
          set({ draftOffers: s.draftOffers.filter((o) => !sameMove(o, m)) });
          return null;
        }
        if (s.draftOffers.length >= T10_OFFER)
          return t("후보는 열 개예요. 하나를 빼고 다시 놓으세요");
        if (!offerAllowed(g.moves, s.draftOffers, m, BOARD))
          return g.moves.some((p) => sameMove(p, m)) ? null : t("이미 낸 후보와 대칭인 자리예요");
        set({ draftOffers: [...s.draftOffers, m] });
        return null;
      }
      if (s.ask?.kind === "t10pick") {
        if (!g.t10!.offers.some((o) => sameMove(o, m))) return t("봇이 낸 후보 중에서 골라 주세요");
        set({ ask: null });
        place(m, true);
        advance();
        return null;
      }
      if (s.ask) return t("먼저 위 물음에 답해 주세요");
      if (!moverIsHuman(g)) return t("봇의 차례예요");
      if (g.moves.some((p) => sameMove(p, m))) return null;
      const zone = zoneFor(g);
      if (zone !== null && !inZone(m, g.moves.length + 1, BOARD)) {
        return zone === 0
          ? t("첫 수는 천원에 둬요")
          : t("이 수는 가운데 {n}×{n} 안에 둬요", { n: zone * 2 + 1 });
      }
      if (needsForbidden(g) && s.forbiddenPly !== g.moves.length)
        return t("금수 자리를 확인하는 중이에요");
      if (needsForbidden(g) && s.forbidden.some((f) => sameMove(f, m)))
        return t("금수예요 ({cell})", { cell: label(m, BOARD) });
      place(m, true);
      advance();
      return null;
    },

    answerSwap: (yes) => {
      const g = get().game;
      const a = get().ask;
      if (!g || a?.kind !== "swap") return;
      set({ ask: null });
      if (yes) applySwap(a.after);
      if (g.setup.rule === "taraguchi10")
        patchGame({ t10: { ...get().game!.t10!, decided: a.after } });
      else patchGame({ swapFirstDone: true });
      advance();
    },

    chooseT10: (c) => {
      const g = get().game;
      if (!g || get().ask?.kind !== "t10choice") return;
      set({ ask: null, draftOffers: [] });
      if (c === "swap") {
        applySwap(4);
        patchGame({ t10: { ...get().game!.t10!, decided: 4, option: 1 } });
      } else patchGame({ t10: { ...get().game!.t10!, decided: 4, option: c } });
      advance();
    },

    confirmOffers: () => {
      const s = get();
      if (!s.game || s.ask?.kind !== "t10offer" || s.draftOffers.length !== T10_OFFER) return;
      patchGame({ t10: { ...s.game.t10!, offers: s.draftOffers } });
      set({ ask: null, draftOffers: [] });
      advance();
    },

    undo: () => {
      const s = get();
      const g = s.game;
      if (!g || s.ask) return;
      const limit = MODE_LIMITS[g.setup.mode].undos;
      if (g.undos >= limit) return;
      const floor = undoFloor(g);
      const moves = [...g.moves];
      const isHumanMove = (i: number) => colorOf(i) === humanColor(g);
      // 봇의 수를 걷고 내 마지막 수까지 걷는다 — 다시 내 차례가 되게.
      if (moves.length > floor && !isHumanMove(moves.length - 1)) moves.pop();
      if (moves.length > floor && isHumanMove(moves.length - 1)) moves.pop();
      if (moves.length === g.moves.length) return;
      epoch++;
      set({
        game: { ...g, moves, result: null, undos: g.undos + 1, saved: false },
        thinking: false,
        hint: null,
        forbidden: [],
        forbiddenPly: null,
        evalBlack: null,
        bubble: null,
      });
      if (g.result) {
        if (!holdLock()) return;
        clock().setActive(timed());
      }
      advance();
    },

    askHint: () => {
      const s = get();
      const g = s.game;
      if (!g || g.result || s.thinking || s.ask || !moverIsHuman(g) || zoneFor(g) !== null) return;
      if (g.hints >= MODE_LIMITS[g.setup.mode].hints) return;
      const ply = g.moves.length;
      if (s.hint?.ply === ply) return;
      const e = epoch;
      set({ reading: true });
      void (async () => {
        const move = await ask(e, async (port) => {
          const r = await port.search(placementsFor(g.moves), { nodes: BOT_NODE_CAP, nbest: 1 });
          return candidatesOf(r)[0]?.move ?? r.best;
        });
        set({ reading: false });
        const now = get().game;
        if (!move || !now || now.moves.length !== ply) return;
        set({ hint: { ply, move }, game: { ...now, hints: now.hints + 1 } });
      })();
    },

    resign: () => {
      const g = get().game;
      if (!g || g.result) return;
      finish({ winner: g.humanBlack ? "white" : "black", end: "resigned" });
    },

    leave: () => {
      // 끝내지 않고 나간 판은 기록하지 않는다(§7.2 «빼요»).
      epoch++;
      dropLock();
      clock().setActive(false);
      set({
        game: null,
        thinking: false,
        ask: null,
        hint: null,
        forbidden: [],
        forbiddenPly: null,
        bubble: null,
        stalled: false,
      });
    },

    rematch: () => {
      if (!holdLock()) return;
      begin(get().game?.setup ?? get().setup);
    },

    nextBot: () => {
      const setup = nextSetup(get().game?.setup ?? get().setup);
      if (!setup) return;
      set({ setup });
      if (!holdLock()) return;
      begin(setup);
    },

    retry: () => {
      set({ stalled: false });
      if (holdLock()) advance();
    },

    attach: () => {
      set({ attached: true });
      const g = get().game;
      if (g && !g.result) {
        if (!holdLock()) return;
        clock().setActive(timed());
        advance();
      }
    },

    detach: () => {
      epoch++;
      set({ attached: false, thinking: false, reading: false });
      clock().setActive(false);
      dropLock();
    },
  };
});

export const botName = (b: BotDefinition): string => (getLang() === "en" ? b.name.en : b.name.ko);

/** 이번 판에서 쓸 수 있는 힌트 · 무르기 남은 수(무한이면 Infinity). */
export function remaining(g: PlayGame): { hints: number; undos: number } {
  const l = MODE_LIMITS[g.setup.mode];
  return { hints: l.hints - g.hints, undos: l.undos - g.undos };
}

/** 사람에게 보이는 봇의 위협(사용자 정의 모드) — 봇의 마지막 돌이 만든 4 · 3 의 자리. */
export function threatCells(g: PlayGame): Move[] {
  const last = g.moves.at(-1);
  if (!last || colorOf(g.moves.length - 1) === humanColor(g)) return [];
  const grid = Grid.fromMoves(g.moves, BOARD);
  return threatsAt(grid, last).flatMap((x) =>
    x.kind === "three" || x.kind === "four" || x.kind === "openFour" ? x.points : [],
  );
}

// 대국과 고르기는 이 브라우저에 남긴다 — 새로고침해도 판이 이어진다.
if (typeof localStorage !== "undefined") {
  usePlayStore.subscribe((s, prev) => {
    if (s.game === prev.game && s.setup === prev.setup) return;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ setup: s.setup, game: s.game }));
    } catch {
      /* 저장이 안 돼도 이번 세션은 돈다 */
    }
  });
}
