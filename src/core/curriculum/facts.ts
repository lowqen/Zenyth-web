import { fromLabel, label, type Move } from "../model/move";
import { walk } from "../joseki/tree";
import { gradeAt } from "../opening/opening-name";
import { ABBR, classify } from "../opening/opening26";
import type { OpeningTables } from "../opening/tables";
import type { Lesson } from "./schema";

/**
 * 정석 사실(facts) — 레슨 트리의 마디마다 «엔진과 표가 말하는 것»(정석 확장 P3). 해설을 쓰는 사람(관리자 ·
 * P4 의 Claude 초안)이 근거로 삼고, 검토 화면이 해설 옆에 보이며, `claims.ts` 가 해설의 평가 주장과 맞대 본다.
 *
 *   - 엔진 몫(`scripts/joseki-facts.ts` 가 호스트에서 돌린다): 최선 수 · 수읽기 줄 · 평가 · 흑 승률 · 깊이.
 *     새 프로세스 · 1 스레드 · **깊이 고정**(기본 18) · 끝난 반복의 값. 그래도 실행마다 조금씩 흔들리는 **추정**이다
 *     (깊이 18 에서 같은 국면 평가가 수십 안쪽, 최선 수는 비슷한 후보 사이에서 바뀔 수 있다) — 판정이 아니다.
 *   - 계산 몫(여기 `staticFacts`): 둘 차례 · 26주형 · 흑 5수 평가표 등급.
 *   - 금수(흑): 엔진의 `YXSHOWFORBID` — 그 국면에서 흑이 둘 수 없는 자리.
 *
 * 열쇠는 수순 글(`"h8 h9 i10"`)이다 — 레슨이 달라도 같은 수순이면 같은 사실을 나눠 쓴다(사실 파일이 캐시가
 * 된다). **평가와 승률은 늘 흑의 쪽에서** 적는다(엔진은 둘 차례 쪽에서 말한다 — 스크립트가 뒤집는다).
 */

export const FACTS_FORMAT = "zenyth-joseki-facts";

/** 흑 쪽 평가. `mate` 는 흑이 이기면 양수(수 수), 백이 이기면 음수. */
export type Score = { cp: number } | { mate: number };

export interface PositionFacts {
  ply: number;
  toMove: "black" | "white";
  /** 26주형 약칭 — 3수부터, 개시 규칙을 따를 때. */
  opening?: string;
  /** 흑 5수 평가표 등급(+5 흑승 … −5 백승) — 실린 국면만. */
  grade?: number;
  /** 이 국면에서 흑이 둘 수 없는 자리(`"i8"`). */
  forbidden: string[];
  best?: string;
  /** 최선 수부터의 수읽기 줄(앞 몇 수). */
  pv?: string[];
  score?: Score;
  /** 흑 승률 0..1. */
  winrate?: number;
  depth?: number;
  /** 엔진이 이 국면을 풀지 못한 까닭. */
  error?: string;
}

export interface FactsEngine {
  name: string;
  /** 고정 깊이. */
  depth: number;
  /** 몇 수부터 엔진을 돌렸나(그 앞은 개시 규칙이 정한다). */
  fromPly: number;
}

export interface FactsFile {
  format: typeof FACTS_FORMAT;
  schema: 1;
  created: string;
  engine: FactsEngine;
  positions: Record<string, PositionFacts>;
}

/** 수순 → 열쇠(`"h8 h9 i10"`, 빈 판은 `""`). */
export const lineKey = (moves: readonly Move[]): string =>
  moves.map((m) => label(m).toLowerCase()).join(" ");

/** 열쇠 → 수순. 읽을 수 없으면 null. */
export function parseKey(key: string): Move[] | null {
  if (key.trim() === "") return [];
  const out: Move[] = [];
  for (const tok of key.trim().split(/\s+/)) {
    const m = fromLabel(tok);
    if (!m) return null;
    out.push(m);
  }
  return out;
}

export const sideToMove = (ply: number): "black" | "white" => (ply % 2 === 0 ? "black" : "white");

/** 레슨들의 모든 마디 국면 — 겹치는 수순은 한 번만, 트리 차례대로. */
export function positionsOf(lessons: readonly Lesson[]): { key: string; moves: Move[] }[] {
  const seen = new Set<string>();
  const out: { key: string; moves: Move[] }[] = [];
  for (const l of lessons)
    walk(l.root, (_n, _p, moves) => {
      const key = lineKey(moves);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ key, moves });
    });
  return out;
}

/** 엔진 없이 정해지는 사실 — 둘 차례 · 주형 · 평가표 등급. 금수는 엔진이 채운다. */
export function staticFacts(moves: readonly Move[], tables: OpeningTables): PositionFacts {
  const f: PositionFacts = { ply: moves.length, toMove: sideToMove(moves.length), forbidden: [] };
  if (moves.length >= 3) {
    const abbr = ABBR[classify(moves)];
    if (abbr) f.opening = abbr;
  }
  const g = gradeAt(moves, tables);
  if (g) f.grade = g.code;
  return f;
}

