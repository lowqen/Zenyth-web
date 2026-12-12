import openingsJson from "../../../bench/sprt/openings-balanced.json";
import type { Move } from "../model/move";
import { ENGINE_LEVELS } from "./levels";
import { HUMAN_RANGE } from "./my-rating";

/**
 * 기준 사람 대국(docs/봇-대국-설계.md §4.6). rating.renju.net 에 레이팅이 공개된 사람이 고정 앵커 봇(엔진 단계)과
 * 아레나와 같은 균형 개시로 흑백을 번갈아 두고, 결과를 파일로 내보낸다(서버 없음, 이름 없이 공개 레이팅 숫자만).
 * 모은 파일은 `scripts/arena/calibrate.ts` 가 합쳐 영점을 맞춘다.
 */

interface OpeningFile {
  openings: { name: string; moves: [number, number][] }[];
}

/** 아레나의 균형 개시 묶음(5수, 흑 승률 거의 50%). */
export const REFERENCE_OPENINGS: readonly { name: string; moves: Move[] }[] = (
  openingsJson as unknown as OpeningFile
).openings.map((o) => ({ name: o.name, moves: o.moves.map(([x, y]) => ({ x, y })) }));

/** 기준 대국에 쓰는 엔진 단계 — 레이팅이 사람 기보 범위(1차 보정이 닿는 곳) 근처인 단계. */
export const REFERENCE_LEVELS: readonly number[] = ENGINE_LEVELS.filter((l) => {
  const r = l.bot.rating ?? l.bot.target;
  return r >= HUMAN_RANGE[0] - 50 && r <= HUMAN_RANGE[1];
}).map((l) => l.level);

export const clampReferenceLevel = (n: number): number =>
  Math.max(REFERENCE_LEVELS[0]!, Math.min(REFERENCE_LEVELS.at(-1)!, Math.round(n)));

/** 참가자의 공개 레이팅(rating.renju.net 에서 보이는 숫자). 이름은 받지 않는다. */
export interface ReferenceProfile {
  rating: number;
  /** 사이트의 ± (1σ). 모르면 null. */
  uncertainty: number | null;
  /** 마지막 공식 대국(대회 끝 날, YYYY-MM-DD). 모르면 null. */
  lastOfficial: string | null;
}

export const validProfile = (p: ReferenceProfile | null): p is ReferenceProfile =>
  !!p &&
  Number.isFinite(p.rating) &&
  p.rating >= 800 &&
  p.rating <= 3200 &&
  (p.uncertainty === null ||
    (Number.isFinite(p.uncertainty) && p.uncertainty >= 0 && p.uncertainty <= 400)) &&
  (p.lastOfficial === null || /^\d{4}-\d{2}-\d{2}$/.test(p.lastOfficial));

/** k 번째 기준 대국의 개시와 내 색 — 같은 개시를 흑백 바꿔 한 번씩(아레나와 같은 짝). */
export function referenceRound(k: number): {
  opening: { name: string; moves: Move[] };
  humanBlack: boolean;
} {
  const pair = Math.floor(k / 2);
  return {
    opening: REFERENCE_OPENINGS[pair % REFERENCE_OPENINGS.length]!,
    humanBlack: k % 2 === 0,
  };
}

/** 내보내는 파일 한 판. */
export interface ReferenceGame {
  date: number;
  botId: string;
  botVersion: number;
  /** 그 단계의 아레나 이름(앵커 표의 키). */
  arenaBot: string | null;
  engineSha: string;
  opening: string;
  humanColor: "black" | "white";
  score: number;
  moves: number[];
}

export interface ReferenceExport {
  kind: "zenyth-reference";
  version: 1;
  exportedAt: string;
  participant: ReferenceProfile;
  games: ReferenceGame[];
}

/** 엔진 단계 id 의 아레나 이름. */
export function arenaNameOf(botId: string): string | null {
  return ENGINE_LEVELS.find((x) => x.bot.id === botId)?.arenaBot ?? null;
}

/** 파일 읽기 — 모양이 틀리면 까닭을 던진다. */
export function parseReferenceExport(x: unknown): ReferenceExport {
  const o = x as Partial<ReferenceExport> | null;
  if (!o || o.kind !== "zenyth-reference" || o.version !== 1)
    throw new Error("기준 대국 파일이 아니에요");
  if (!validProfile(o.participant ?? null)) throw new Error("참가자 레이팅이 없거나 이상해요");
  if (!Array.isArray(o.games)) throw new Error("판 목록이 없어요");
  for (const g of o.games)
    if (
      typeof g?.botId !== "string" ||
      !Number.isFinite(g.score) ||
      (g.humanColor !== "black" && g.humanColor !== "white")
    )
      throw new Error("판 모양이 이상해요");
  return o as ReferenceExport;
}
