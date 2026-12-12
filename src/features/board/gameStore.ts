import { create } from "zustand";
import { center, inBoard, label, positionKey, sameMove, type Move } from "../../core/model/move";
import {
  colorAt,
  type GamePrompt,
  type GameResult,
  type StoneColor,
  type TapResult,
} from "../../core/model/game";
import { result as refereeResult } from "../../core/model/referee";
import { useBoardStore } from "./boardStore";
import { onEngineBooted, setGameHandlers, useEngineStore } from "../../engine/engine-state";
import { isNativeVariant } from "../../engine/engine-client";
import {
  RULE_ID,
  RULE_LABEL,
  allowsOverline,
  hasForbidden,
  type PlayRule,
} from "../../core/model/rules";
import { msg, t } from "../../i18n/i18n";

/**
 * 보드(분석) 판의 상태 — 착수 · 무르기 · 금수 · 승패 · 규칙.
 *
 * **이 파일에는 렌주 판정이 한 줄도 없다.** 금수는 엔진이 `YXSHOWFORBID` 로 알려 주고, 승패만 `referee` 가 본다.
 * 데스크톱 · 앱과 같은 분담이다.
 *
 * 예전에는 보드에 [대국] | [분석] 두 탭이 있었고 이 스토어가 사람 대 엔진 한 판(레벨 · 착수 시간 · 개시 협상 ·
 * 시계)도 맡았다. 2026-12-12 «봇과 대국»(`/play`, `features/play`)이 그 자리를 받아 보드는 분석 전용이 됐다
 * (docs/봇-대국-설계.md §7.3). 대국의 개시 협상 · 금수 표시 · 시계는 봇 대국이 물려받았고, 엔진이 최대 세기로
 * 두던 부분 · 착수 시간 설정 · 렌주 밖 규칙의 대 엔진 대국은 걷었다. 판의 규칙(렌주 · 프리스타일 · 스탠다드,
 * 데스크톱 엔진)은 분석에 그대로 남는다.
 */

/** 분석 정지의 결과 — 최선수를 두었는가, 못 두었다면 왜. */
export type StopResult =
  { kind: "stopped" } | { kind: "placed"; cell: Move } | { kind: "rejected"; reason: string };

/** 예전 [대국] | [분석] 탭을 남기던 열쇠 — 판 자동 저장이 한 번 읽어 옛 판을 고르고 지운다(`autosave.ts`). */
export const LEGACY_MODE_KEY = "rapfi.boardMode";

/** 리뷰 · 증명 · 봇 대국이 엔진을 쥐고 있을 때의 안내 — 분석 · 정지가 함께 쓴다. */
export const REVIEW_BUSY = msg(
  "게임 리뷰나 국면 증명이 엔진을 쓰는 중입니다. 끝나거나 멈춘 뒤에 하세요",
);
export const BOT_BUSY = msg("봇 대국이 엔진을 쓰는 중이에요. 대국 화면을 떠나면 놓아요");

/** 엔진을 쥔 작업에 맞는 안내. */
export const busyText = (): string =>
  useEngineStore.getState().owner === "bot" ? t(BOT_BUSY) : t(REVIEW_BUSY);

/**
 * 렌주 밖의 규칙을 지금 고를 수 없으면 그 까닭 — 네이티브 · 원격 엔진(데스크톱)을 골라 두어야 한다.
 * WASM `.data` 에는 렌주 가중치만 있다(`rules.ts` 머리 주석).
 */
export function ruleUnavailable(rule: PlayRule): string | null {
  if (rule === "renju") return null;
  const pref = useEngineStore.getState().enginePreference;
  return pref === "native" || pref === "remote"
    ? null
    : t("{rule}은 데스크톱의 로컬 · 원격 엔진에서만 둘 수 있습니다. 엔진 설정에서 바꾸세요", {
        rule: RULE_LABEL[rule],
      });
}

const LOG_LIMIT = 30;