/**
 * 엔진의 답(둘 차례 쪽) → 흑 쪽. `eval` 은 Rapfi 의 글(`"-126"`, `"+M5"`, `"-M3"`), 승률은 둘 차례 쪽 0..1.
 */
export function blackSide(
  toMove: "black" | "white",
  ev: string,
  winrate: number | null,
): { score: Score | null; winrate: number | null } {
  const sign = toMove === "black" ? 1 : -1;
  let score: Score | null = null;
  const m = /^([+-])?M(\d+)$/i.exec(ev.trim());
  if (m) score = { mate: (m[1] === "-" ? -1 : 1) * sign * Number(m[2]) };
  else if (/^[+-]?\d+$/.test(ev.trim())) score = { cp: sign * Number(ev.trim()) };
  let wr = winrate !== null && toMove === "white" ? 1 - winrate : winrate;
  if (score && "mate" in score) wr = score.mate > 0 ? 1 : 0;
  return { score, winrate: wr === null ? null : Math.round(wr * 10_000) / 10_000 };
}

/**
 * 마디의 수가 둔 쪽의 승률을 얼마나 잃었나(0..1, 음수면 엔진이 앞 국면을 낮게 봤던 것) — 앞 국면(최선을 둔다고
 * 본 승률)과 둔 뒤 국면의 차. 둘 중 하나라도 승률이 없으면 null.
 */
export function moveLoss(parent: PositionFacts, child: PositionFacts): number | null {
  if (parent.winrate === undefined || child.winrate === undefined) return null;
  const black = parent.toMove === "black";
  const before = black ? parent.winrate : 1 - parent.winrate;
  const after = black ? child.winrate : 1 - child.winrate;
  return Math.round((before - after) * 1000) / 1000;
}

/** 평가 글 — `+126` · `−M5`(흑 쪽). */
export function scoreText(s: Score | undefined): string {
  if (!s) return "";
  if ("mate" in s) return `${s.mate > 0 ? "+" : "−"}M${Math.abs(s.mate)}`;
  return `${s.cp > 0 ? "+" : s.cp < 0 ? "−" : ""}${Math.abs(s.cp)}`;
}

const LABEL_RE = /^[a-o](1[0-5]|[1-9])$/;

function cleanPosition(raw: unknown): PositionFacts | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Number.isInteger(r.ply) || (r.toMove !== "black" && r.toMove !== "white")) return null;
  const labels = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string" && LABEL_RE.test(x)).slice(0, 225)
      : [];
  const f: PositionFacts = {
    ply: r.ply as number,
    toMove: r.toMove,
    forbidden: labels(r.forbidden),
  };
  if (typeof r.opening === "string" && ABBR.includes(r.opening)) f.opening = r.opening;
  if (Number.isInteger(r.grade) && Math.abs(r.grade as number) <= 5) f.grade = r.grade as number;
  if (typeof r.best === "string" && LABEL_RE.test(r.best)) f.best = r.best;
  if (Array.isArray(r.pv)) f.pv = labels(r.pv).slice(0, 32);
  const s = r.score as Record<string, unknown> | undefined;
  if (s && Number.isInteger(s.cp)) f.score = { cp: s.cp as number };
  else if (s && Number.isInteger(s.mate)) f.score = { mate: s.mate as number };
  if (typeof r.winrate === "number" && r.winrate >= 0 && r.winrate <= 1) f.winrate = r.winrate;
  if (Number.isInteger(r.depth)) f.depth = r.depth as number;
  if (typeof r.error === "string") f.error = r.error.slice(0, 400);
  return f;
}

/** 받은 사실 파일을 검증하며 옮긴다. 형식이 아니면 null. 못 읽는 국면은 버린다. */
export function cleanFacts(raw: unknown): FactsFile | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.format !== FACTS_FORMAT || r.schema !== 1) return null;
  const e = (r.engine ?? {}) as Record<string, unknown>;
  const positions: Record<string, PositionFacts> = {};
  const raws = (r.positions ?? {}) as Record<string, unknown>;
  for (const [key, v] of Object.entries(raws)) {
    const moves = parseKey(key);
    const f = cleanPosition(v);
    if (moves && f && f.ply === moves.length) positions[lineKey(moves)] = f;
  }
  return {
    format: FACTS_FORMAT,
    schema: 1,
    created: typeof r.created === "string" ? r.created.slice(0, 40) : "",
    engine: {
      name: typeof e.name === "string" ? e.name.slice(0, 200) : "",
      depth: Number.isInteger(e.depth) ? (e.depth as number) : 0,
      fromPly: Number.isInteger(e.fromPly) ? (e.fromPly as number) : 3,
    },
    positions,
  };
}

/** 같은 엔진 설정이면 앞 사실을 캐시로 다시 쓴다(뒤의 것이 이긴다). 설정이 다르면 앞 것을 버린다. */
export function sameEngine(a: FactsEngine, b: FactsEngine): boolean {
  return a.name === b.name && a.depth === b.depth && a.fromPly === b.fromPly;
}
