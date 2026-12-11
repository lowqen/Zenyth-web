/**
 * 위협 응수 판정 — 사람 기보(B1h)와 봇 아레나 대국(B2)을 **같은 검출기**로 잰다(docs/봇-대국-설계.md §5 «놓침의 정의»).
 *
 * 상대의 마지막 수가 만든 모양(`shapes.ts`)과, 거기에 대한 둔 수의 성격만 본다. 손실 δ 로 «놓침 · 반격»을 가르는 건
 * 부르는 쪽이 한다(엔진 값이 필요하다).
 */
import { hiddenBlockedBot, nearBotLast, neutralizes } from "../../src/core/bots/blind";
import { opponentOf, type Color, type Grid } from "../../src/core/bots/grid";
import { classifyThreat, type ThreatClass } from "../../src/core/bots/salience";
import { RENJU, threatsAt, threatsIfPlaced } from "../../src/core/bots/shapes";
import { moveKey, type Move } from "../../src/core/model/move";

/** 놓침으로 세는 손실(승률 로짓). `blind.ts` 의 ADEQUATE_DELTA 와 같은 값. */
export const TAU = 0.5;

export interface ShapeResponse {
  cls: Exclude<ThreatClass, "indirect"> | null;
  diagonal: boolean;
  /** 한 수로 두 줄 이상. */
  multi: boolean;
  near: boolean;
  /** 4 를 맞았을 때 상대가 5 를 만드는 칸(보드 인덱스). */
  fives: number[];
  /** 상대가 열린 4(이상)를 만들었다 — 이미 막을 수 없다. */
  openFour: boolean;
  /** 상대의 마지막 수가 내 3 · 4 를 막은 돌이다. 봇은 이때 지각 실수를 하지 않는다. */
  blockedMe: boolean;
  /** 둔 수가 그 위협을 모양으로 풀었다. */
  neutral: boolean;
  /** 둔 수로 5 · 4 를 만들었다. */
  ownFive: boolean;
  ownFour: boolean;
}

/** `grid` 는 상대의 마지막 수(`last`)까지 놓인 판, `played` 는 me 가 둔 수, `myLast` 는 me 의 직전 수. */
export function shapeResponse(
  grid: Grid,
  last: Move,
  me: Color,
  played: Move,
  myLast: Move | null,
): ShapeResponse {
  if (grid.at(last.x, last.y) !== opponentOf(me))
    throw new Error("shapeResponse: last 가 상대 돌이 아니에요");
  const threats = threatsAt(grid, last, RENJU);
  const info = classifyThreat(threats, null, 0);
  const own = threatsIfPlaced(grid, played, me, RENJU);
  const ownFive = own.some((t) => t.kind === "five");
  const ownFour = own.some((t) => t.kind === "four" || t.kind === "openFour");
  if (!info || info.cls === "indirect")
    return {
      cls: null,
      diagonal: false,
      multi: false,
      near: false,
      fives: [],
      openFour: false,
      blockedMe: hiddenBlockedBot(grid, last, me, RENJU),
      neutral: false,
      ownFive,
      ownFour,
    };
  return {
    cls: info.cls,
    diagonal: info.diagonal,
    multi: info.lines >= 2,
    near: nearBotLast(threats, last, myLast),
    fives: threats
      .filter((t) => t.kind === "four" || t.kind === "openFour")
      .flatMap((t) => t.points.map((p) => moveKey(p, grid.size))),
    openFour: threats.some((t) => t.kind === "openFour"),
    blockedMe: hiddenBlockedBot(grid, last, me, RENJU),
    neutral: neutralizes(grid, played, me, last, RENJU),
    ownFive,
    ownFour,
  };
}
