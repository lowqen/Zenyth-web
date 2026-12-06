import { describe, expect, it } from "vitest";
import { fromLabel, type Move } from "../model/move";
import { EMPTY_TABLES } from "../opening/tables";
import { claimOf, factIssues } from "./claims";
import {
  FACTS_FORMAT,
  blackSide,
  cleanFacts,
  lineKey,
  moveLoss,
  parseKey,
  positionsOf,
  scoreText,
  staticFacts,
  type FactsFile,
  type PositionFacts,
} from "./facts";
import type { CurriculumFile, CurriculumNode, Lesson, Text } from "./schema";

const mv = (s: string): Move[] => s.split(" ").map((x) => fromLabel(x)!);

/** 주 변화 `main` 과 갈래들(`[머리 수순, 이어지는 수]`)로 트리. 해설 · 기호는 `notes[수순]`. */
function tree(
  main: string,
  branches: [string, string][] = [],
  notes: Record<string, { comment?: Text; mark?: CurriculumNode["mark"]; role?: "trap" }> = {},
): CurriculumNode {
  const root: CurriculumNode = { move: null, comment: "", children: [] };
  const add = (line: Move[]) => {
    let n = root;
    const seen: Move[] = [];
    for (const m of line) {
      seen.push(m);
      let c = n.children.find((k) => k.move!.x === m.x && k.move!.y === m.y);
      if (!c) {
        const note = notes[lineKey(seen)] ?? {};
        c = { move: m, comment: note.comment ?? "", children: [] };
        if (note.mark) c.mark = note.mark;
        if (note.role) c.role = note.role;
        n.children.push(c);
      }
      n = c;
    }
  };
  add(mv(main));
  for (const [head, tail] of branches) add(mv(`${head} ${tail}`));
  if (notes[""]?.comment) root.comment = notes[""].comment;
  return root;
}

const lesson = (root: CurriculumNode, side: "black" | "white" = "black"): Lesson => ({
  id: "l1",
  title: "t",
  summary: "s",
  quiz: { side },
  root,
});
const file = (l: Lesson): CurriculumFile => ({
  format: "rapfiweb-curriculum",
  schema: 1,
  version: "",
  courses: [{ id: "c1", title: "c", level: "beginner", summary: "", lessons: [l] }],
});

function facts(entries: Record<string, Partial<PositionFacts>>): FactsFile {
  const positions: Record<string, PositionFacts> = {};
  for (const [k, v] of Object.entries(entries)) {
    const ply = k === "" ? 0 : k.split(" ").length;
    positions[k] = { ply, toMove: ply % 2 ? "white" : "black", forbidden: [], ...v };
  }
  return {
    format: FACTS_FORMAT,
    schema: 1,
    created: "",
    engine: { name: "t", depth: 1, fromPly: 3 },
    positions,
  };
}

