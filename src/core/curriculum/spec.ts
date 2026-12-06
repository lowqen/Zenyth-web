import { addLine, MARKS, ROLES, type JosekiMark, type JosekiRole } from "../joseki/tree";
import { label } from "../model/move";
import { DRAFT_FORMAT, cleanDraft, type JosekiDraft } from "./draft";
import { parseKey } from "./facts";
import type { Course, CurriculumNode, Lesson, Text } from "./schema";

/**
 * 초안 원고(정석 확장 P4) — `joseki-draft` 스킬이 쓰는 **사람이 읽는 모양**. 트리 JSON 을 손으로 짜면 좌표 · 갈래
 * 차례가 틀리기 쉬워서, 원고는 «수순 글 몇 줄 + 마디 열쇠(수순 글)마다 해설 · 기호 · 쓰임»으로 적고 `buildDraft` 가
 * 초안(`zenyth-joseki-draft`)으로 바꾼다. 원고는 `content/joseki/drafts/<id>.spec.json`(gitignore — 스튜디오의
 * 초안 목록은 이름에 점이 든 파일을 읽지 않는다).
 *
 * - `lines` 의 **첫 줄이 주 변화**(각 마디의 `children[0]`), 뒤 줄은 갈라지는 곳에서 갈래로 붙는다(먼저 적은 것이 앞).
 * - `nodes` 의 열쇠는 그 마디까지의 수순 글(`"h8 h9 g9"`, 소문자) — 엔진 사실 파일의 열쇠와 같다. 빈 열쇠 `""` 는 뿌리.
 * - 글은 `{ ko, en }`. 영어를 비우면 한국어만 남아 검사가 «영어 없음»으로 짚는다(일부러 비우지 않는다).
 */

export const SPEC_FORMAT = "zenyth-joseki-spec";

export interface SpecText {
  ko: string;
  en?: string;
}

export interface SpecNode {
  ko?: string;
  en?: string;
  mark?: JosekiMark;
  role?: JosekiRole;
}

export interface SpecLesson {
  id: string;
  title: SpecText;
  summary: SpecText;
  side: "black" | "white";
  /** 수순 글 — 첫 줄이 주 변화. */
  lines: string[];
  nodes?: Record<string, SpecNode>;
}

export interface DraftSpec {
  format: typeof SPEC_FORMAT;
  id: string;
  title: string;
  created?: string;
  author?: string;
  request?: string;
  note?: string;
  course: Omit<Course, "lessons" | "title" | "summary"> & { title: SpecText; summary: SpecText };
  lessons: SpecLesson[];
}

const text = (t: SpecText | SpecNode | undefined): Text => {
  const ko = (t?.ko ?? "").trim();
  const en = (t?.en ?? "").trim();
  return en ? { ko, en } : ko;
};

/** 열쇠의 마디(뿌리부터 수를 따라) — 없으면 null. */
function nodeOf(root: CurriculumNode, key: string): CurriculumNode | null {
  const moves = parseKey(key);
  if (!moves) return null;
  let n = root;
  for (const m of moves) {
    const next = n.children.find((c) => c.move && c.move.x === m.x && c.move.y === m.y);
    if (!next) return null;
    n = next;
  }
  return n;
}

function buildLesson(s: SpecLesson, problems: string[]): Lesson {
  let root: CurriculumNode = { move: null, comment: "", children: [] };
  for (const [i, line] of s.lines.entries()) {
    const moves = parseKey(line.trim().toLowerCase());
    if (!moves) {
      problems.push(`${s.id}: lines[${i}] 을 읽을 수 없습니다 — «${line}»`);
      continue;
    }
    const r = addLine<CurriculumNode>(root, moves);
    if (r.stoppedAt !== null)
      problems.push(
        `${s.id}: lines[${i}] 의 ${r.stoppedAt + 1}수째 ${label(moves[r.stoppedAt]!)} 를 둘 수 없습니다(겹침 · 판 밖)`,
      );
    root = r.root;
  }
  // addLine 이 만든 새 마디(해설 칸 없음)에 빈 해설을 채운다.
  const fill = (n: CurriculumNode) => {
    if (n.comment === undefined) n.comment = "";
    n.children.forEach(fill);
  };
  fill(root);
  for (const [key, v] of Object.entries(s.nodes ?? {})) {
    const n = nodeOf(root, key.trim().toLowerCase());
    if (!n) {
      problems.push(`${s.id}: nodes «${key}» 는 lines 의 어느 수순에도 없습니다`);
      continue;
    }
    n.comment = text(v);
    if (v.mark !== undefined) {
      if (MARKS.includes(v.mark)) n.mark = v.mark;
      else problems.push(`${s.id}: nodes «${key}» 의 기호 ${String(v.mark)} 를 모릅니다`);
    }
    if (v.role !== undefined) {
      if (ROLES.includes(v.role)) n.role = v.role;
      else problems.push(`${s.id}: nodes «${key}» 의 쓰임 ${String(v.role)} 를 모릅니다`);
    }
  }
  return {
    id: s.id,
    title: text(s.title),
    summary: text(s.summary),
    quiz: { side: s.side },
    root,
  };
}

/** 원고 → 초안. 원고의 잘못(읽을 수 없는 수순 · 없는 마디 열쇠)과 초안 검증이 버린 것을 `problems` 로. */
export function buildDraft(
  spec: DraftSpec,
  today: string,
): { draft: JosekiDraft | null; problems: string[] } {
  const problems: string[] = [];
  if (spec.format !== SPEC_FORMAT)
    return { draft: null, problems: [`format 이 ${SPEC_FORMAT} 가 아닙니다`] };
  const { title, summary, ...info } = spec.course;
  const course: Course = {
    ...info,
    title: text(title),
    summary: text(summary),
    lessons: spec.lessons.map((l) => buildLesson(l, problems)),
  };
  const raw = {
    format: DRAFT_FORMAT,
    schema: 1,
    id: spec.id,
    title: spec.title,
    created: spec.created ?? today,
    author: spec.author ?? "claude",
    ...(spec.request ? { request: spec.request } : {}),
    status: "draft",
    ...(spec.note ? { note: spec.note } : {}),
    courses: [course],
  };
  const clean = cleanDraft(raw);
  if (!clean) return { draft: null, problems: [...problems, "초안 형식이 아닙니다(id 를 보세요)"] };
  return { draft: clean.draft, problems: [...problems, ...clean.problems] };
}
