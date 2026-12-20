import { create } from "zustand";
import {
  ADAPTIVE,
  adaptStep,
  adaptiveValue,
  adaptiveBot,
  newAdaptState,
  nextRemembered,
  type AdaptState,
} from "../../core/bots/adaptive";
import type { BotDefinition } from "../../core/bots/definition";
import {
  BOT_NODE_CAP,
  candidatesOf,
  placementsFor,
  type EnginePort,
} from "../../core/bots/engine-port";
import { BLACK, Grid, WHITE } from "../../core/bots/grid";
import { ENGINE_LEVELS, LEVELS_ENGINE_SHA } from "../../core/bots/levels";
import { LINE_CHANCE, LINE_GAP, lineEvent } from "../../core/bots/lines";
import { botsIn } from "../../core/bots/roster";
import {
  botOffer,
  botOffersTen,
  botPick,
  botWantsSwap,
  botZoneMove,
} from "../../core/bots/opening-bot";
import {
  NoMoveError,
  chooseMove,
  newBotGameState,
  withoutVision,
  type BotGameState,
} from "../../core/bots/policy";
import { clampReferenceLevel, referenceRound } from "../../core/bots/reference";
import { threatsAt } from "../../core/bots/shapes";
import { T10_OFFER, inZone, newT10, offerAllowed } from "../../core/bots/taraguchi";
import { EV_SCALE, rawValue } from "../../core/bots/values";
import { center, label, moveKey, sameMove, type Move } from "../../core/model/move";
import { swapAfterFirstMove } from "../../core/model/referee";
import { db, type BotGameRow } from "../../data/db";
import { EngineUnavailableError, storeEnginePort } from "../../engine/bot-port";
import { appBotMemo } from "../../engine/bot-memo";
import { useEngineStore, type EngineOwner } from "../../engine/engine-state";
import { t } from "../../i18n/i18n";
import { useClockStore } from "./clockStore";
import { useMyRatingStore } from "./myRatingStore";
import { IS_DESKTOP } from "../../app/desktop/platform";
import { writeJsonPref } from "../../data/prefs";
import {
  DEFAULT_SETUP,
  MODE_LIMITS,
  type PlaySetup,
  type PlayResult,
  type BotSnapshot,
  type PlayGame,
  type PlayAsk,
  BOARD,
  blindShown,
} from "./playTypes";
import {
  colorOf,
  humanColor,
  botOf,
  chosenBot,
  nextSetup,
  lineOf,
  rngFor,
  needsForbidden,
  undoTarget,
  canUndo,
  forfeitOnQuit,
  pending,
  moverIsHuman,
  zoneFor,
  judge,
} from "./playRules";
import {
  STORE_KEY,
  adaptiveStart,
  rememberAdaptiveLevel,
  cleanSetup,
  restoreGame,
  loadSaved,
} from "./playSaved";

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
  /** 저장된 판을 잇지 못해 걷었을 때의 알림(`msg` 열쇠, 화면이 번역한다). */
  restoreNote: string | null;
  /** 끝난 판을 기록(IndexedDB)에 남기지 못했다 — 결과 칸이 알린다(조용히 사라지면 추정에서 빠진 까닭을 모른다). */
  recordFailed: boolean;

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
  /**
   * 대국을 걷고 고르는 화면으로. 도전 · 기준 대국에서 협상 뒤 내 수를 두 수 이상 둔 판이면 기권으로 기록한다
   * (`forfeitOnQuit`). 화면을 떠나는 것(`detach`)은 걷는 것이 아니다 — 돌아오면 잇는다.
   */
  leave: () => void;
  rematch: () => void;
  nextBot: () => void;
  retry: () => void;
  attach: () => void;
  detach: () => void;
  /**
   * 다른 탭이 판을 바꿨다(`storage` 사건) — 이 탭도 그 판으로 바꾼다. 안 그러면 두 탭이 서로의 판을 덮고(마지막에
   * 쓴 탭이 이긴다) 같은 판을 두 번 기록한다.
   */
  adoptSaved: (text: string | null) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const engine = () => useEngineStore.getState();
const clock = () => useClockStore.getState();
const timed = () => IS_DESKTOP && clock().settings.enabled;