describe("facts — 열쇠 · 정적 사실", () => {
  it("수순 열쇠는 소문자 좌표를 공백으로 잇고 되읽힌다", () => {
    expect(lineKey(mv("h8 h9 i10"))).toBe("h8 h9 i10");
    expect(parseKey("h8 h9 i10")).toEqual(mv("h8 h9 i10"));
    expect(parseKey("")).toEqual([]);
    expect(parseKey("h8 z99")).toBeNull();
  });

  it("레슨의 모든 국면을 한 번씩 — 갈래가 같은 수순을 지나도 겹치지 않는다", () => {
    const l = lesson(tree("h8 h9 i10 g8", [["h8 h9", "j10"]]));
    const keys = positionsOf([l, l]).map((p) => p.key);
    expect(keys).toEqual(["", "h8", "h8 h9", "h8 h9 i10", "h8 h9 i10 g8", "h8 h9 j10"]);
  });

  it("3수부터 26주형, 4 · 5수는 평가표 등급(표가 비면 없음)", () => {
    expect(staticFacts(mv("h8 h9"), EMPTY_TABLES).opening).toBeUndefined();
    const d4 = staticFacts(mv("h8 h9 i9"), EMPTY_TABLES);
    expect(d4).toMatchObject({ ply: 3, toMove: "white", opening: "D4" });
    expect(d4.grade).toBeUndefined();
  });

  it("엔진 평가(둘 차례 쪽)를 흑 쪽으로 뒤집는다", () => {
    expect(blackSide("black", "120", 0.65)).toEqual({ score: { cp: 120 }, winrate: 0.65 });
    expect(blackSide("white", "120", 0.65)).toEqual({ score: { cp: -120 }, winrate: 0.35 });
    expect(blackSide("white", "+M5", 0.99)).toEqual({ score: { mate: -5 }, winrate: 0 });
    expect(blackSide("black", "-M3", null)).toEqual({ score: { mate: -3 }, winrate: 0 });
    expect(scoreText({ cp: -120 })).toBe("−120");
    expect(scoreText({ mate: 5 })).toBe("+M5");
  });

  it("승률 손실은 둔 쪽의 것이다", () => {
    const p: PositionFacts = { ply: 3, toMove: "white", forbidden: [], winrate: 0.6 };
    // 백이 두어 흑 승률이 0.6 → 0.8: 백이 20%p 잃었다
    expect(moveLoss(p, { ply: 4, toMove: "black", forbidden: [], winrate: 0.8 })).toBe(0.2);
    expect(moveLoss(p, { ply: 4, toMove: "black", forbidden: [] })).toBeNull();
  });

  it("사실 파일 검증 — 형식 · 수순과 수 수가 다른 국면 · 모르는 값을 버린다", () => {
    const f = cleanFacts({
      format: FACTS_FORMAT,
      schema: 1,
      engine: { name: "e", depth: 16, fromPly: 3 },
      positions: {
        "h8 h9 i9": {
          ply: 3,
          toMove: "white",
          opening: "D4",
          forbidden: ["zz", "i8"],
          best: "j10",
        },
        "h8 h9": { ply: 5, toMove: "white", forbidden: [] },
        "H8 H9 I9 J10": { ply: 4, toMove: "black", forbidden: [], winrate: 2 },
      },
    })!;
    expect(Object.keys(f.positions)).toEqual(["h8 h9 i9", "h8 h9 i9 j10"]);
    expect(f.positions["h8 h9 i9"]!.forbidden).toEqual(["i8"]);
    expect(f.positions["h8 h9 i9 j10"]!.winrate).toBeUndefined();
    expect(cleanFacts({ format: "x" })).toBeNull();
  });
});

describe("claims — 해설 글의 형세 주장", () => {
  it.each([
    ["흑승입니다", 5],
    ["이 국면은 **흑 필승**", 5],
    ["흑이 이깁니다", 5],
    ["흑 거의 승", 4],
    ["흑이 매우 유리합니다", 3],
    ["흑 조금 유리", 2],
    ["백이 유리합니다", -2],
    ["백 매우 유리", -3],
    ["두 쪽 모두 동등한 주형", 0],
    ["흑승이 아닙니다. 백이 매우 유리", -3],
    ["흑 승률이 오른다", null],
    ["흑이 좋은 모양을 만든다", null],
  ])("%s → %s", (text, code) => {
    expect(claimOf(text, "ko")).toBe(code);
  });

  it.each([
    ["Black wins.", 5],
    ["This is a black win", 5],
    ["Black is clearly better", 3],
    ["White has the upper hand", -2],
    ["The position is balanced", 0],
    ["Black plays here", null],
  ])("%s → %s", (text, code) => {
    expect(claimOf(text, "en")).toBe(code);
  });
});

