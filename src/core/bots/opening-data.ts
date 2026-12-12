import { fromLabel, inBoard, moveKey, type Move } from "../model/move";

/**
 * 봇 오프닝 지식의 재료 두 가지를 저장소의 원본에서 뽑는 순수 함수(docs/봇-대국-설계.md §3.3). 결과는
 * `scripts/bots-opening-data.ts` 가 `content/bots/` 에 JSON 으로 쓰고, 시험(`b4.test.ts`)이 원본과 같은지 본다 —
 * 원본을 고치면 그 스크립트를 다시 돌린다.
 *
 *   공식 정석   `public/joseki/curriculum.json`(배포 커리큘럼) → `joseki-book.json`
 *   5수 유불리  `src/core/opening/data/opening_evals.txt`      → `five-table.json`
 *
 * 앱과 아레나(Node)가 같은 값을 쓰도록 정적 JSON 으로 싣는다 — 앱의 표 로더(`data/opening-tables.ts`)는 늦게 받는
 * 조각이라 봇이 그걸 기다리면 같은 국면에서 수가 갈릴 수 있다.
 */

/** 정석 수순으로 치지 않는 기호 — 그 수 앞에서 수순을 끊는다(함정 · 응징 레슨의 실수 수). */
const BAD_MARKS = new Set(["?", "??", "?!"]);

interface RawNode {
  move?: { x: number; y: number } | null;
  mark?: string;
  children?: RawNode[];
}

/**
 * 커리큘럼의 모든 레슨 나무에서 «둘 만한 수»만 이은 수순들(칸 번호 `y·15 + x`). 나쁜 기호가 붙은 수에서 끊고,
 * 두 수 미만이거나 다른 수순의 앞부분인 것은 뺀다. 순서는 정렬해 늘 같다.
 */
export function josekiLinesFrom(curriculum: unknown, size = 15): number[][] {
  const lines = new Set<string>();
  const walk = (n: RawNode, path: number[]) => {
    let p = path;
    if (n.move) {
      if (!inBoard(n.move, size) || (n.mark && BAD_MARKS.has(n.mark))) {
        if (path.length >= 2) lines.add(path.join(","));
        return;
      }
      p = [...path, moveKey(n.move, size)];
    }
    const kids = n.children ?? [];
    if (kids.length === 0) {
      if (p.length >= 2) lines.add(p.join(","));
      return;
    }
    for (const c of kids) walk(c, p);
  };
  const c = curriculum as { courses?: { lessons?: { root?: RawNode }[] }[] };
  for (const course of c.courses ?? [])
    for (const lesson of course.lessons ?? []) if (lesson.root) walk(lesson.root, []);
  const all = [...lines].sort();
  // 다른 수순의 앞부분은 뺀다(같은 나무의 앞 가지).
  return all
    .filter((l) => !all.some((o) => o !== l && o.startsWith(`${l},`)))
    .map((l) => l.split(",").map(Number));
}

/** 5수 유불리 표의 줄(대표 수순, 흑 기준 등급 −5 ~ +5). 형식은 `opening/tables.ts` 의 `parseEvals` 와 같다. */
export function fiveRowsFrom(text: string, size = 15): [string, number][] {
  const out: [string, number][] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const f = line.split("\t");
    if (f.length < 3 || Number(f[0]) !== 5) continue;
    const moves = f[1]!.trim().split(/\s+/);
    const grade = Number(f[2]!.trim().replace(/^\+/, ""));
    if (moves.length !== 5 || !Number.isInteger(grade) || grade < -5 || grade > 5) continue;
    if (!moves.every((t) => fromLabel(t, size) !== null)) continue;
    out.push([moves.join(" "), grade]);
  }
  return out;
}

export const parseLine = (text: string, size = 15): Move[] =>
  text.split(" ").map((t) => fromLabel(t, size)!);
