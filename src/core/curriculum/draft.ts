import { walk } from "../joseki/tree";
import { ABBR } from "../opening/opening26";
import { formatCurriculum } from "./format";
import { lineKey } from "./facts";
import {
  CURRICULUM_FORMAT,
  KINDS,
  LEVELS,
  cleanCurriculum,
  textOf,
  type Course,
  type CourseKind,
  type CurriculumFile,
  type CurriculumNode,
  type Lesson,
  type Level,
} from "./schema";

/**
 * 정석 요청 · 초안(정석 확장 P3) — 관리자가 «이런 오프닝 레슨을 만들어 달라»고 적은 **요청**과, 그것으로 만든
 * (P4 에서는 Claude 가 쓴) **초안**. 둘 다 이 PC 의 `content/joseki/requests/` · `drafts/` 에만 있고
 * gitignore 다 — 저장소가 공개라 승인 전 글이 올라가지 않게(계획서 §0). 초안은 스튜디오의 «검토»에서 배포본과의
 * 차이 · 엔진 사실 · 검사를 보고 **승인**해야 스튜디오 작업본에 들어가고, 그 뒤는 여느 때처럼 «저장소에 저장» →
 * `pnpm curriculum:publish` 다.
 *
 * 초안의 코스는 배포본에 **얹는다**(`applyDraft`): 같은 id 의 코스는 초안의 정보로 바꾸고 레슨은 id 로 바꾸거나
 * 뒤에 붙이며, 초안에 없는 레슨은 그대로 둔다 — 초안이 레슨을 지우는 일은 없다.
 */

export const REQUEST_FORMAT = "zenyth-joseki-request";
export const DRAFT_FORMAT = "zenyth-joseki-draft";

export type DraftStatus = "draft" | "approved" | "rejected";
export const STATUSES: readonly DraftStatus[] = ["draft", "approved", "rejected"];

export interface JosekiRequest {
  format: typeof REQUEST_FORMAT;
  schema: 1;
  id: string;
  kind?: CourseKind;
  /** 26주형 약칭. */
  opening?: string;
  level?: Level;
  side?: "black" | "white";
  /** 수순 글(`"h8 h9 i10 …"`) — 다룰 주 변화의 머리. */
  moves?: string;
  /** 넣을 코스 id(없으면 새 코스). */
  course?: string;
  notes?: string;
  created?: string;
}

export interface JosekiDraft {
  format: typeof DRAFT_FORMAT;
  schema: 1;
  id: string;
  title: string;
  created: string;
  /** 누가 썼나 — `claude` · `admin` …(보이기만 한다). */
  author?: string;
  /** 바탕이 된 요청 id. */
  request?: string;
  status: DraftStatus;
  /** 검토하는 사람에게 남기는 말(근거 · 의심 가는 곳). */
  note?: string;
  courses: Course[];
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

export function cleanRequest(raw: unknown): JosekiRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.format !== REQUEST_FORMAT || r.schema !== 1) return null;
  const id = str(r.id, 64);
  if (!ID.test(id)) return null;
  const out: JosekiRequest = { format: REQUEST_FORMAT, schema: 1, id };
  if ((KINDS as readonly unknown[]).includes(r.kind)) out.kind = r.kind as CourseKind;
  if (typeof r.opening === "string" && ABBR.includes(r.opening)) out.opening = r.opening;
  if ((LEVELS as readonly unknown[]).includes(r.level)) out.level = r.level as Level;
  if (r.side === "black" || r.side === "white") out.side = r.side;
  if (typeof r.moves === "string") out.moves = r.moves.slice(0, 2000);
  if (typeof r.course === "string" && ID.test(r.course)) out.course = r.course;
  if (typeof r.notes === "string") out.notes = r.notes.slice(0, 8000);
  if (typeof r.created === "string") out.created = r.created.slice(0, 40);
  return out;
}