/** 엔진 스토어 위의 봇 포트. 시험이 바꿔 끼운다. */
let portFactory = (): EnginePort => {
  const s = engine();
  // 봇 대국만 질의 메모를 쓴다(측정 도구 `/dev/node-cap` · `/dev/bot-check` 는 메모 없이 엔진이 읽는다).
  return storeEnginePort(
    { botSearch: s.botSearch, botForbidden: s.botForbidden },
    { memo: appBotMemo(), scope: () => engine().botMemoScope() },
  );
};
export function setPlayEnginePortForTest(f: () => EnginePort): void {
  portFactory = f;
}
/** 시험 전용 — 봇의 생각 시간을 건너뛴다. */
let thinkScale = 1;
export function setThinkScaleForTest(k: number): void {
  thinkScale = k;
}
/**
 * 엔진 질의 하나(봇의 수 하나 · 협상 결정 · 힌트 · 금수)의 한도. 봇 탐색은 노드 상한(5만)이라 느린 기기에서도 몇 초인데,
 * 엔진이 멈추면 답이 영영 오지 않아 판의 엔진 줄이 막힌다. 넘으면 그 엔진을 내리고 «다시 시도»를 보인다.
 */
let askTimeoutMs = 90_000;
export function setAskTimeoutForTest(ms: number): void {
  askTimeoutMs = ms;
}
const TIMED_OUT = Symbol("timeout");