describe("claims — 사실과 맞대기", () => {
  const base = "h8 h9 i9";

  it("흑이 금수에 둔 마디는 오류, ?? 갈래면 괜찮다", () => {
    const l = lesson(
      tree(`${base} j10 k11`, [[`${base} j10`, "g7"]], { [`${base} j10 g7`]: { mark: "??" } }),
    );
    const f = facts({
      "": {},
      h8: {},
      "h8 h9": {},
      [base]: {},
      [`${base} j10`]: { forbidden: ["k11", "g7"] },
      [`${base} j10 k11`]: {},
      [`${base} j10 g7`]: {},
    });
    const r = factIssues(file(l), f);
    const errs = r.issues.filter((i) => i.level === "error");
    expect(errs).toHaveLength(1);
    expect(errs[0]!.vars).toEqual({ m: "k11" });
    expect(errs[0]!.path).toEqual([0, 0, 0, 0, 0]);
    expect(r.missing).toBe(0);
  });

  it("좋은 수(학습자의 주 변화)가 크게 잃으면 · 나쁜 수가 최선이면 경고", () => {
    const l = lesson(
      tree(`${base} j10 k11`, [[base, "g10"]], { [`${base} g10`]: { mark: "?" } }),
      "white",
    );
    const f = facts({
      [base]: { winrate: 0.5, best: "g10" },
      // 백(학습자)의 주 변화 j10: 흑 승률 0.5 → 0.9 — 백이 40%p 잃음
      [`${base} j10`]: { winrate: 0.9, best: "k11" },
      [`${base} j10 k11`]: { winrate: 0.9 },
      // ? 를 단 g10 은 엔진의 최선
      [`${base} g10`]: { winrate: 0.49 },
    });
    const warns = factIssues(file(l), f).issues.map((i) => i.text);
    expect(warns).toContain("엔진은 {m} 이(가) 승률을 {p}%p 잃는다고 봅니다(엔진 최선 {best})");
    expect(warns).toContain(
      "나쁜 수로 적었지만 엔진은 {m} 을(를) 최선과 거의 같게 봅니다(손실 {p}%p)",
    );
  });

  it("해설의 형세가 엔진 승률 · 평가표와 다르면 경고, 한/영이 다르면 경고", () => {
    const l = lesson(
      tree(`${base} j10`, [], {
        [base]: { comment: { ko: "**흑 필승** 주형입니다", en: "White is better here" } },
        [`${base} j10`]: { comment: "백 매우 유리" },
      }),
    );
    const f = facts({
      [base]: { winrate: 0.3 },
      [`${base} j10`]: { winrate: 0.45, grade: 3 },
    });
    const r = factIssues(file(l), f);
    const texts = r.issues.map((i) => i.text);
    expect(texts).toContain("한국어 해설은 «{a}», 영어 해설은 «{b}» 라고 합니다");
    expect(texts).toContain("해설은 «{c}» 이지만 엔진은 흑 승률 {p}% 로 봅니다");
    expect(texts).toContain("해설은 «{c}» 이지만 평가표는 «{g}» 입니다");
    expect(r.issues.every((i) => i.level === "warn")).toBe(true);
    // 사실이 없는 마디(빈 판 · 1 · 2수)는 센다
    expect(r.missing).toBe(3);
  });

  it("대시 · 이어 쓴 좌표가 든 해설은 경고, 평가의 빼기표(−)는 아니다", () => {
    const dash = "해설에 대시나 이어 쓴 좌표가 있습니다. 방향과 모양으로 풀어 쓰세요";
    const run = (ko: string, en = "Fine") =>
      factIssues(
        file(lesson(tree(`${base} j10`, [], { [`${base} j10`]: { comment: { ko, en } } }))),
        facts({ [base]: { winrate: 0.5 }, [`${base} j10`]: { winrate: 0.5 } }),
      ).issues.filter((i) => i.text === dash).length;
    expect(run("f10 — 대각선 셋이에요")).toBe(1);
    expect(run("f10-g9-h8 대각선 셋이에요")).toBe(1);
    expect(run("위쪽으로 셋이에요", "a three from g8 - h8")).toBe(1);
    expect(run("평가표 백 거의 승(−4)이에요", "A play-along line")).toBe(0);
  });

  it("사실이 없으면 빈 결과", () => {
    expect(factIssues(file(lesson(tree(base))), null)).toEqual({
      issues: [],
      checked: 0,
      missing: 0,
    });
  });
});
