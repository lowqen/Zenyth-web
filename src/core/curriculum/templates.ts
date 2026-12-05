import { addLine, emptyNode } from "../joseki/tree";
import type { Move } from "../model/move";
import { ABBR, KOREAN, ROMAJI } from "../opening/opening26";
import { addLesson, courseIds, lessonIds, slug, uniqueId } from "./edit";
import type { Course, CourseKind, CurriculumFile, CurriculumNode, Level } from "./schema";

/**
 * 유형 템플릿 — 스튜디오의 «새 오프닝» 마법사(정석 확장 P2)와 해설 편집기의 단락 칩이 쓴다.
 *
 * 단락 머리는 **커리큘럼의 내용**이라(학습자가 읽는 글) 화면 사전(`i18n`)이 아니라 여기 두 언어로 둔다. 새 레슨의
 * 첫 해설에는 한국어 뼈대만 넣는다 — 영어 칸을 머리만으로 채우면 검사의 «영어 없음»이 조용해지기 때문이다.
 */

export interface Heading {
  ko: string;
  en: string;
}

export interface KindTemplate {
  /** 마법사가 처음 고르는 수준 · 학습자 색. */
  level: Level;
  side: "black" | "white";
  /** 첫 해설의 단락 머리(차례대로). */
  sections: readonly Heading[];
  /** 마법사가 붙이는 첫 레슨 이름. */
  lesson: Heading;
}

export const TEMPLATES: Readonly<Record<CourseKind, KindTemplate>> = {
  guide: {
    level: "beginner",
    side: "black",
    sections: [
      { ko: "목표", en: "Goal" },
      { ko: "규칙 포인트", en: "Rule points" },
      { ko: "따라 두기", en: "Play along" },
      { ko: "확인", en: "Check" },
    ],
    lesson: { ko: "따라 두기", en: "Play along" },
  },
  winning: {
    level: "intermediate",
    side: "black",
    sections: [
      { ko: "결론", en: "Verdict" },
      { ko: "흑의 승리 계획", en: "Black's winning plan" },
      { ko: "핵심 수순", en: "Key line" },
      { ko: "백의 저항", en: "White's resistance" },
      { ko: "흔한 실수", en: "Common mistakes" },
      { ko: "정리", en: "Summary" },
    ],
    lesson: { ko: "주 변화", en: "Main line" },
  },
  balanced: {
    level: "intermediate",
    side: "black",
    sections: [
      { ko: "균형인 이유", en: "Why it is balanced" },
      { ko: "흑의 계획", en: "Black's plan" },
      { ko: "백의 계획", en: "White's plan" },
      { ko: "대표 갈래", en: "Main branches" },
      { ko: "형세 판단", en: "Judging the position" },
    ],
    lesson: { ko: "대표 수순", en: "Representative line" },
  },
  trap: {
    level: "advanced",
    side: "black",
    sections: [
      { ko: "함정의 모양", en: "The trap" },
      { ko: "걸려드는 수", en: "The tempting move" },
      { ko: "응징 수순", en: "The punishment" },
      { ko: "피하는 법", en: "How to avoid it" },
    ],
    lesson: { ko: "함정의 모양", en: "The trap" },
  },
  defense: {
    level: "advanced",
    side: "white",
    sections: [
      { ko: "백의 목표", en: "White's goal" },
      { ko: "핵심 방어 수", en: "Key defensive moves" },
      { ko: "흑의 위협", en: "Black's threats" },
      { ko: "버티는 수순", en: "Holding line" },
    ],
    lesson: { ko: "첫 수비", en: "First defense" },
  },
  free: {
    level: "beginner",
    side: "black",
    sections: [
      { ko: "개요", en: "Overview" },
      { ko: "핵심", en: "Key points" },
      { ko: "정리", en: "Summary" },
    ],
    lesson: { ko: "레슨 1", en: "Lesson 1" },
  },
};

