/**
 * 봇끼리 한 판(docs/봇-대국-설계.md §4.4). 아레나(Node)와 기준 폰 확인 화면(`/dev/bot-check`)이 같은 고리를 써서,
 * 같은 판 · 같은 씨앗이면 엔진 값이 같은 한 같은 수순이 나온다.
 */
import type { BotDefinition } from "./definition";
import type { EnginePort } from "./engine-port";
import { Grid, colorToMove } from "./grid";
import { NoMoveError, chooseMove, newBotGameState, type BotDecision } from "./policy";
import { seededRng } from "./rng";
import { threatsAt } from "./shapes";
import type { Move } from "../model/move";

const SIZE = 15;

export interface BotGameResult {
  /** 흑 점수: 1 · 0.5 · 0. */
  score: number;
  moves: Move[];
  /** 지각 실수가 난 수 번호. */
  lapses: number[];
}

/** `seeds` 는 흑 · 백 봇의 난수 씨앗. 남은 칸이 모두 금수면 비김이다. */
export async function playBotGame(a: {
  black: BotDefinition;
  white: BotDefinition;
  opening: readonly Move[];
  seeds: readonly [number, number];
  engine: EnginePort;
}): Promise<BotGameResult> {
  const sides = [a.black, a.white];
  const rngs = a.seeds.map((s) => seededRng(s));
  const states = [newBotGameState(), newBotGameState()];
  const moves: Move[] = [...a.opening];
  const grid = Grid.fromMoves(moves, SIZE);
  const lapses: number[] = [];
  let score = 0.5;
  while (moves.length < SIZE * SIZE) {
    const k = moves.length % 2;
    let d: BotDecision;
    try {
      d = await chooseMove({
        moves,
        bot: sides[k]!,
        rng: rngs[k]!,
        engine: a.engine,
        state: states[k]!,
      });
    } catch (e) {
      if (e instanceof NoMoveError) break;
      throw e;
    }
    const { x, y } = d.move;
    if (!grid.isEmpty(x, y)) throw new Error("bot played on an occupied cell");
    if (d.lapse) lapses.push(moves.length);
    states[k] = d.state;
    grid.set(x, y, colorToMove(moves.length));
    moves.push(d.move);
    if (threatsAt(grid, d.move).some((t) => t.kind === "five")) {
      score = k === 0 ? 1 : 0;
      break;
    }
  }
  return { score, moves, lapses };
}