interface GameState {
  /**
   * 규칙(데스크톱 Z4) — 렌주 밖의 둘은 네이티브 · 원격 엔진에서만(`ruleUnavailable`). 렌주가 아니면 금수도 없다.
   * 엔진이 WASM 으로 뜨면(물러서기) 렌주로 돌아간다.
   */
  rule: PlayRule;
  /** 규칙을 바꾸지 못했거나 되돌린 까닭 — 규칙 줄 아래에 보인다. 다음 성공한 변경이 지운다. */
  ruleNotice: string | null;
  result: GameResult | null;
  prompt: GamePrompt | null;
  /** 금수 표시를 켤 것인가. */
  showForbidden: boolean;
  log: readonly string[];

  /** 규칙을 바꾼다 — 새 판이다. 고를 수 없으면 `ruleNotice` 만 남기고 그대로 둔다. */
  setRule: (r: PlayRule) => void;
  toggleForbidden: () => void;
  /**
   * 금수 목록을 다시 받아 온다. 화면이 **엔진이 준비되는 순간** 한 번 부른다 —
   * 그 전에는 물어볼 상대가 없어서 조용히 넘어가기 때문이다.
   */
  refreshForbidden: () => void;

  /**
   * 지금 판의 이름 — 기보 파일에서 왔으면 그 `baseName`, 손으로 둔 판이면 `null`.
   * 저장할 때 파일 이름이 되고, 자동 저장이 함께 남긴다.
   */
  gameName: string | null;

  newGame: () => void;
  /**
   * 수순을 통째로 판에 올린다 — 기보 열기와 자동 저장 되살리기. 결과 · 물음은 새 판처럼 비우고 승패는 올린 판으로
   * 다시 본다.
   */
  loadMoves: (
    moves: readonly Move[],
    opts?: { future?: readonly Move[]; name?: string | null; what?: string },
  ) => void;
  tap: (cell: Move) => TapResult;
  /** 한 수 무르기. 끝난 판도 다시 열린다. */
  undoMove: () => void;
  /** 빈 판까지 되돌린다(이동 바의 `|<`). 무른 수는 모두 앞으로 가기에 남는다. */
  undoAll: () => void;
  /** 무른 수 하나를 다시 둔다(이동 바의 `>`). */
  redoMove: () => void;
  /** 무른 수를 끝까지 다시 둔다(이동 바의 `>|`). */
  redoAll: () => void;
  dismissPrompt: () => void;
  /**
   * 분석 정지. `playBest` 면 정지하는 그 순간의 최선수(PV 첫 수 — 화면의 BEST)를 판에 둔다. 빈 판이면 엔진을
   * 기다리지 않고 천원(H8)이다. 그 최선수는 **지금 국면의 것**이어야 한다(`snapshotKey`) — 무른 직후처럼 새
   * 국면의 답이 아직 없으면 두지 않고 까닭을 돌려준다.
   */
  stopAnalysis: (opts: { playBest: boolean }) => StopResult;
  /** 기보의 `ply` 수째 국면으로 옮긴다(형세 그래프의 한 점을 눌렀을 때). */
  gotoPly: (ply: number) => void;
}

const board = () => useBoardStore.getState();
const engine = () => useEngineStore.getState();

/** 지금 둘 색. 돌 수가 짝수면 흑이다. */
const sideToMove = (moves: readonly Move[]): StoneColor => colorAt(moves.length);