/** 초안을 검증하며 옮긴다 — 코스는 배포 파일과 같은 규칙(`cleanCurriculum`). 버린 것은 `problems` 로. */
export function cleanDraft(raw: unknown): { draft: JosekiDraft; problems: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.format !== DRAFT_FORMAT || r.schema !== 1) return null;
  const id = str(r.id, 64);
  if (!ID.test(id)) return null;
  const clean = cleanCurriculum({
    format: CURRICULUM_FORMAT,
    schema: 1,
    version: "",
    courses: Array.isArray(r.courses) ? r.courses : [],
  });
  if (!clean) return null;
  const draft: JosekiDraft = {
    format: DRAFT_FORMAT,
    schema: 1,
    id,
    title: str(r.title, 200) || id,
    created: str(r.created, 40),
    status: (STATUSES as readonly unknown[]).includes(r.status)
      ? (r.status as DraftStatus)
      : "draft",
    courses: clean.file.courses,
  };
  if (typeof r.author === "string" && r.author) draft.author = r.author.slice(0, 80);
  if (typeof r.request === "string" && ID.test(r.request)) draft.request = r.request;
  if (typeof r.note === "string" && r.note) draft.note = r.note.slice(0, 8000);
  return { draft, problems: clean.problems };
}

/** 초안이 다루는 레슨 id. */
export const draftLessonIds = (d: JosekiDraft): Set<string> =>
  new Set(d.courses.flatMap((c) => c.lessons.map((l) => l.id)));

/**
 * 초안을 커리큘럼에 얹은 새 파일. 같은 id 의 코스는 초안의 정보(제목 · 수준 · 분류 · 설명)로, 레슨은 id 가 같으면
 * 바꾸고 새것은 뒤에 붙인다. 다른 코스에 같은 id 의 레슨이 있으면 그것을 빼고 초안 쪽으로 옮긴다(레슨 id 는
 * 커리큘럼 전체에서 하나다).
 */
export function applyDraft(base: CurriculumFile, d: JosekiDraft): CurriculumFile {
  const incoming = draftLessonIds(d);
  const draftCourse = new Map(d.courses.map((c) => [c.id, c]));
  const courses: Course[] = base.courses.map((c) => {
    const nc = draftCourse.get(c.id);
    if (!nc) {
      const kept = c.lessons.filter((l) => !incoming.has(l.id));
      return kept.length === c.lessons.length ? c : { ...c, lessons: kept };
    }
    const byId = new Map(nc.lessons.map((l) => [l.id, l]));
    const lessons = c.lessons.map((l) => byId.get(l.id) ?? l);
    for (const l of nc.lessons) if (!c.lessons.some((x) => x.id === l.id)) lessons.push(l);
    // 갱신일은 초안이 아니라 내보내기(stampUpdated)가 찍는다 — 초안에 없으면 배포본의 것을 둔다. 안 그러면 내용이
    // 그대로인 코스의 «갱신»이 지워진다.
    const updated = nc.updated ?? c.updated;
    return { ...nc, ...(updated ? { updated } : {}), lessons };
  });
  for (const nc of d.courses) if (!base.courses.some((c) => c.id === nc.id)) courses.push(nc);
  return { ...base, courses };
}

// ── 차이 ─────────────────────────────────────────────────────────────

export interface NodeDiff {
  added: number;
  removed: number;
  /** 해설이 바뀐 마디. */
  text: number;
  /** 기호 · 쓰임이 바뀐 마디. */
  marks: number;
}

export type Change =
  | { kind: "course-added"; course: string }
  | { kind: "course-changed"; course: string; fields: string[] }
  | { kind: "lesson-added"; course: string; lesson: string; nodes: number }
  | { kind: "lesson-changed"; course: string; lesson: string; fields: string[]; nodes: NodeDiff }
  | { kind: "lesson-removed"; course: string; lesson: string };

/** 마디 하나의 차이 — 수순 열쇠(`lineKey`)로 맞댄다. */
export type NodeChange = "added" | "text" | "mark" | "text+mark";