/** 유형 이름 — 코스 제목의 처음 값에 쓴다(내용이라 두 언어). 화면의 이름은 `catalogText.KIND_LABEL`. */
export const KIND_NAME: Readonly<Record<CourseKind, Heading>> = {
  guide: { ko: "초보 가이드", en: "Beginner guide" },
  winning: { ko: "필승 주형", en: "Winning line" },
  balanced: { ko: "동등 주형", en: "Balanced line" },
  trap: { ko: "함정과 응징", en: "Traps and punishment" },
  defense: { ko: "백 방어", en: "White defense" },
  free: { ko: "자유 주제", en: "Other topics" },
};

/** 단락 머리 한 줄(마크다운 굵게). */
export const headingLine = (h: string) => `**${h}**`;

/** 첫 해설 뼈대 — 단락 머리마다 빈 줄 하나. `memo` 는 첫 단락 아래에 넣는다(마법사의 «핵심 아이디어»). */
export function skeleton(kind: CourseKind, lang: "ko" | "en", memo = ""): string {
  const parts = TEMPLATES[kind].sections.map((s) => headingLine(s[lang]));
  const body = memo.trim();
  return parts.map((h, i) => (i === 0 && body ? `${h}\n${body}` : `${h}\n`)).join("\n\n") + "\n";
}

/** 코스 제목의 처음 값 — «화월 필승 주형» · «Kagetsu Winning line». 주형이 없으면 유형 이름만. */
export function suggestTitle(kind: CourseKind, opening: string | null): Heading {
  const i = opening ? ABBR.indexOf(opening) : -1;
  const k = KIND_NAME[kind];
  return i < 0 ? k : { ko: `${KOREAN[i]} ${k.ko}`, en: `${ROMAJI[i]}, ${k.en}` };
}

export interface OpeningDraft {
  kind: CourseKind;
  /** 26주형 약호, 주형 없이 빈 판에서 시작하면 null. */
  opening: string | null;
  level: Level;
  side: "black" | "white";
  /** 주 변화 — 첫 세 수(주형)부터. */
  moves: readonly Move[];
  /** 새 코스를 만들면 그 제목, 있는 코스에 넣으면 그 id. */
  course: { title: Heading } | { id: string };
  lessonTitle: Heading;
  memo: string;
}

/** 수순 하나로 된 레슨 뿌리. 첫 해설은 템플릿 뼈대(한국어). */
export function lineRoot(moves: readonly Move[], comment: string): CurriculumNode {
  const root: CurriculumNode = { ...(emptyNode() as CurriculumNode), comment };
  return addLine<CurriculumNode>(root, moves).root;
}

const textOrKo = (h: Heading) => (h.en.trim() ? { ko: h.ko, en: h.en } : h.ko);

/**
 * 마법사의 결과를 커리큘럼에 — 새 코스(유형 · 주형 · 관점 · 수준을 적어서) 또는 있는 코스 끝에 레슨 하나. id 는
 * 주형과 유형에서(`d4-winning`, `d4-winning-1`), 겹치면 `-2` …
 */
export function createOpening(
  f: CurriculumFile,
  d: OpeningDraft,
): { file: CurriculumFile; courseId: string; lessonId: string } {
  let file = f;
  let courseId: string;
  if ("id" in d.course) {
    courseId = d.course.id;
  } else {
    courseId = uniqueId(slug(`${d.opening ?? "free"}-${d.kind}`, "course"), courseIds(f));
    const course: Course = {
      id: courseId,
      title: textOrKo(d.course.title),
      level: d.level,
      kind: d.kind,
      summary: "",
      lessons: [],
    };
    if (d.opening) course.openings = [d.opening];
    course.side = d.side;
    file = { ...f, courses: [...f.courses, course] };
  }
  const n = file.courses.find((c) => c.id === courseId)?.lessons.length ?? 0;
  const lessonId = uniqueId(`${courseId}-${n + 1}`.slice(0, 64), lessonIds(file));
  const r = addLesson(file, courseId, {
    id: lessonId,
    title: textOrKo(d.lessonTitle),
    summary: "",
    quiz: { side: d.side },
    root: lineRoot(d.moves, skeleton(d.kind, "ko", d.memo)),
  });
  return { file: r.file, courseId, lessonId: r.id };
}
