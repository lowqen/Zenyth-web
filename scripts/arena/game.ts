/**
 * 아레나 한 판(docs/봇-대국-설계.md §4.4). 앱과 같은 정책(`chooseMove`)에 엔진 틀만 물린다.
 * 판마다 씨앗이 정해져 있어 같은 판은 다시 돌려도 같은 수순이다(엔진이 같은 값을 낼 때).
 */
import type { EnginePort } from "../../src/core/bots/engine-port";
import { Grid, colorToMove } from "../../src/core/bots/grid";
import {
  NoMoveError,
  chooseMove,
  newBotGameState,
  type BotDecision,
} from "../../src/core/bots/policy";
import { seededRng } from "../../src/core/bots/rng";
import { threatsAt } from "../../src/core/bots/shapes";
import { fromKey, moveKey, type Move } from "../../src/core/model/move";
import { mix32 } from "../b1h/common";
import { arenaBot } from "./anchors";

const SIZE = 15;

export interface GameSpec {
  id: number;
  black: string;
  white: string;
  /** 개시 수순(칸 번호). */
  opening: number[];
  openingName: string;
}

export interface GameResult extends GameSpec {
  /** 흑 점수: 1 · 0.5 · 0. */
  score: number;
  moves: number[];
  /** 지각 실수가 난 수 번호. */
  lapses: number[];
}

export async function playGame(g: GameSpec, engine: EnginePort): Promise<GameResult> {
  const sides = [arenaBot(g.black), arenaBot(g.white)];
  const rngs = [0, 1].map((k) => seededRng(mix32(g.id, 100 + k)));
  const states = [newBotGameState(), newBotGameState()];
  const moves: Move[] = g.opening.map((k) => fromKey(k, SIZE));
  const grid = Grid.fromMoves(moves, SIZE);
  const lapses: number[] = [];
  let score = 0.5;
  while (moves.length < SIZE * SIZE) {
    const k = moves.length % 2;
    const side = sides[k]!;
    let d: BotDecision;
    try {
      d = await chooseMove({
        moves,
        bot: side.bot,
        rng: rngs[k]!,
        engine,
        state: states[k]!,
        plyCurve: side.plyCurve,
      });
    } catch (e) {
      // 남은 칸이 모두 금수면 비김으로 끝낸다.
      if (e instanceof NoMoveError) break;
      throw e;
    }
    const { x, y } = d.move;
    if (!grid.isEmpty(x, y)) throw new Error(`판 ${g.id}: 돌이 있는 칸에 뒀어요`);
    if (d.lapse) lapses.push(moves.length);
    states[k] = d.state;
    grid.set(x, y, colorToMove(moves.length));
    moves.push(d.move);
    if (threatsAt(grid, d.move).some((t) => t.kind === "five")) {
      score = k === 0 ? 1 : 0;
      break;
    }
  }
  return { ...g, score, moves: moves.map((m) => moveKey(m, SIZE)), lapses };
}