export const useGameStore = create<GameState>((set, get) => {
  const log = (line: string) => set((s) => ({ log: [...s.log, line].slice(-LOG_LIMIT) }));

  /** 판이 바뀔 때마다의 승패 검사. 결과가 사라지는 방향(무르기)도 반영한다. */
  const judge = () => {
    const r = refereeResult(board().render.stones, board().render.size, allowsOverline(get().rule));
    const s = get();
    if (r && !s.result) {
      set({ result: r });
      log(`종국: ${r.winner ?? "무승부"} / ${r.end}`);
    } else if (!r && s.result) {
      set({ result: null });
    }
  };

  const place = (cell: Move) => {
    const moves = board().render.stones;
    if (!inBoard(cell, board().render.size)) return;
    if (moves.some((m) => sameMove(m, cell))) return;
    board().place(cell);
    judge();
    refreshForbidden();
  };

  /**
   * 금수 목록을 다시 받아 온다 — 앱의 `refreshForbidden` 과 같은 조건이다.
   *
   * **탐색 중에는 절대 묻지 않는다.** `YXSHOWFORBID` 앞의 `YXBOARD` 가 엔진의 국면을 갈아 끼우므로 돌고 있는
   * 탐색을 방해한다. 흑 차례일 때만 의미가 있다 — 금수는 흑에게만 있다. 엔진을 다른 작업(리뷰 · 봇 대국)이 쥐고
   * 있으면 묻지 않는다.
   */
  function refreshForbidden() {
    const s = get();
    const wanted =
      hasForbidden(s.rule) &&
      s.showForbidden &&
      !s.result &&
      sideToMove(board().render.stones) === "black" &&
      !engine().owner &&
      // 「기동해 있고 놀고 있다」 — searching 이면 위 주석대로 건드리지 않는다.
      engine().status === "ready";
    if (!wanted) {
      if (board().forbidden.length) board().setForbidden([]);
      return;
    }
    engine().send({ kind: "yxboard", stones: board().placements() }, { kind: "yxshowforbid" });
  }

  // 엔진 쪽에 처리기를 걸어 둔다 — `engine-state` 는 판을 모르고, 판이 자기 손잡이를 등록한다.
  setGameHandlers({
    onForbid: (cells) =>
      board().setForbidden(get().showForbidden && hasForbidden(get().rule) ? cells : []),
  });

  /** 착수 — 사람이 두든 「정지」가 최선수를 두든 같은 문을 지난다. 렌주 금수와 승패 판정은 그대로다. */
  const placeChecked = (cell: Move): TapResult => {
    const s = get();
    const size = board().render.size;
    if (!inBoard(cell, size)) return { kind: "ignored" };
    if (s.result) {
      return { kind: "rejected", reason: t("대국이 끝났습니다. 무르거나 새 판을 시작하세요") };
    }
    if (s.prompt) return { kind: "rejected", reason: t("먼저 위 물음에 답해 주세요") };
    const moves = board().render.stones;
    if (moves.some((m) => sameMove(m, cell))) return { kind: "ignored" };
    if (sideToMove(moves) === "black" && board().forbidden.some((m) => sameMove(m, cell))) {
      set({ prompt: { kind: "forbidden", cell } });
      return { kind: "rejected", reason: t("금수입니다 ({cell})", { cell: label(cell, size) }) };
    }
    place(cell);
    return { kind: "placed" };
  };

  return {
    rule: "renju",
    ruleNotice: null,
    result: null,
    prompt: null,
    showForbidden: true,
    log: [],
    gameName: null,

    setRule: (rule) => {
      if (rule === get().rule) return set({ ruleNotice: null });
      const why = ruleUnavailable(rule);
      if (why) return set({ ruleNotice: why });
      set({ rule, ruleNotice: null });
      useEngineStore.getState().setRuleId(RULE_ID[rule]);
      log(`규칙: ${rule}`);
      get().newGame();
    },

    toggleForbidden: () => {
      set({ showForbidden: !get().showForbidden });
      refreshForbidden();
    },

    refreshForbidden,

    newGame: () => {
      board().clear();
      board().setForbidden([]);
      set({ result: null, prompt: null, log: [], gameName: null });
      engine().send({ kind: "restart" });
      log("새 판");
      refreshForbidden();
    },

    loadMoves: (moves, opts = {}) => {
      board().setStones(moves, opts.future ?? []);
      board().setForbidden([]);
      set({ result: null, prompt: null, gameName: opts.name ?? null });
      judge();
      log(opts.what ?? `불러오기: ${moves.length}수`);
      // 엔진에 따로 알리지 않는다 — 다음 요청이 `YXBOARD` 로 판을 통째로 준다.
      refreshForbidden();
    },

    tap: (cell) => placeChecked(cell),

    undoMove: () => rewind(1, "무르기"),

    undoAll: () => rewind(board().render.stones.length, "처음으로"),

    redoMove: () => replay(1, "다시 두기"),

    redoAll: () => replay(board().future.length, "끝으로"),

    stopAnalysis: ({ playBest }) => {
      const e = engine();
      // 지금 도는 탐색은 리뷰 · 봇의 것이다 — 분석 정지가 그것을 끊으면 그쪽이 덜 읽은 값을 쓴다.
      if (e.owner) return { kind: "rejected", reason: busyText() };
      const running = e.analyzing || e.status === "searching";
      const stones = board().render.stones;
      // 최선수는 **멈추기 전에** 읽는다 — 정지 뒤에 오는 마지막 조각은 기다리지 않는다
      // (화면에 보이던 BEST 가 곧 두는 수다). 지금 국면의 답이 아니면 쓰지 않는다.
      const snap = e.snapshotKey === positionKey(stones) ? e.snapshot : null;
      const best =
        stones.length === 0
          ? center(board().render.size)
          : (snap?.bestMove ?? snap?.pvs[0]?.line[0] ?? null);
      e.stop();
      if (!playBest || !running) return { kind: "stopped" };
      if (!best) {
        return { kind: "rejected", reason: t("엔진이 아직 이 국면의 최선수를 찾지 못했습니다") };
      }
      const r = placeChecked(best);
      if (r.kind === "placed") {
        log(`정지: 최선수 ${label(best, board().render.size)} 착수`);
        return { kind: "placed", cell: best };
      }
      return {
        kind: "rejected",
        reason: r.kind === "rejected" ? r.reason : t("최선수 자리에 둘 수 없습니다"),
      };
    },

    gotoPly: (ply) => {
      const cur = board().render.stones.length;
      if (ply < cur) rewind(cur - ply, `${ply}수로`);
      else if (ply > cur) replay(ply - cur, `${ply}수로`);
    },

    dismissPrompt: () => {
      set({ prompt: null });
      refreshForbidden();
    },
  };

  /**
   * `n` 수 무르기 — 한 수 무르기와 처음으로가 같은 길을 걷는다. 엔진에 `TAKEBACK` 을 보내지 않는다 — 다음
   * 요청이 `YXBOARD` 로 국면을 통째로 다시 세운다.
   */
  function rewind(n: number, what: string) {
    if (n <= 0 || board().render.stones.length === 0) return;
    for (let i = 0; i < n && board().render.stones.length > 0; i++) board().undo();
    set({ prompt: null });
    judge();
    log(what);
    refreshForbidden();
  }

  /**
   * 무른 수를 `n` 개 다시 둔다. 물음이 떠 있으면 하지 않는다. 금수 조회는 **끝에 한 번만** 한다 — 한 수마다
   * 물으면 `YXBOARD` 가 수만큼 간다.
   */
  function replay(n: number, what: string) {
    if (n <= 0 || get().prompt) return;
    for (let i = 0; i < n; i++) {
      const next = board().future[0];
      if (!next) break;
      board().place(next);
      judge();
      if (get().result) break;
    }
    log(what);
    refreshForbidden();
  }
});

