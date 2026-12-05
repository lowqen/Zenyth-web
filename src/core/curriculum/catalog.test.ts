import { describe, expect, it } from "vitest";
import { representative } from "../opening/opening26";
import { move, type Move } from "../model/move";
import {
  byLevel,
  continueCourse,
  courseOpenings,
  courseSide,
  courseStats,
  filterCourses,
  kindsIn,
  openingCounts,
  relatedCourses,
} from "./catalog";
import { formatCurriculum } from "./format";
import { cleanCurriculum, CURRICULUM_FORMAT, type Course, type CurriculumNode } from "./schema";

/** 수순 하나로 된 마디 사슬. */
function line(moves: readonly Move[]): CurriculumNode {
  const root: CurriculumNode = { move: null, comment: "", children: [] };
  let n = root;
  for (const m of moves) {
    const c: CurriculumNode = { move: m, comment: "", children: [] };
    n.children.push(c);
    n = c;
  }
  return root;
}

const D4 = 3; // 화월
const I2 = 14;

function course(
  id: string,
  over: Partial<Course> = {},
  moves: Move[] = representative(D4),
): Course {
  return {
    id,
    title: { ko: `코스 ${id}`, en: `Course ${id}` },
    level: "beginner",
    summary: "",
    lessons: [
      { id: `${id}-1`, title: "레슨", summary: "", quiz: { side: "black" }, root: line(moves) },
    ],
    ...over,
  };
}

describe("정석 홈 목록(core/curriculum/catalog.ts)", () => {
  it("주형 — 적힌 것이 먼저, 없으면 레슨 주 변화의 첫 세 수에서", () => {
    expect(courseOpenings(course("a"))).toEqual(["D4"]);
    expect(courseOpenings(course("b", { openings: ["I2", "D1"] }))).toEqual(["I2", "D1"]);
    expect(courseOpenings(course("c", {}, [move(7, 7)]))).toEqual([]);
  });

  it("관점 — 적힌 것, 없으면 레슨 학습자 색 다수", () => {
    const c = course("a");
    expect(courseSide(c)).toBe("black");
    c.lessons[0]!.quiz.side = "white";
    expect(courseSide(c)).toBe("white");
    expect(courseSide({ ...c, side: "black" })).toBe("black");
  });

  it("도전 = 학습자 수의 합, 예상 시간은 레슨 2분 + 도전 30초", () => {
    // 흑 학습자, 3수 → 흑의 수 2개(1수 · 3수)
    expect(courseStats(course("a"))).toEqual({ lessons: 1, challenges: 2, minutes: 3 });
  });

  it("수준별 · 이어서 학습 · 주형 칸 수", () => {
    const a = course("a");
    const b = course("b", { level: "advanced" }, representative(I2));
    const c = course("c", { level: "intermediate" });
    c.lessons.push({ ...c.lessons[0]!, id: "c-2" });
    const all = [a, b, c];
    expect(byLevel(all).advanced).toEqual([b]);
    expect(continueCourse(all, {})).toBeNull();
    expect(continueCourse(all, { "a-1": 1 })).toBeNull(); // 끝낸 코스는 이어서가 아니다
    expect(continueCourse(all, { "a-1": 1, "c-1": 1 })?.id).toBe("c");
    const n = openingCounts(all);
    expect(n[D4]).toBe(2);
    expect(n[I2]).toBe(1);
    expect(n.reduce((s, x) => s + x, 0)).toBe(3);
  });

  it("걸러 보기 · 유형 칩 · 관련 코스", () => {
    const a = course("a", { kind: "winning" });
    const b = course("b", { kind: "guide", level: "advanced" }, representative(I2));
    const c = course("c", { title: { ko: "화월 함정", en: "Kagetsu traps" }, kind: "trap" });
    const all = [a, b, c];
    expect(filterCourses(all, { level: "advanced" })).toEqual([b]);
    expect(filterCourses(all, { opening: "D4" }).map((x) => x.id)).toEqual(["a", "c"]);
    expect(filterCourses(all, { query: "KAGETSU" })).toEqual([c]);
    expect(filterCourses(all, { query: "함정", kind: "winning" })).toEqual([]);
    expect(filterCourses(all, { side: "white" })).toEqual([]);
    expect(kindsIn(all)).toEqual(["guide", "winning", "trap"]);
    expect(relatedCourses(all, a).map((x) => x.id)).toEqual(["c"]);
  });
});

describe("코스 선택 필드(schema 1 그대로)", () => {
  const raw = (extra: Record<string, unknown>) => ({
    format: CURRICULUM_FORMAT,
    schema: 1,
    version: "v",
    courses: [{ ...course("a"), ...extra }],
  });

  it("맞는 값은 남기고, 틀린 값은 버리며 까닭을 남긴다", () => {
    const ok = cleanCurriculum(
      raw({ kind: "balanced", openings: ["I2", "D4", "D4"], side: "white", updated: "2026-12-05" }),
    )!;
    const c = ok.file.courses[0]!;
    expect(c.kind).toBe("balanced");
    expect(c.openings).toEqual(["D4", "I2"]);
    expect(c.side).toBe("white");
    expect(c.updated).toBe("2026-12-05");

    const bad = cleanCurriculum(
      raw({ kind: "x", openings: ["Z9"], side: "red", updated: "어제" }),
    )!;
    const d = bad.file.courses[0]!;
    expect(d.kind).toBeUndefined();
    expect(d.openings).toEqual([]);
    expect(d.side).toBeUndefined();
    expect(d.updated).toBeUndefined();
    expect(bad.problems.length).toBe(2);
  });

  it("없으면 열쇠도 없다 — 옛 파일은 같은 바이트로 다시 쓰인다", () => {
    const c = cleanCurriculum(raw({}))!.file.courses[0]!;
    expect(Object.keys(c)).toEqual(["id", "title", "level", "summary", "lessons"]);
  });

  it("배포 글꼴 — 주형은 한 줄, 열쇠는 수준 다음", () => {
    const out = formatCurriculum({
      summary: "",
      openings: ["D4", "I2"],
      kind: "trap",
      level: "beginner",
    });
    expect(out).toBe(
      '{\n  "level": "beginner",\n  "kind": "trap",\n  "openings": ["D4", "I2"],\n  "summary": ""\n}\n',
    );
  });
});
