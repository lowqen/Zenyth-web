import { PASS, type Move } from "../model/move";
import { colorToMove } from "./grid";
import type { Candidate } from "./values";

/**
 * 봇이 엔진에 묻는 두 가지. 앱(WASM 워커)과 아레나(Node 의 네이티브 · WASM)가 각자 구현한다 —
 * 정책 코드는 이 틀만 안다(docs/봇-대국-설계.md §3.1 의 2).
 *
 * 구현이 지킬 것: 스레드 1 · 수마다 해시 비우기 · 노드 상한(`INFO MAX_NODE`) · 시간은 넉넉히.
 * 스레드 수는 대국 시작에 1 로 바꾸고 끝나면 되돌린다(바꿀 때마다 엔진이 스레드를 다시 세운다).
 */
/**
 * 봇 질의의 엔진 설정 — 앱(엔진 스토어 `botEngineInfo`)과 아레나(`scripts/bot-native-port.ts`)가 같은 값을 쓴다.
 * 사용자 설정(스타일 · 깊이 · VCT 스레드 · 해시 크기)을 따라가면 봇 세기가 기기마다 달라져 잰 레이팅이 거짓말이 된다.
 * **해시 크기도 묶는다**: 수마다 비우고 노드를 고정해도 TT 크기가 다르면 교체가 달라져 탐색이 갈린다.
 * 바꾸면 봇 레이팅을 다시 재야 한다(정의의 `version` 을 올린다).
 */
export const BOT_ENGINE = {
  threads: 1,
  /** `INFO hash_size`(KB). 16MB — A16 에서도 부담 없는 크기. */
  hashKb: 16 * 1024,
  cautionFactor: 3,
  vcThread: 0,
} as const;

/** 봇 노드 상한(`N_cap`). 기준 폰(갤럭시 A16 크롬)에서 한 수 약 2초(docs/봇-대국-설계.md §4.3). */
export const BOT_NODE_CAP = 50_000;

/** 봇 질의의 `INFO` 키 · 값(노드만 봇마다). 깊이 상한은 칸 수 — 노드 상한이 끝을 정한다. */
export function botInfoPairs(nodes: number, size: number): [string, number][] {
  return [
    ["max_node", Math.max(1, Math.round(nodes))],
    ["max_depth", size * size],
    ["caution_factor", BOT_ENGINE.cautionFactor],
    ["vcthread", BOT_ENGINE.vcThread],
    ["hash_size", BOT_ENGINE.hashKb],
  ];
}

export interface BotPlacement {
  /** `PASS` 일 수 있다. */
  move: Move;
  /** 둘 차례(봇)의 돌이면 true. */
  own: boolean;
}

export interface EngineSearchResult {
  /** 후보(`YXNBEST`). 엔진이 탐색 없이 바로 답하면(5 · 막아야만 하는 수) 비어 있을 수 있다. */
  candidates: Candidate[];
  best: Move | null;
}

export interface EnginePort {
  search(
    stones: readonly BotPlacement[],
    opts: { nodes: number; nbest: number },
  ): Promise<EngineSearchResult>;
  /** 흑 차례 국면의 금수 자리(`YXSHOWFORBID`). */
  forbidden(moves: readonly Move[]): Promise<Move[]>;
}

/** 실제 판. 둘 차례 쪽 돌이 `own`. */
export function placementsFor(moves: readonly Move[]): BotPlacement[] {
  const toMove = colorToMove(moves.length);
  return moves.map((m, i) => ({ move: m, own: colorToMove(i) === toMove }));
}

/**
 * 상대의 마지막 수를 못 본 판(§3.4). 그 수를 지우면 마지막 돌이 봇의 돌이 되어 엔진이 **상대 차례**로 읽는다
 * (Rapfi 는 돌 순서로 차례를 정한다 — `gomocup.cpp getPosition`). 그래서 지운 자리에 상대의 PASS 를 넣는다.
 * 2026-12-06 네이티브 Rapfi 0.43.01 로 확인: PASS 를 넣으면 봇 차례, 그냥 빼면 상대 차례로 읽었다.
 */
export function blindPlacements(moves: readonly Move[]): BotPlacement[] {
  if (moves.length === 0) return [];
  const real = placementsFor(moves);
  real[real.length - 1] = { move: PASS, own: false };
  return real;
}

/** 후보가 비었으면 엔진이 고른 수 하나를 후보로(값 모름). */
export function candidatesOf(r: EngineSearchResult): Candidate[] {
  if (r.candidates.length > 0) return r.candidates;
  return r.best ? [{ move: r.best, ev: null, mate: null }] : [];
}