const same = (a: unknown, b: unknown) => formatCurriculum(a) === formatCurriculum(b);

function nodeMap(l: Lesson | undefined): Map<string, CurriculumNode> {
  const m = new Map<string, CurriculumNode>();
  if (l) walk(l.root, (n, _p, moves) => m.set(lineKey(moves), n));
  return m;
}

/** 레슨 마디마다의 차이(바뀌지 않은 마디는 없다). 지워진 마디는 `removed` 로 따로. */
export function nodeChanges(
  before: Lesson | undefined,
  after: Lesson,
): { changes: Map<string, NodeChange>; removed: string[] } {
  const a = nodeMap(before);
  const b = nodeMap(after);
  const changes = new Map<string, NodeChange>();
  for (const [key, n] of b) {
    const o = a.get(key);
    if (!o) {
      changes.set(key, "added");
      continue;
    }
    const text = !same(o.comment, n.comment);
    const mark = o.mark !== n.mark || o.role !== n.role;
    if (text && mark) changes.set(key, "text+mark");
    else if (text) changes.set(key, "text");
    else if (mark) changes.set(key, "mark");
  }
  const removed = [...a.keys()].filter((k) => !b.has(k));
  return { changes, removed };
}

const COURSE_FIELDS = ["title", "level", "kind", "openings", "side", "summary"] as const;
const LESSON_FIELDS = ["title", "summary", "quiz"] as const;

/** `before`(배포본) → `after` 의 바뀐 코스 · 레슨. `updated` 와 차례는 견주지 않는다. */
export function diffCurriculum(before: CurriculumFile | null, after: CurriculumFile): Change[] {
  const out: Change[] = [];
  const old = new Map((before?.courses ?? []).map((c) => [c.id, c]));
  const oldLesson = new Map(
    (before?.courses ?? []).flatMap((c) => c.lessons.map((l) => [l.id, l] as const)),
  );
  const nowLessons = new Set(after.courses.flatMap((c) => c.lessons.map((l) => l.id)));
  for (const c of after.courses) {
    const o = old.get(c.id);
    if (!o) out.push({ kind: "course-added", course: c.id });
    else {
      const fields = COURSE_FIELDS.filter((f) => !same(o[f] ?? null, c[f] ?? null));
      if (fields.length) out.push({ kind: "course-changed", course: c.id, fields: [...fields] });
    }
    for (const l of c.lessons) {
      const ol = oldLesson.get(l.id);
      if (!ol) {
        out.push({ kind: "lesson-added", course: c.id, lesson: l.id, nodes: nodeMap(l).size - 1 });
        continue;
      }
      const fields = LESSON_FIELDS.filter((f) => !same(ol[f], l[f]));
      const nc = nodeChanges(ol, l);
      const nodes: NodeDiff = { added: 0, removed: nc.removed.length, text: 0, marks: 0 };
      for (const v of nc.changes.values()) {
        if (v === "added") nodes.added++;
        if (v === "text" || v === "text+mark") nodes.text++;
        if (v === "mark" || v === "text+mark") nodes.marks++;
      }
      if (fields.length || nodes.added || nodes.removed || nodes.text || nodes.marks)
        out.push({
          kind: "lesson-changed",
          course: c.id,
          lesson: l.id,
          fields: [...fields],
          nodes,
        });
    }
  }
  for (const c of before?.courses ?? [])
    for (const l of c.lessons)
      if (!nowLessons.has(l.id)) out.push({ kind: "lesson-removed", course: c.id, lesson: l.id });
  return out;
}

/** 초안 한 줄 요약에 — 코스 · 레슨 수와 첫 코스 제목. */
export function draftSummary(d: JosekiDraft): { courses: number; lessons: number; first: string } {
  return {
    courses: d.courses.length,
    lessons: d.courses.reduce((n, c) => n + c.lessons.length, 0),
    first: d.courses[0] ? textOf(d.courses[0].title, "ko") || d.courses[0].id : "",
  };
}
