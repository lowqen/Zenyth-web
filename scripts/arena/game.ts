/**
 * 아레나 한 판(docs/봇-대국-설계.md §4.4). 앱과 같은 고리(`playBotGame`)에 엔진 틀만 물린다.
 * 판마다 씨앗이 정해져 있어 같은 판은 다시 돌려도 같은 수순이다(엔진이 같은 값을 낼 때).
 */
import type { EnginePort } from "../../src/core/bots/engine-port";
import { playBotGame } from "../../src/core/bots/match";
import { MID_GUARD, type BotDecision } from "../../src/core/bots/policy";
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

/**
 * 수마다의 판단 기록(`run.ts --trace`, 2026-12-14 전수 조사). 한 줄이 봇 수 하나:
 * [수 번호, 까닭(w 5 · b 막기 · x 진 판 · s 고름 · l 지각 실수 · k 북), 고른 수의 값 순위(0 이 최선, 고를 후보가 없으면 -1),
 *  후보 수, 고른 값(봇 쪽, 없으면 null), 생각 ms, 엔진 탐색 수, 중반 확인 읽기 수(4,000노드 · 후보 1), 읽은 노드 합].
 */
export type TraceRow = [
  number,
  string,
  number,
  number,
  number | null,
  number,
  number,
  number,
  number,
];

const REASON: Record<string, string> = {
  win: "w",
  block: "b",
  lost: "x",
  select: "s",
  lapse: "l",
  book: "k",
};

function traced(
  engine: EnginePort,
  rows: TraceRow[],
): { port: EnginePort; onMove: (d: BotDecision, ply: number) => void } {
  let searches = 0;
  let confirms = 0;
  let nodes = 0;
  const port: EnginePort = {
    search: (stones, opts) => {
      searches++;
      nodes += opts.nodes;
      if (opts.nodes === MID_GUARD.nodes && opts.nbest === 1) confirms++;
      return engine.search(stones, opts);
    },
    forbidden: (m) => engine.forbidden(m),
  };
  const onMove = (d: BotDecision, ply: number) => {
    const c = d.considered;
    let rank = -1;
    const k = c.findIndex((x) => x.move.x === d.move.x && x.move.y === d.move.y);
    if (k >= 0) rank = c.filter((x) => x.weight > 0 && x.value > c[k]!.value).length;
    rows.push([
      ply,
      REASON[d.reason] ?? d.reason,
      rank,
      c.length,
      d.value,
      d.thinkMs,
      searches,
      confirms,
      nodes,
    ]);
    searches = confirms = nodes = 0;
  };
  return { port, onMove };
}

export async function playGame(
  g: GameSpec,
  engine0: EnginePort,
  trace?: TraceRow[],
): Promise<GameResult> {
  const t = trace ? traced(engine0, trace) : null;
  const engine = t?.port ?? engine0;
  const onMove = t?.onMove;
  if (g.openingName === "t10") {
    const t10 = await negotiateT10({ id: g.id, black: g.black, white: g.white, engine: engine0 });
    const r = await playBotGame({
      black: arenaBot(t10.black),
      white: arenaBot(t10.white),
      opening: t10.moves,
      seeds: gameSeeds(g.id),
      engine,
      ...(onMove ? { onMove } : {}),
    });
    return {
      ...g,
      black: t10.black,
      white: t10.white,
      opening: t10.moves.map((m) => moveKey(m, SIZE)),
      score: r.score,
      moves: r.moves.map((m) => moveKey(m, SIZE)),
      lapses: r.lapses,
      t10: { first: g.black, swaps: t10.swaps, option: t10.option },
    };
  }
  const r = await playBotGame({
    black: arenaBot(g.black),
    white: arenaBot(g.white),
    opening: g.opening.map((k) => fromKey(k, SIZE)),
    seeds: gameSeeds(g.id),
    engine,
    ...(onMove ? { onMove } : {}),
  });
  return { ...g, score: r.score, moves: r.moves.map((m) => moveKey(m, SIZE)), lapses: r.lapses };
}