/**
 * **분석은 국면을 따라간다.** 분석을 켜 둔 채 수를 두거나 무르면 새 국면을 이어 읽는다 — 앱의 분석 모드와 같다.
 * 화면이 아니라 스토어에 건다 — 다른 화면에서 판을 올려도 따라가야 한다. 「끝으로」처럼 한 번에 여러 수가 바뀌어도
 * 분석 요청은 하나만(마이크로태스크로 모은다).
 */
let followScheduled = false;
useBoardStore.subscribe((s, prev) => {
  if (s.render.stones === prev.render.stones || followScheduled) return;
  followScheduled = true;
  queueMicrotask(() => {
    followScheduled = false;
    const e = useEngineStore.getState();
    if (!e.analyzing) return;
    void e.analyze(useBoardStore.getState().placements());
  });
});

/**
 * **WASM 으로 뜬 엔진은 렌주만 안다.** 네이티브를 골랐어도 실패하면 WASM 으로 물러서고, 엔진 설정을 WASM 으로
 * 돌리면 다음 기동부터 WASM 이다 — 그때 규칙이 렌주 밖이면 렌주로 돌아가 판을 새로 연다(판정 · 금수가 엔진과
 * 어긋나지 않게).
 */
onEngineBooted(() => {
  const g = useGameStore.getState();
  if (g.rule === "renju" || isNativeVariant(useEngineStore.getState().engine.variant)) return;
  const was = g.rule;
  useGameStore.setState({ rule: "renju" });
  useEngineStore.getState().setRuleId(RULE_ID.renju);
  g.newGame();
  useGameStore.setState({
    ruleNotice: t("엔진이 브라우저 엔진으로 떠서 {rule}에서 렌주로 돌아왔습니다", {
      rule: RULE_LABEL[was],
    }),
  });
});
