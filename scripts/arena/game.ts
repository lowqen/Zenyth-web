/**
 * 아레나 한 판(docs/봇-대국-설계.md §4.4). 앱과 같은 고리(`playBotGame`)에 엔진 틀만 물린다.
 * 판마다 씨앗이 정해져 있어 같은 판은 다시 돌려도 같은 수순이다(엔진이 같은 값을 낼 때).
 */
import type { EnginePort } from "../../src/core/bots/engine-port";
import { playBotGame } from "../../src/core/bots/match";
import { fromKey, moveKey } from "../../src/core/model/move";
import { mix32 } from "../b1h/common";
import { arenaBot } from "./anchors";
import { negotiateT10 } from "./t10";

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
  /** 타라구치-10 판(`openingName` 이 `t10`): 협상 기록. `black` · `white` 는 협상이 끝난 뒤의 색이다. */
  t10?: { first: string; swaps: number[]; option: 1 | 2 };
}

/** 판 번호에서 흑 · 백 봇의 씨앗. */
export const gameSeeds = (id: number): [number, number] => [mix32(id, 100), mix32(id, 101)];

export async function playGame(g: GameSpec, engine: EnginePort): Promise<GameResult> {
  if (g.openingName === "t10") {
    const t = await negotiateT10({ id: g.id, black: g.black, white: g.white, engine });
    const r = await playBotGame({
      black: arenaBot(t.black),
      white: arenaBot(t.white),
      opening: t.moves,
      seeds: gameSeeds(g.id),
      engine,
    });
    return {
      ...g,
      black: t.black,
      white: t.white,
      opening: t.moves.map((m) => moveKey(m, SIZE)),
      score: r.score,
      moves: r.moves.map((m) => moveKey(m, SIZE)),
      lapses: r.lapses,
      t10: { first: g.black, swaps: t.swaps, option: t.option },
    };
  }
  const r = await playBotGame({
    black: arenaBot(g.black),
    white: arenaBot(g.white),
    opening: g.opening.map((k) => fromKey(k, SIZE)),
    seeds: gameSeeds(g.id),
    engine,
  });
  return { ...g, score: r.score, moves: r.moves.map((m) => moveKey(m, SIZE)), lapses: r.lapses };
}