export const usePlayStore = create<PlayState>((set, get) => {
  const saved =
    typeof localStorage === "undefined"
      ? { setup: DEFAULT_SETUP, game: null, note: null }
      : loadSaved();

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
    // 봇 엔진 설정을 미리(첫 봇 수가 스레드 풀을 다시 세우지 않게). 이미 맞으면 아무것도 나가지 않는다.
    engine().botPrepare();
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

  /**
   * 끝난 판 하나를 기록한다. 끝난 뒤 무르고 다시 끝난 판은 첫 기록을 그대로 두고 «이어진 끝»(`continued`)으로 한 줄
   * 더한다 — 첫 끝을 바꾸면 추정에 든 패를 무르기로 지울 수 있다. 적응형 봇의 다음 단계 · 기준 대국 차례는 첫 끝에서만
   * 옮긴다. 다른 탭이 같은 판의 같은 끝을 이미 넣었으면 넣지 않는다.
   */
  const record = async (g: PlayGame, bot: BotDefinition) => {
    if (!g.result || g.saved) return;
    if (get().game?.gameId === g.gameId) patchGame({ saved: true, endedOnce: true });
    const me = humanColor(g);
    const continued = g.endedOnce === true;
    const row: BotGameRow = {
      date: Date.now(),
      gameId: g.gameId,
      botId: bot.id,
      botVersion: g.botVersion,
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
    if (continued) row.continued = true;
    const shown = blindShown(g.setup.blind);
    if (shown !== null) row.blind = shown;
    if (g.reference)
      row.reference = {
        rating: g.reference.profile.rating,
        uncertainty: g.reference.profile.uncertainty,
        lastOfficial: g.reference.profile.lastOfficial,
        opening: g.reference.opening,
      };
    const d = db();
    let before: BotGameRow[] = [];
    if (d)
      try {
        before = await d.botGames
          .where("date")
          .aboveOrEqual(g.startedAt)
          .filter((r) => r.gameId === g.gameId)
          .toArray();
      } catch {
        /* 못 읽으면 그대로 넣는다 */
      }
    // 다른 탭이 같은 끝을 이미 넣었다(같은 수순 · 끝 · 무르기 수).
    const sameEnd = before.some(
      (r) =>
        r.end === row.end &&
        r.undos === row.undos &&
        r.moves.length === row.moves.length &&
        r.moves.every((m, i) => m === row.moves[i]),
    );
    if (sameEnd) return;
    const first = !continued && before.length === 0;
    if (before.length > 0) row.continued = true;
    if (g.adaptive) {
      row.adaptiveLevels = g.adaptive.path;
      const a = adaptiveBot(g.botId);
      if (a && first) rememberAdaptiveLevel(a.id, nextRemembered(a, g.adaptive.level, row.score));
    }
    if (g.reference && first) useMyRatingStore.getState().nextRound();
    const failed = () => {
      // 대국은 그대로 잇되, 이 판이 기록 · 추정에 들지 않았음을 알린다.
      if (get().game?.gameId === g.gameId) set({ recordFailed: true });
    };
    if (!d) return failed();
    try {
      await d.botGames.add(row);
    } catch {
      return failed();
    }
    await useMyRatingStore.getState().refresh();
  };

  /** 걷는 판을 기권으로 남긴다(`forfeitOnQuit`). 판을 걷기 전에 부른다. */
  const forfeit = () => {
    const g = get().game;
    if (!g || !forfeitOnQuit(g)) return;
    const result: PlayResult = { winner: g.humanBlack ? "white" : "black", end: "abandoned" };
    void record({ ...g, result }, botOf(g));
  };

  /** 돌 하나를 둔다(누가 두든). 승패를 보고, 다음 차례로 넘긴다. */
  const place = (m: Move, byHuman: boolean) => {
    const g = get().game;
    if (!g) return;
    // 사용자 정의 모드의 평가 읽기(`humanTurn`)가 아직 돌면 끊는다. 그 값은 이제 지난 국면이라 버려지고, 봇의 수가
    // 그 뒤에 서서 기다리지 않는다. 봇 읽기는 이 정지보다 뒤에 나가므로 닿지 않는다. 단일 변형은 탐색 중에 멈출 수
    // 없어 보내지 않는다.
    if (byHuman && get().reading && engine().owner === "bot" && engine().engine.threaded)
      engine().stop();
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

  /**
   * 엔진 질의 하나 — 엔진이 없거나 답하지 않으면(`askTimeoutMs`) 멈춤 표시. 판이 바뀌었으면 `null`. 시간을 넘기면 엔진
   * 줄을 새로 열고(막힌 질의 뒤에 서지 않게) 우리가 쥔 엔진을 내린다 — «다시 시도»가 새 엔진을 띄운다.
   */
  const ask = async <T>(e: number, f: (port: EnginePort) => Promise<T>): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((r) => {
      timer = setTimeout(() => r(TIMED_OUT), askTimeoutMs);
    });
    try {
      const v = await Promise.race([
        serial(() => (e === epoch ? f(portFactory()) : Promise.resolve(null))),
        timeout,
      ]);
      if (v === TIMED_OUT) {
        chain = Promise.resolve();
        if (engine().owner === "bot") engine().terminate();
        if (e === epoch) set({ thinking: false, reading: false, stalled: true });
        return null;
      }
      return e === epoch ? v : null;
    } catch (err) {
      if (e !== epoch) return null;
      if (err instanceof EngineUnavailableError) {
        set({ thinking: false, reading: false, stalled: true });
        return null;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * 봇이 고른 수 뒤 사람 차례의 금수를, 봇이 «생각 시간»을 기다리는 동안 미리 묻는다(엔진이 노는 때다). 사람 차례
   * (`humanTurn`)가 같은 판 · 같은 수순이면 이 답을 쓴다. 답은 같은 질의의 답이라 그대로다.
   */
  let forbidAhead: { e: number; key: string; ban: Promise<Move[] | null> } | null = null;
  const movesKey = (moves: readonly Move[]) => moves.map((m) => `${m.x},${m.y}`).join(";");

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
      const talk0 = g0.talk ?? { lastPly: -LINE_GAP, prevValue: null };
      let talk = talk0;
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
        if (ab) {
          const after = [...g0.moves, d.move];
          const value = await ask(e, (port) => adaptiveValue(g0.adaptive!.level, d, after, port));
          nextAdapt = adaptStep(ab, g0.adaptive!, { ply: n, value });
          // 단계가 바뀌면 시야는 새 단계의 값으로 다시 뽑는다(예전에는 첫 단계의 시야를 판 내내 썼다).
          if (nextAdapt.level !== g0.adaptive!.level) nextState = withoutVision(nextState);
        }
      }
      const after = { ...g0, moves: [...g0.moves, moveTo] };
      if (needsForbidden(after)) {
        const next = after.moves;
        forbidAhead = { e, key: movesKey(next), ban: ask(e, (port) => port.forbidden(next)) };
      }
      if (!(await waitThink(e, t0, think))) return;
      if (nextState) {
        // 무르기가 이 수를 걷으면 이 상태로 되돌린다(지각 실수 한도 · 급변 기준값 · 말풍선 · 적응형 단계).
        const snap: BotSnapshot = { ply: n, botState: g0.botState, talk: talk0 };
        if (g0.adaptive) snap.adaptive = g0.adaptive;
        const stack = (get().game!.undoStack ?? []).filter((x) => x.ply < n);
        patchGame({ botState: nextState, talk, undoStack: [...stack, snap] });
      }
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
      const ahead = forbidAhead;
      forbidAhead = null;
      let ban: Move[] | null = null;
      if (ahead && ahead.e === e && ahead.key === movesKey(g.moves)) ban = await ahead.ban;
      // 미리 묻지 않았거나(봇이 아닌 수 · 새로고침) 그 답을 못 받았으면 지금 묻는다.
      if (ban === null && e === epoch) ban = await ask(e, (port) => port.forbidden(g.moves));
      if (ban && get().game?.moves.length === ply) set({ forbidden: ban, forbiddenPly: ply });
    }
    if (g.setup.mode === "custom" && ply > 0 && get().game?.moves.length === ply) {
      set({ reading: true });
      const v = await ask(e, async (port) => {
        // 금수 조회 뒤에 서 있던 사이 사람이 두었으면 읽지 않는다 — 봇의 수가 지난 국면의 평가 뒤에 서지 않게.
        if (get().game?.moves.length !== ply) return null;
        const r = await port.search(placementsFor(g.moves), { nodes: BOT_NODE_CAP, nbest: 1 });
        const c = candidatesOf(r)[0];
        return c ? rawValue(c) : 0;
      });
      if (e === epoch) set({ reading: false });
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
          blind: "off",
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
    const seed = (Math.random() * 2 ** 32) >>> 0;
    const startedAt = Date.now();
    return {
      setup,
      botId: bot.id,
      gameId: `${startedAt.toString(36)}-${seed.toString(36)}`,
      botVersion: bot.version,
      seed,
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
      startedAt,
      saved: false,
      talk: { lastPly: -LINE_GAP, prevValue: null },
      undoStack: [],
    };
  };

  const begin = (setup: PlaySetup) => {
    // 끝나지 않은 판을 새 판으로 덮으면 걷은 것이다(지금 화면은 끝난 판에서만 새 판을 열지만, 길이 생겨도 막히게).
    forfeit();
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
      restoreNote: null,
      recordFailed: false,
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
    restoreNote: saved.note,
    recordFailed: false,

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
      if (!g || s.ask || !canUndo(g)) return;
      const n = undoTarget(g)!;
      const moves = g.moves.slice(0, n);
      // 걷은 봇 수 가운데 가장 앞의 것을 두기 전 상태로 — 지각 실수 한도 · 급변 기준값 · 말풍선 · 적응형 단계.
      const stack = g.undoStack ?? [];
      const back = stack.find((x) => x.ply >= n);
      const rolled: Partial<PlayGame> = back
        ? {
            botState: back.botState,
            talk: back.talk,
            undoStack: stack.filter((x) => x.ply < n),
            ...(back.adaptive ? { adaptive: back.adaptive } : {}),
          }
        : {};
      epoch++;
      set({
        // 끝난 판을 물렀으면 첫 끝은 기록에 남아 있다(`endedOnce`) — 다시 끝나면 «이어진 끝»으로 적는다.
        game: { ...g, ...rolled, moves, result: null, undos: g.undos + 1, saved: false },
        thinking: false,
        reading: false,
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
      // 도전 · 기준 대국에서 협상 뒤 내 수를 두 수 이상 둔 판은 기권으로 남는다. 그 밖의 걷은 판은 기록하지 않는다(§7.2).
      forfeit();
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
        reading: false,
        restoreNote: null,
        recordFailed: false,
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

    adoptSaved: (text) => {
      let x: { setup?: Partial<PlaySetup>; game?: unknown } | null;
      try {
        x = JSON.parse(text ?? "null") as typeof x;
      } catch {
        return;
      }
      const { game } = restoreGame(x?.game);
      epoch++;
      adopting = true;
      try {
        set({
          setup: cleanSetup(x?.setup),
          game,
          thinking: false,
          reading: false,
          ask: null,
          draftOffers: [],
          forbidden: [],
          forbiddenPly: null,
          hint: null,
          evalBlack: null,
          stalled: false,
        });
      } finally {
        adopting = false;
      }
      if (!game || game.result) {
        if (get().attached) {
          clock().setActive(false);
          dropLock();
        }
        return;
      }
      if (get().attached && holdLock()) advance();
    },
  };
});

/** 다른 탭에서 온 판을 받는 중 — 받은 것을 다시 써서 그 탭을 깨우지 않는다. */
let adopting = false;

// 대국과 고르기는 이 브라우저에 남긴다 — 새로고침해도 판이 이어진다. 다른 탭이 바꾸면 따라간다.
if (typeof localStorage !== "undefined") {
  if (typeof window !== "undefined")
    window.addEventListener("storage", (ev) => {
      if (ev.key === STORE_KEY && ev.storageArea === localStorage)
        usePlayStore.getState().adoptSaved(ev.newValue);
    });
  // 봇의 수 하나가 판을 서너 번 고친다(수 · 상태 · 무르기 자리 …). 판 전체를 그때마다 JSON 으로 쓰지 않고, 같은
  // 작업이 끝난 뒤(마이크로태스크) 마지막 모양을 한 번 쓴다. 이벤트 루프로 돌아가기 전이라 새로고침에 잃지 않는다.
  let queued = false;
  usePlayStore.subscribe((s, prev) => {
    if (s.game === prev.game && s.setup === prev.setup) return;
    if (adopting || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      const now = usePlayStore.getState();
      writeJsonPref(STORE_KEY, { setup: now.setup, game: now.game });
    });
  });
}
