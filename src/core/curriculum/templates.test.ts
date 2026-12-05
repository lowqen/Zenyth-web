import { describe, expect, it } from "vitest";
import { representative } from "../opening/opening26";
import { move } from "../model/move";
import { auditCurriculum, errorsOf } from "./audit";
import { emptyFile, isoDay, stampUpdated } from "./edit";
import { mainLine, learnerMoves, textOf, type CurriculumFile } from "./schema";
import { createOpening, skeleton, suggestTitle, TEMPLATES } from "./templates";
import { KINDS } from "./schema";

const D4 = 3;

describe("유형 템플릿(core/curriculum/templates.ts)", () => {
  it("유형마다 단락이 있고, 백 방어만 백이 학습자", () => {
    for (const k of KINDS) expect(TEMPLATES[k].sections.length).toBeGreaterThanOrEqual(3);
    expect(KINDS.filter((k) => TEMPLATES[k].side === "white")).toEqual(["defense"]);
  });

  it("뼈대 — 굵은 단락 머리, 메모는 첫 단락 아래", () => {
    expect(skeleton("free", "ko")).toBe("**개요**\n\n\n**핵심**\n\n\n**정리**\n\n");
    const s = skeleton("winning", "ko", "흑은 3수로 ...");
    expect(s.startsWith("**결론**\n흑은 3수로 ...\n\n**흑의 승리 계획**")).toBe(true);
    expect(skeleton("free", "en").startsWith("**Overview**")).toBe(true);
  });

  it("코스 제목 처음 값", () => {
    expect(suggestTitle("winning", "D4")).toEqual({
      ko: "화월 필승 주형",
      en: "Kagetsu, Winning line",
    });
    expect(suggestTitle("guide", null).ko).toBe("초보 가이드");
  });

  it("마법사 결과 — 새 코스(유형 · 주형 · 관점 · 수준) + 템플릿 해설 레슨", () => {
    const moves = [...representative(D4), move(6, 8)];
    const r = createOpening(emptyFile(), {
      kind: "winning",
      opening: "D4",
      level: "intermediate",
      side: "black",
      moves,
      course: { title: { ko: "화월 필승 주형", en: "" } },
      lessonTitle: { ko: "주 변화", en: "Main line" },
      memo: "메모",
    });
    expect(r.courseId).toBe("d4-winning");
    expect(r.lessonId).toBe("d4-winning-1");
    const c = r.file.courses[0]!;
    expect(c).toMatchObject({
      kind: "winning",
      openings: ["D4"],
      side: "black",
      level: "intermediate",
    });
    const l = c.lessons[0]!;
    expect(mainLine(l.root)).toEqual(moves);
    expect(learnerMoves(l.root, "black")).toBe(2);
    expect(textOf(l.root.comment, "ko")).toContain("**결론**\n메모");
    expect(l.title).toEqual({ ko: "주 변화", en: "Main line" });
    // 영어 해설은 비워 둔다 — 검사가 «영어 없음»으로 짚게.
    expect(errorsOf(auditCurriculum(r.file, null)).some((i) => i.text.includes("영어"))).toBe(true);

    // 같은 코스에 또 — 있는 코스 끝에 두 번째 레슨.
    const r2 = createOpening(r.file, {
      kind: "winning",
      opening: "D4",
      level: "intermediate",
      side: "black",
      moves,
      course: { id: "d4-winning" },
      lessonTitle: { ko: "백의 저항", en: "" },
      memo: "",
    });
    expect(r2.lessonId).toBe("d4-winning-2");
    expect(r2.file.courses).toHaveLength(1);
    expect(r2.file.courses[0]!.lessons.map((l) => l.id)).toEqual(["d4-winning-1", "d4-winning-2"]);
  });
});

describe("갱신일(stampUpdated)", () => {
  const base = (): CurriculumFile =>
    createOpening(emptyFile(), {
      kind: "free",
      opening: null,
      level: "beginner",
      side: "black",
      moves: [move(7, 7)],
      course: { title: { ko: "코스", en: "Course" } },
      lessonTitle: { ko: "레슨", en: "Lesson" },
      memo: "",
    }).file;

  it("바뀐 · 새 코스에만, 같은 내용이면 그대로", () => {
    const pub = base();
    expect(stampUpdated(pub, pub, "2026-12-05")).toBe(pub);
    const fresh = stampUpdated(pub, null, "2026-12-05");
    expect(fresh.courses[0]!.updated).toBe("2026-12-05");
    const edited = { ...pub, courses: [{ ...pub.courses[0]!, summary: "새 설명" }] };
    expect(stampUpdated(edited, pub, "2026-12-06").courses[0]!.updated).toBe("2026-12-06");
    // 날짜만 다른 것은 바뀐 것이 아니다.
    const dated = { ...pub, courses: [{ ...pub.courses[0]!, updated: "2026-01-01" }] };
    expect(stampUpdated(dated, pub, "2026-12-06")).toBe(dated);
  });

  it("isoDay 는 지역 날짜 YYYY-MM-DD", () => {
    expect(isoDay(new Date(2026, 0, 2))).toBe("2026-01-02");
  });
});
