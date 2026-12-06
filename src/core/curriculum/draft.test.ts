import { describe, expect, it } from "vitest";
import { fromLabel } from "../model/move";
import {
  DRAFT_FORMAT,
  REQUEST_FORMAT,
  applyDraft,
  cleanDraft,
  cleanRequest,
  diffCurriculum,
  nodeChanges,
  type JosekiDraft,
} from "./draft";
import type { Course, CurriculumFile, CurriculumNode, Lesson } from "./schema";

/** 주 변화 하나의 트리 — 해설은 수마다 `c<수>`. */
function line(text: string, comments: Record<number, string> = {}): CurriculumNode {
  const moves = text.split(" ").map((x) => fromLabel(x)!);
  let node: CurriculumNode | null = null;
  for (let i = moves.length - 1; i >= 0; i--)
    node = { move: moves[i]!, comment: comments[i + 1] ?? "", children: node ? [node] : [] };
  return { move: null, comment: comments[0] ?? "", children: node ? [node] : [] };
}
const lesson = (id: string, root = line("h8 h9 i9")): Lesson => ({
  id,
  title: { ko: id, en: id },
  summary: "",
  quiz: { side: "black" },
  root,
});
const course = (id: string, lessons: Lesson[], extra: Partial<Course> = {}): Course => ({
  id,
  title: { ko: id, en: id },
  level: "beginner",
  summary: "",
  lessons,
  ...extra,
});
const file = (courses: Course[]): CurriculumFile => ({
  format: "rapfiweb-curriculum",
  schema: 1,
  version: "2026.12.01",
  courses,
});
const draft = (courses: Course[]): JosekiDraft => ({
  format: DRAFT_FORMAT,
  schema: 1,
  id: "d1",
  title: "d",
  created: "2026-12-05",
  status: "draft",
  courses,
});

describe("요청 · 초안 검증", () => {
  it("요청 — 모르는 값을 버리고 형식이 아니면 null", () => {
    expect(
      cleanRequest({
        format: REQUEST_FORMAT,
        schema: 1,
        id: "d4-winning",
        kind: "winning",
        opening: "D4",
        level: "expert",
        moves: "h8 h9 i9",
      }),
    ).toEqual({
      format: REQUEST_FORMAT,
      schema: 1,
      id: "d4-winning",
      kind: "winning",
      opening: "D4",
      moves: "h8 h9 i9",
    });
    expect(cleanRequest({ format: REQUEST_FORMAT, schema: 1, id: "Bad Id" })).toBeNull();
  });

  it("초안 — 코스는 배포 파일 규칙, 버린 것은 problems", () => {
    const r = cleanDraft({
      format: DRAFT_FORMAT,
      schema: 1,
      id: "d4-winning-1",
      status: "weird",
      courses: [
        course("c1", [
          lesson("l1"),
          { ...lesson("l2"), quiz: { side: "white" }, root: line("h8") },
        ]),
      ],
    })!;
    expect(r.draft.status).toBe("draft");
    expect(r.draft.title).toBe("d4-winning-1");
    expect(r.draft.courses[0]!.lessons.map((l) => l.id)).toEqual(["l1"]);
    expect(r.problems.some((p) => p.includes("l2"))).toBe(true);
    expect(cleanDraft({ format: "rapfiweb-curriculum" })).toBeNull();
  });
});

describe("applyDraft", () => {
  const base = file([course("c1", [lesson("a"), lesson("b")]), course("c2", [lesson("x")])]);

  it("같은 코스는 정보를 바꾸고 레슨은 id 로 바꾸거나 붙인다 — 초안에 없는 레슨은 남는다", () => {
    const next = applyDraft(
      base,
      draft([course("c1", [lesson("b", line("h8 h9 i10")), lesson("c")], { kind: "winning" })]),
    );
    const c1 = next.courses[0]!;
    expect(c1.kind).toBe("winning");
    expect(c1.lessons.map((l) => l.id)).toEqual(["a", "b", "c"]);
    expect(c1.lessons[1]!.root.children[0]!.children[0]!.children[0]!.move).toEqual(
      fromLabel("i10"),
    );
    expect(next.courses[1]).toBe(base.courses[1]);
  });

  it("초안에 갱신일이 없으면 배포본 코스의 갱신일을 둔다", () => {
    const dated = file([course("c1", [lesson("a")], { updated: "2026-12-01" })]);
    const next = applyDraft(dated, draft([course("c1", [lesson("a")])]));
    expect(next.courses[0]!.updated).toBe("2026-12-01");
  });

  it("새 코스는 뒤에, 다른 코스에 있던 같은 id 레슨은 초안 쪽으로 옮긴다", () => {
    const next = applyDraft(base, draft([course("c3", [lesson("x")])]));
    expect(next.courses.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(next.courses[1]!.lessons).toEqual([]);
    expect(next.courses[2]!.lessons.map((l) => l.id)).toEqual(["x"]);
  });
});

describe("diffCurriculum · nodeChanges", () => {
  it("코스 · 레슨의 더함 · 바뀜 · 사라짐과 마디 차이", () => {
    const before = file([course("c1", [lesson("a", line("h8 h9 i9", { 3: "old" })), lesson("b")])]);
    const after = file([
      course("c1", [lesson("a", line("h8 h9 i9 j10", { 3: "new" }))], { level: "advanced" }),
      course("c2", [lesson("n")]),
    ]);
    expect(diffCurriculum(before, after)).toEqual([
      { kind: "course-changed", course: "c1", fields: ["level"] },
      {
        kind: "lesson-changed",
        course: "c1",
        lesson: "a",
        fields: [],
        nodes: { added: 1, removed: 0, text: 1, marks: 0 },
      },
      { kind: "course-added", course: "c2" },
      { kind: "lesson-added", course: "c2", lesson: "n", nodes: 3 },
      { kind: "lesson-removed", course: "c1", lesson: "b" },
    ]);
  });

  it("마디 차이는 수순 열쇠로 — 기호만 바뀐 것과 지워진 갈래", () => {
    const a = lesson("a", line("h8 h9 i9 j10"));
    const b = lesson("a", line("h8 h9 i9"));
    b.root.children[0]!.children[0]!.mark = "!";
    const r = nodeChanges(a, b);
    expect([...r.changes]).toEqual([["h8 h9", "mark"]]);
    expect(r.removed).toEqual(["h8 h9 i9 j10"]);
  });
});
