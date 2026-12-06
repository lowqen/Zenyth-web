import { describe, expect, it } from "vitest";
import { label } from "../model/move";
import { SPEC_FORMAT, buildDraft, type DraftSpec } from "./spec";
import type { CurriculumNode } from "./schema";

const spec = (over: Partial<DraftSpec> = {}): DraftSpec => ({
  format: SPEC_FORMAT,
  id: "d4-test",
  title: "화월 시험",
  course: {
    id: "d4-test",
    title: { ko: "화월", en: "Kagetsu" },
    summary: { ko: "요약", en: "Summary" },
    level: "intermediate",
    kind: "winning",
    openings: ["D4"],
    side: "black",
  },
  lessons: [
    {
      id: "d4-test-1",
      title: { ko: "주 변화", en: "Main line" },
      summary: { ko: "요약", en: "Summary" },
      side: "black",
      lines: ["h8 h9 g9 g8 g7", "h8 h9 g9 g8 i9", "h8 h9 g9 i9"],
      nodes: {
        "": { ko: "뿌리", en: "Root" },
        "h8 h9 g9": { ko: "**화월(D4)**", en: "**Kagetsu (D4)**" },
        "h8 h9 g9 g8 i9": { ko: "나쁜 수", en: "Bad", mark: "?" },
        "h8 h9 g9 i9": { ko: "한국어만", role: "trap" },
      },
    },
  ],
  ...over,
});

const keys = (n: CurriculumNode): string[] => n.children.map((c) => label(c.move!).toLowerCase());

describe("buildDraft", () => {
  it("첫 줄이 주 변화, 뒤 줄은 갈래 — 해설 · 기호 · 쓰임은 열쇠의 마디에", () => {
    const { draft, problems } = buildDraft(spec(), "2026-12-06");
    expect(problems).toEqual([]);
    const l = draft!.courses[0]!.lessons[0]!;
    expect(draft!.status).toBe("draft");
    expect(draft!.author).toBe("claude");
    expect(draft!.created).toBe("2026-12-06");
    expect(l.root.comment).toEqual({ ko: "뿌리", en: "Root" });
    const g9 = l.root.children[0]!.children[0]!.children[0]!;
    expect(g9.comment).toEqual({ ko: "**화월(D4)**", en: "**Kagetsu (D4)**" });
    expect(keys(g9)).toEqual(["g8", "i9"]);
    expect(keys(g9.children[0]!)).toEqual(["g7", "i9"]);
    expect(g9.children[0]!.children[1]!.mark).toBe("?");
    // 영어가 없으면 한국어 글 하나 — 검사가 «영어 없음»으로 짚는다.
    expect(g9.children[1]!.comment).toBe("한국어만");
    expect(g9.children[1]!.role).toBe("trap");
    expect(g9.children[0]!.children[0]!.comment).toBe("");
  });

  it("없는 마디 열쇠 · 읽을 수 없는 수순 · 겹친 수를 짚는다", () => {
    const s = spec();
    s.lessons[0]!.lines.push("h8 h9 h8", "zz9");
    s.lessons[0]!.nodes!["h8 h9 j10"] = { ko: "없는 마디" };
    const { problems } = buildDraft(s, "2026-12-06");
    expect(problems.some((p) => p.includes("3수째 H8"))).toBe(true);
    expect(problems.some((p) => p.includes("«zz9»"))).toBe(true);
    expect(problems.some((p) => p.includes("«h8 h9 j10»"))).toBe(true);
  });

  it("형식이 다르면 초안을 만들지 않는다", () => {
    const { draft } = buildDraft({ ...spec(), format: "x" as typeof SPEC_FORMAT }, "2026-12-06");
    expect(draft).toBeNull();
  });
});
