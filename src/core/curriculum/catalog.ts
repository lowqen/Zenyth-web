import { ABBR, NONSTD, classify } from "../opening/opening26";
import {
  KINDS,
  LEVELS,
  learnerMoves,
  mainLine,
  textOf,
  type Course,
  type CourseKind,
  type Level,
} from "./schema";

/**
 * 정석 홈의 목록 계산 — 학습 경로(수준별) · 주형 도감(26주형) · 전체 코스(걸러 보기)가 함께 쓴다. 순수 함수만.
 *
 * 코스의 선택 필드(`kind` · `openings` · `side`)가 비어 있어도 홈이 무너지지 않게, 비면 **레슨에서 미룬다**:
 * 주형은 레슨 주 변화의 첫 세 수를 분류기(`opening26.classify`)로, 관점은 레슨의 학습자 색 다수로.
 */

/** 코스가 다루는 26주형 — 적힌 것이 먼저, 없으면 레슨 주 변화에서 가린 것(주형 차례). */
export function courseOpenings(c: Course): string[] {
  return c.openings ?? lessonOpenings(c);
}

/** 레슨 주 변화의 첫 세 수로 가린 주형(적힌 `openings` 는 보지 않는다) — 스튜디오의 «자동» 표시. */
export function lessonOpenings(c: Course): string[] {
  const seen = new Set<number>();
  for (const l of c.lessons) {
    const i = classify(mainLine(l.root));
    if (i !== NONSTD) seen.add(i);
  }
  return [...seen].sort((a, b) => a - b).map((i) => ABBR[i]!);
}

/** 코스의 관점 — 적힌 것, 없으면 레슨 학습자 색의 다수(같으면 흑). */
export function courseSide(c: Course): "black" | "white" {
  if (c.side) return c.side;
  const white = c.lessons.filter((l) => l.quiz.side === "white").length;
  return white * 2 > c.lessons.length ? "white" : "black";
}

export interface CourseStats {
  lessons: number;
  /** 학습 모드에서 맞혀야 하는 수(주 변화의 학습자 수)의 합 — 체스닷컴의 «도전». */
  challenges: number;
  /** 예상 시간(분) — 레슨마다 2분 + 도전마다 30초, 올림. 어림이라 화면은 «약»을 붙인다. */
  minutes: number;
}

export function courseStats(c: Course): CourseStats {
  const challenges = c.lessons.reduce((n, l) => n + learnerMoves(l.root, l.quiz.side), 0);
  const lessons = c.lessons.length;
  return { lessons, challenges, minutes: Math.max(1, Math.ceil(lessons * 2 + challenges * 0.5)) };
}

/** 이 진도에서 끝낸 레슨 수. */
export function doneCount(c: Course, progress: Readonly<Record<string, unknown>>): number {
  return c.lessons.filter((l) => progress[l.id]).length;
}

/** 수준별로 — 각 수준 안은 파일 차례(스튜디오의 «위로 · 아래로»가 정한 학습 차례). */
export function byLevel(courses: readonly Course[]): Record<Level, Course[]> {
  const out = { beginner: [], intermediate: [], advanced: [] } as Record<Level, Course[]>;
  for (const c of courses) out[c.level].push(c);
  return out;
}

/**
 * «이어서 학습» — 시작했지만 끝내지 않은 코스 가운데 학습 경로에서 가장 앞의 것. 없으면 null
 * (처음 온 사람에게는 이 칸이 없다).
 */
export function continueCourse(
  courses: readonly Course[],
  progress: Readonly<Record<string, unknown>>,
): Course | null {
  const levels = byLevel(courses);
  for (const lv of LEVELS)
    for (const c of levels[lv]) {
      const d = doneCount(c, progress);
      if (d > 0 && d < c.lessons.length) return c;
    }
  return null;
}

/** 주형마다 코스 수 — 26칸(`ABBR` 차례). */
export function openingCounts(courses: readonly Course[]): number[] {
  const out = new Array<number>(ABBR.length).fill(0);
  for (const c of courses)
    for (const o of courseOpenings(c)) {
      const i = ABBR.indexOf(o);
      if (i >= 0) out[i]!++;
    }
  return out;
}

export interface CourseFilter {
  query?: string;
  level?: Level | null;
  kind?: CourseKind | null;
  opening?: string | null;
  side?: "black" | "white" | null;
}

/** 걸러 보기 — 찾는 말은 두 언어의 제목 · 요약과 레슨 제목에서(대소문자 무시). 차례는 그대로. */
export function filterCourses(courses: readonly Course[], f: CourseFilter): Course[] {
  const q = (f.query ?? "").trim().toLowerCase();
  return courses.filter((c) => {
    if (f.level && c.level !== f.level) return false;
    if (f.kind && c.kind !== f.kind) return false;
    if (f.side && courseSide(c) !== f.side) return false;
    if (f.opening && !courseOpenings(c).includes(f.opening)) return false;
    if (!q) return true;
    const texts = [c.title, c.summary, ...c.lessons.map((l) => l.title)].flatMap((x) => [
      textOf(x, "ko"),
      textOf(x, "en"),
    ]);
    return texts.some((s) => s.toLowerCase().includes(q));
  });
}

/** 걸러 보기 칩에 올릴 유형 — 실린 코스에 있는 것만(`KINDS` 차례). */
export function kindsIn(courses: readonly Course[]): CourseKind[] {
  const have = new Set(courses.map((c) => c.kind).filter((k): k is CourseKind => !!k));
  return KINDS.filter((k) => have.has(k));
}

/** 관련 코스 — 같은 주형을 다루는 것이 먼저, 그다음 같은 수준. 자기 자신은 빼고 `max` 개까지. */
export function relatedCourses(courses: readonly Course[], c: Course, max = 3): Course[] {
  const mine = new Set(courseOpenings(c));
  const score = (x: Course) =>
    (courseOpenings(x).some((o) => mine.has(o)) ? 2 : 0) + (x.level === c.level ? 1 : 0);
  return courses
    .filter((x) => x.id !== c.id && score(x) > 0)
    .map((x, i) => ({ x, s: score(x), i }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .map((e) => e.x);
}
