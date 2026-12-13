import { ADAPTIVE, adaptiveBot, adaptiveDefinition } from "../../core/bots/adaptive";
import type { BotDefinition, LineEvent } from "../../core/bots/definition";
import { Grid } from "../../core/bots/grid";
import { ENGINE_LEVELS, levelOf } from "../../core/bots/levels";
import { pickLine } from "../../core/bots/lines";
import { anyBot, botsIn } from "../../core/bots/roster";
import { REFERENCE_LEVELS, clampReferenceLevel } from "../../core/bots/reference";
import { seededRng, type Rng } from "../../core/bots/rng";
import { threatsAt } from "../../core/bots/shapes";
import { T10_DONE_PLY, pendingStep, zoneRadius, type T10Step } from "../../core/bots/taraguchi";
import type { StoneColor } from "../../core/model/game";
import type { Move } from "../../core/model/move";
import { getLang } from "../../i18n/i18n";
import { BOARD, MODE_LIMITS, type PlaySetup, type PlayResult, type PlayGame } from "./playTypes";
import { adaptiveStart } from "./playSaved";

/**
 * «봇과 대국»의 규칙 — 판정, 차례, 무르기 바닥, 기권, 개시 협상의 차례, 봇 고르기. 상태를 갖지 않는다(스토어는
 * `playStore`, 저장은 `playSaved`).
 */

export const colorOf = (n: number): StoneColor => (n % 2 === 0 ? "black" : "white");
export const humanColor = (g: PlayGame): StoneColor => (g.humanBlack ? "black" : "white");
export const humanToMove = (g: PlayGame): boolean => colorOf(g.moves.length) === humanColor(g);
export function botOf(g: PlayGame): BotDefinition {
  const a = g.adaptive && adaptiveBot(g.botId);
  if (a) return adaptiveDefinition(a, g.adaptive!.level);
  return anyBot(g.botId) ?? levelOf(g.setup.level).bot;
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
export function lineOf(
  bot: BotDefinition,
  ev: LineEvent,
  rng: Rng,
  fallback: string | null,
): string | null {
  return pickLine(bot, ev, getLang() === "en" ? "en" : "ko", rng) ?? fallback;
}

/** 판 번호 · 수 번호 · 쓰임마다 다른 씨앗 — 새로고침 뒤 이어 두어도 같은 판이면 같은 수가 나온다. */
export function rngFor(g: PlayGame, salt: number): Rng {
  const s =
    (g.seed ^ Math.imul(g.moves.length + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
  return seededRng(s);
}

/** 사람이 흑으로 둘 차례이고 금수가 생길 수 있는 국면인가(흑 돌이 셋 이상). */
export const needsForbidden = (g: PlayGame): boolean =>
  g.humanBlack && colorOf(g.moves.length) === "black" && g.moves.length >= 6;

/** 무르기 바닥 — 개시 협상까지는 무를 수 없다. 협상이 끝나는 수 번호이기도 하다. */
export function undoFloor(g: PlayGame): number {
  if (g.setup.rule === "taraguchi10") return T10_DONE_PLY;
  if (g.setup.opening === "balanced") return g.reference ? 5 : 0;
  if (g.setup.opening === "swapFirst") return 1;
  return 0;
}

/**
 * 무르면 남는 수의 수 — 봇의 수를 걷고 내 마지막 수까지 걷는다(다시 내 차례가 되게). 걷을 **내 수**가 없으면 `null`:
 * 봇의 수만 걷으면 봇이 같은 수를 다시 두어 무르기 한 번만 날아간다(내가 백이고 판에 봇의 천원 하나뿐일 때).
 */
export function undoTarget(g: PlayGame): number | null {
  const floor = undoFloor(g);
  const me = humanColor(g);
  let n = g.moves.length;
  if (n > floor && colorOf(n - 1) !== me) n--;
  if (n > floor && colorOf(n - 1) === me) return n - 1;
  return null;
}

/** 지금 무를 수 있는가 — 화면의 단추와 스토어가 같은 판단을 쓴다(물음 중에는 화면이 따로 막는다). */
export function canUndo(g: PlayGame): boolean {
  return g.undos < MODE_LIMITS[g.setup.mode].undos && undoTarget(g) !== null;
}

/** 개시 협상이 끝난 뒤 내가 둔 수. */
export function humanMovesAfterOpening(g: PlayGame): number {
  const me = humanColor(g);
  let k = 0;
  for (let i = undoFloor(g); i < g.moves.length; i++) if (colorOf(i) === me) k++;
  return k;
}

/** 걷으면 기권으로 남는 내 수(협상 뒤). */
export const FORFEIT_AFTER = 2;

/**
 * 이 판을 걷으면(그만두기 · 새 판) 기권으로 기록하는가 — 도전 모드 · 기준 대국에서 협상이 끝난 뒤 내 수를
 * `FORFEIT_AFTER` 이상 둔 판(§7.2 «걷은 판»). 지는 판만 골라 걷어 추정을 부풀리지 못하게 한다. 새로고침 · 다른 화면으로
 * 옮김은 걷는 것이 아니다(판이 남아 돌아오면 잇는다).
 */
export function forfeitOnQuit(g: PlayGame): boolean {
  if (g.result) return false;
  if (g.setup.mode !== "challenge" && g.setup.mode !== "reference") return false;
  return pending(g) === null && humanMovesAfterOpening(g) >= FORFEIT_AFTER;
}

/** 이 국면에서 기다리는 결정과 그것을 할 쪽. */
export function pending(
  g: PlayGame,
): { step: T10Step | { kind: "swapFirst" }; byHuman: boolean } | null {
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

/** 다음 수를 사람이 두는가. */
export const moverIsHuman = humanToMove;

/** n 번째 수(1부터)의 영역 — 타라구치 1 ~ 5수. */
export function zoneFor(g: PlayGame): number | null {
  const n = g.moves.length + 1;
  if (g.setup.rule === "taraguchi10") {
    if (g.t10?.option === 2 && n === 5) return null; // 후보 10개는 어디든
    return zoneRadius(n);
  }
  return null;
}

export function judge(moves: readonly Move[]): PlayResult | null {
  const last = moves.at(-1);
  if (!last) return null;
  const grid = Grid.fromMoves(moves, BOARD);
  if (threatsAt(grid, last).some((x) => x.kind === "five"))
    return { winner: colorOf(moves.length - 1), end: "five" };
  if (moves.length >= BOARD * BOARD) return { winner: null, end: "boardFull" };
  return null;
}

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
