import { useEffect, useMemo } from "react";
import { BoardCanvas } from "../../../core/board/BoardCanvas";
import { emptyRender, type BoardRender } from "../../../core/board/board-renderer";
import type { TagKind } from "../../../core/board/ladder";
import { auditCurriculum, type Issue } from "../../../core/curriculum/audit";
import { factIssues } from "../../../core/curriculum/claims";
import {
  applyDraft,
  diffCurriculum,
  draftLessonIds,
  nodeChanges,
  type Change,
  type DraftStatus,
  type JosekiDraft,
  type NodeChange,
} from "../../../core/curriculum/draft";
import { nameOf } from "../../../core/curriculum/edit";
import {
  lineKey,
  moveLoss,
  scoreText,
  type FactsFile,
  type PositionFacts,
} from "../../../core/curriculum/facts";
import { findLesson, resolveNode, textOf, type Lesson } from "../../../core/curriculum/schema";
import { movesText } from "../../../core/joseki/parse";
import {
  MARK_LABEL,
  ROLE_LABEL,
  mainLineFrom,
  movesTo,
  nodeAt,
  stepForward,
  walk,
} from "../../../core/joseki/tree";
import { fromLabel, label, moveKey, sameMove } from "../../../core/model/move";
import { gradeOf, gradeName } from "../../../core/opening/tables";
import { indexOfAbbr, nameOf as openingName } from "../../../core/opening/opening26";
import { msg, t } from "../../../i18n/i18n";
import { Icon } from "../../../components/icons";
import { ICON } from "../../../components/icon-paths";
import { useBoardStore } from "../../board/boardStore";
import { whereText } from "../curriculum/coachText";
import { JosekiComment } from "../JosekiComment";
import { TreeView } from "../TreeView";
import { IssueList } from "./StudioParts";
import { lessonIn, useReview, type DraftInfo } from "./reviewStore";
import { useStudio } from "./studioStore";

/**
 * 스튜디오의 «검토»(정석 확장 P3) — `content/joseki/drafts/` 의 초안을 **배포본에 얹어 본 모습**으로 보고 승인한다.
 *
 *   목록: 초안마다 상태(검토 대기 · 승인됨 · 반려됨) · 코스 · 레슨 수 · 엔진 사실이 있나.
 *   작업대: 무엇이 바뀌나(배포본과의 차이) → 레슨 판 · 트리(바뀐 마디로 건너뛰기).
 *   검사기: 이 마디의 엔진 사실(흑 승률 · 최선 수 · 수읽기 · 금수 · 주형 · 평가표) · 해설(두 언어, 배포본 해설) ·
 *   검사(형식 · 배포 검사 · 해설의 평가 주장 ↔ 사실 — `claims.ts`). 오류가 있으면 승인하지 못한다.
 *
 * 승인은 초안을 스튜디오 작업본에 얹는 것까지다(되돌리기로 무를 수 있다). 싣는 길은 여느 때와 같다.
 */

const SIZE = 15;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const STATUS_LABEL: Record<DraftStatus, string> = {
  draft: msg("검토 대기"),
  approved: msg("승인됨"),
  rejected: msg("반려됨"),
};

function StatusChip({ status }: { status: DraftStatus }) {
  return (
    <span className="strev__status" data-status={status}>
      {t(STATUS_LABEL[status])}
    </span>
  );
}

// ── 목록 ─────────────────────────────────────────────────────────────

export function ReviewHome() {
  const list = useReview((r) => r.list);
  const openDraft = useReview((r) => r.openDraft);
  const busy = useReview((r) => r.busy);
  return (
    <section className="stwork" data-k="studio-review-home" aria-label={t("초안 검토")}>
      <header className="stwork__head">
        <div className="stwork__titles">
          <span className="stwork__crumb">{t("content/joseki/drafts/ · 이 PC 에만 있습니다")}</span>
          <h2 className="stwork__title">{t("초안 검토")}</h2>
        </div>
        <button
          type="button"
          className="stbtn stbtn--ghost"
          onClick={() => void useReview.getState().probe()}
        >
          <Icon d={ICON.restart} className="icon" />
          {t("다시 읽기")}
        </button>
      </header>
      {list.length === 0 ? (
        <section className="stcard">
          <p className="panel__hint">{t("검토할 초안이 없습니다")}</p>
          <ol className="studio__steps">
            <li>
              {t("초안 파일(zenyth-joseki-draft)을 content/joseki/drafts/<id>.json 에 둡니다")}
            </li>
            <li>
              {t(
                "터미널에서 pnpm joseki:facts content/joseki/drafts/<id>.json 으로 엔진 사실을 모읍니다",
              )}
            </li>
            <li>{t("여기서 차이 · 사실 · 검사를 보고 승인하면 작업본에 들어갑니다")}</li>
          </ol>
        </section>
      ) : (
        <ul className="strev__list" data-k="studio-review-list">
          {list.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                className="strev__row"
                data-draft={d.id}
                disabled={d.broken || busy}
                onClick={() => void openDraft(d.id)}
              >
                <span className="strev__name">{d.title}</span>
                {d.broken ? (
                  <span className="strev__status" data-status="broken">
                    {t("읽지 못함")}
                  </span>
                ) : (
                  <StatusChip status={d.status} />
                )}
                <span className="strev__meta tnum">{draftMeta(d)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function draftMeta(d: DraftInfo): string {
  return [
    t("코스 {c} · 레슨 {l}", { c: d.courses, l: d.lessons }),
    d.created,
    d.author,
    d.facts ? t("엔진 사실 있음") : t("엔진 사실 없음"),
  ]
    .filter(Boolean)
    .join(" · ");
}

// ── 연 초안의 계산 ───────────────────────────────────────────────────

interface Opened {
  draft: JosekiDraft;
  problems: string[];
  facts: FactsFile | null;
}

/** 배포본에 얹은 파일 · 차이 · 검사, 고른 레슨과 커서의 사실. */
function useOpened(open: Opened) {
  const published = useStudio((s) => s.published);
  const working = useStudio((s) => s.file);
  const base = published ?? working;
  const lessonId = useReview((r) => r.lesson);
  const path = useReview((r) => r.path);

  const applied = useMemo(() => applyDraft(base, open.draft), [base, open.draft]);
  const ids = useMemo(() => draftLessonIds(open.draft), [open.draft]);
  const courseIds = useMemo(() => new Set(open.draft.courses.map((c) => c.id)), [open.draft]);
  const mine = (i: { course?: string; lesson?: string }) =>
    i.lesson ? ids.has(i.lesson) : i.course ? courseIds.has(i.course) : false;

  const checks = useMemo(() => {
    const problems: Issue[] = open.problems.map((p) => ({ level: "error", text: p }));
    const audit = auditCurriculum(applied, published).filter(mine);
    const fact = factIssues(applied, open.facts, ids);
    return { issues: [...problems, ...audit, ...fact.issues], fact };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied, published, open, ids]);
  const changes = useMemo(
    () =>
      diffCurriculum(published, applied).filter((c) =>
        "lesson" in c ? ids.has(c.lesson) : courseIds.has(c.course),
      ),
    [published, applied, ids, courseIds],
  );

  const found = lessonIn(open, lessonId);
  const lesson = found?.lesson ?? null;
  const before = lesson && published ? findLesson(published, lesson.id)?.lesson : undefined;
  const nodes = useMemo(
    () =>
      lesson
        ? nodeChanges(before, lesson)
        : { changes: new Map<string, NodeChange>(), removed: [] },
    [before, lesson],
  );
  const moves = useMemo(() => (lesson ? movesTo(lesson.root, path) : []), [lesson, path]);
  const key = lineKey(moves);
  const here = open.facts?.positions[key];
  const parent = moves.length ? open.facts?.positions[lineKey(moves.slice(0, -1))] : undefined;
  return {
    applied,
    published,
    checks,
    changes,
    found,
    lesson,
    before,
    nodes,
    path,
    moves,
    key,
    here,
    parent,
  };
}

// ── 작업대 ───────────────────────────────────────────────────────────

const CHANGE_LABEL: Record<Change["kind"], string> = {
  "course-added": msg("새 코스"),
  "course-changed": msg("코스 정보"),
  "lesson-added": msg("새 레슨"),
  "lesson-changed": msg("레슨 바뀜"),
  "lesson-removed": msg("레슨 빠짐"),
};
const FIELD_LABEL: Record<string, string> = {
  title: msg("제목"),
  level: msg("수준"),
  kind: msg("유형"),
  openings: msg("주형"),
  side: msg("관점"),
  summary: msg("설명"),
  quiz: msg("학습자"),
};

function changeDetail(c: Change): string {
  switch (c.kind) {
    case "course-changed":
      return c.fields.map((f) => t(FIELD_LABEL[f] ?? f)).join(" · ");
    case "lesson-added":
      return t("{n}수", { n: c.nodes });
    case "lesson-changed": {
      const parts = c.fields.map((f) => t(FIELD_LABEL[f] ?? f));
      if (c.nodes.added) parts.push(t("새 마디 {n}", { n: c.nodes.added }));
      if (c.nodes.removed) parts.push(t("지운 마디 {n}", { n: c.nodes.removed }));
      if (c.nodes.text) parts.push(t("해설 {n}", { n: c.nodes.text }));
      if (c.nodes.marks) parts.push(t("기호 {n}", { n: c.nodes.marks }));
      return parts.join(" · ");
    }
    default:
      return "";
  }
}

export function ReviewWorkspace({ open }: { open: Opened }) {
  const r = useReview();
  const d = useOpened(open);
  const board = useBoardStore((b) => b.render);
  const errors = d.checks.issues.filter((i) => i.level === "error").length;
  const lesson = d.lesson;

  // 키보드: ← → Home End
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const st = useReview.getState();
      const l = lessonIn(st.open, st.lesson)?.lesson;
      if (!l) return;
      if (e.key === "ArrowLeft") st.go(st.path.slice(0, -1));
      else if (e.key === "ArrowRight") st.go(stepForward(l.root, st.path));
      else if (e.key === "Home") st.go([]);
      else if (e.key === "End") st.go(mainLineFrom(l.root, st.path));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const shown = useMemo(() => (lesson ? resolveNode(lesson.root, "ko") : null), [lesson]);
  const node = lesson ? (nodeAt(lesson.root, d.path) ?? lesson.root) : null;

  // 바뀐 마디의 경로(트리 차례) — «다음 바뀐 곳».
  const changedPaths = useMemo(() => {
    const out: number[][] = [];
    if (lesson)
      walk(lesson.root, (_n, p, moves) => {
        if (d.nodes.changes.has(lineKey(moves))) out.push(p);
      });
    return out;
  }, [lesson, d.nodes]);
  const nextChanged = () => {
    if (!changedPaths.length) return;
    const here = d.path.join(".");
    const i = changedPaths.findIndex((p) => p.join(".") === here);
    r.go(changedPaths[(i + 1) % changedPaths.length]!);
  };

  const render: BoardRender = useMemo(() => {
    const tags = new Map<number, { label: string; kind: TagKind; winRatePct?: number }>();
    node?.children.forEach((c, i) => {
      const bad = c.mark === "?" || c.mark === "??" || c.role === "trap";
      const good = i === 0 || c.mark === "!" || c.mark === "!!";
      tags.set(moveKey(c.move!, SIZE), {
        label: c.mark ?? LETTERS[i] ?? "+",
        kind: bad ? "lose" : good ? "win" : "rate",
        winRatePct: 50,
      });
    });
    const best = d.here?.best ? fromLabel(d.here.best) : null;
    const forbidden =
      d.here && d.here.toMove === "black"
        ? d.here.forbidden.map((x) => fromLabel(x)).filter((m) => m !== null)
        : [];
    return {
      ...emptyRender(SIZE),
      palette: board.palette,
      textScale: board.textScale,
      showNumbers: board.showNumbers,
      stones: d.moves,
      lastMove: d.moves.at(-1) ?? null,
      tags,
      forbidden,
      bestMark: best && !tags.has(moveKey(best, SIZE)) ? best : null,
    };
  }, [node, d.moves, d.here, board.palette, board.textScale, board.showNumbers]);

  const busy = r.busy;
  const status = open.draft.status;
  return (
    <section className="stwork" data-k="studio-review" aria-label={t("초안 검토")}>
      <header className="stwork__head stwork__head--wrap">
        <div className="stwork__titles">
          <span className="stwork__crumb">
            <button type="button" className="linkish" onClick={r.close}>
              {t("초안 검토")}
            </button>{" "}
            › {open.draft.id}
          </span>
          <h2 className="stwork__title">
            {open.draft.title} <StatusChip status={status} />
          </h2>
        </div>
        <div className="stactions stactions--nowrap">
          <button
            type="button"
            className="stbtn stbtn--danger"
            data-k="review-reject"
            disabled={busy || status === "rejected"}
            onClick={() => void r.reject()}
          >
            {t("반려")}
          </button>
          <button
            type="button"
            className="stbtn stbtn--primary"
            data-k="review-approve"
            disabled={busy || errors > 0 || status === "approved"}
            title={
              errors
                ? t("오류를 먼저 고쳐야 승인합니다")
                : t("작업본에 넣습니다(되돌리기로 무를 수 있습니다)")
            }
            onClick={() => void r.approve()}
          >
            <Icon d={ICON.check} className="icon" />
            {t("승인하고 작업본에 넣기")}
          </button>
        </div>
      </header>
      <p className="stform__note tnum">
        {[
          d.published
            ? t("배포본 {v} 에 얹어 본 모습", { v: d.published.version })
            : t("배포본 없이 본 모습"),
          open.draft.created,
          open.draft.author,
          open.draft.request ? t("요청 {id}", { id: open.draft.request }) : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <section className="stcard">
        <h3 className="stcard__title">
          {t("배포본과 다른 것")}
          <span className="stcount tnum">{d.changes.length}</span>
        </h3>
        {d.changes.length === 0 ? (
          <p className="panel__hint">{t("배포본과 같습니다")}</p>
        ) : (
          <ul className="strev__changes" data-k="review-changes">
            {d.changes.map((c, i) => {
              const lessonId = "lesson" in c ? c.lesson : null;
              const course = d.applied.courses.find((x) => x.id === c.course);
              const l = lessonId ? course?.lessons.find((x) => x.id === lessonId) : null;
              const name = l ? nameOf(l) : course ? nameOf(course) : c.course;
              return (
                <li key={i}>
                  <button
                    type="button"
                    className="strev__change"
                    data-kind={c.kind}
                    aria-current={lessonId !== null && lesson?.id === lessonId ? "true" : undefined}
                    disabled={!l}
                    onClick={() => lessonId && r.pickLesson(lessonId)}
                  >
                    <span className="strev__kind">{t(CHANGE_LABEL[c.kind])}</span>
                    <span className="strev__name">{name}</span>
                    <span className="strev__meta tnum">{changeDetail(c)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {lesson && shown && node && (
        <>
          <div className="stwhere" data-k="review-where">
            <span className="stwhere__pos tnum">{whereText(d.moves, SIZE)}</span>
            <span className="stwhere__lesson">
              {d.found ? `${nameOf(d.found.course)} › ${nameOf(lesson)}` : ""}
            </span>
          </div>
          <div className="stboard">
            <BoardCanvas
              render={render}
              zoomable={false}
              onTap={(m) => {
                const i = node.children.findIndex((c) => sameMove(c.move, m));
                if (i >= 0) r.go([...d.path, i]);
              }}
            />
          </div>
          <div className="sttool" role="toolbar" aria-label={t("수순 도구")}>
            <div className="sttool__group">
              <Btn
                icon={ICON.first}
                label={t("처음")}
                onClick={() => r.go([])}
                disabled={!d.path.length}
              />
              <Btn
                icon={ICON.prev}
                label={t("뒤로")}
                onClick={() => r.go(d.path.slice(0, -1))}
                disabled={!d.path.length}
              />
              <Btn
                icon={ICON.next}
                label={t("앞으로")}
                onClick={() => r.go(stepForward(lesson.root, d.path))}
                disabled={!node.children.length}
              />
              <Btn
                icon={ICON.last}
                label={t("끝")}
                onClick={() => r.go(mainLineFrom(lesson.root, d.path))}
                disabled={!node.children.length}
              />
            </div>
            {node.children.length > 1 && (
              <select
                className="sttool__select"
                aria-label={t("갈래 고르기")}
                value=""
                onChange={(e) => r.go([...d.path, Number(e.target.value)])}
              >
                <option value="" disabled>
                  {t("갈래 ({n})", { n: node.children.length })}
                </option>
                {node.children.map((c, i) => (
                  <option key={i} value={i}>
                    {LETTERS[i]}. {label(c.move!, SIZE)}
                    {c.mark ?? ""}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="stbtn"
              data-k="review-next-change"
              disabled={!changedPaths.length}
              onClick={nextChanged}
            >
              {t("다음 바뀐 곳 ({n})", { n: changedPaths.length })}
            </button>
          </div>
          <section className="sttree" aria-label={t("트리")}>
            <header className="sttree__head">
              <h3 className="sttree__title">{t("수순")}</h3>
              {d.nodes.removed.length > 0 && (
                <span className="sttree__meta tnum">
                  {t("배포본에서 지워지는 마디 {n}", { n: d.nodes.removed.length })}
                </span>
              )}
            </header>
            <TreeView root={shown} path={d.path} size={SIZE} onGo={r.go} />
            {d.moves.length > 0 && <p className="sttree__line tnum">{movesText(d.moves)}</p>}
          </section>
        </>
      )}
      {open.draft.note && (
        <section className="stcard">
          <h3 className="stcard__title">{t("초안의 메모")}</h3>
          <p className="strev__note">{open.draft.note}</p>
        </section>
      )}
    </section>
  );
}

function Btn({
  icon,
  label: text,
  onClick,
  disabled,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="sticon"
      aria-label={text}
      title={text}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon d={icon} className="icon" />
    </button>
  );
}

// ── 검사기 ───────────────────────────────────────────────────────────

export function ReviewInspector({ open }: { open: Opened }) {
  const r = useReview();
  const d = useOpened(open);
  const lesson = d.lesson;
  const node = lesson ? nodeAt(lesson.root, d.path) : null;
  const change = d.nodes.changes.get(d.key);
  const old = d.before ? nodeAt(d.before.root, pathIn(d.before, d.moves)) : null;
  const nodeIssues = d.checks.issues.filter(
    (i) => lesson && i.lesson === lesson.id && (i.path ?? []).join(".") === d.path.join("."),
  );
  const errors = d.checks.issues.filter((i) => i.level === "error").length;
  const onOpen = (i: Issue) => {
    if (i.lesson) r.pickLesson(i.lesson);
    if (i.path) r.go(i.path);
  };
  return (
    <aside className="stinspect" aria-label={t("검사기")} data-k="review-inspector">
      <div className="stinspect__body">
        <section className="stcard" data-k="review-facts">
          <h3 className="stcard__title">{t("엔진 사실")}</h3>
          {!open.facts ? (
            <p className="panel__hint">
              {t(
                "엔진 사실이 없습니다. 터미널에서 pnpm joseki:facts content/joseki/drafts/{id}.json",
                {
                  id: open.draft.id,
                },
              )}
            </p>
          ) : !d.here ? (
            <p className="panel__hint">{t("이 국면의 사실이 없습니다. 사실을 다시 모으세요")}</p>
          ) : (
            <Facts
              f={d.here}
              parent={d.parent}
              onBest={(m) => {
                const i =
                  node?.children.findIndex((c) => c.move && label(c.move).toLowerCase() === m) ??
                  -1;
                if (i >= 0) r.go([...d.path, i]);
              }}
            />
          )}
          {open.facts && (
            <p className="stform__note tnum">
              {t("{engine} · 깊이 {depth} · 맞댄 마디 {n} · 사실 없음 {m}", {
                engine: open.facts.engine.name,
                depth: open.facts.engine.depth,
                n: d.checks.fact.checked,
                m: d.checks.fact.missing,
              })}
            </p>
          )}
        </section>

        {node && (
          <section className="stcard" data-k="review-comment">
            <h3 className="stcard__title">
              {t("해설")}
              {change && <span className="strev__badge">{t(NODE_CHANGE_LABEL[change])}</span>}
            </h3>
            {(node.mark || node.role) && (
              <p className="strev__chips">
                {node.mark && (
                  <span className="strev__chip">{`${node.mark} ${MARK_LABEL[node.mark]}`}</span>
                )}
                {node.role && <span className="strev__chip">{ROLE_LABEL[node.role]}</span>}
              </p>
            )}
            <div className="strev__text" lang="ko">
              <JosekiComment text={textOf(node.comment, "ko")} />
              {!textOf(node.comment, "ko") && <p className="panel__hint">{t("해설 없음")}</p>}
            </div>
            <div className="strev__text" lang="en">
              {typeof node.comment === "object" && node.comment.en ? (
                <JosekiComment text={node.comment.en} />
              ) : textOf(node.comment, "ko") ? (
                <p className="strev__missing">{t("영어 없음")}</p>
              ) : null}
            </div>
            {old && (change === "text" || change === "text+mark") && (
              <details className="strev__old">
                <summary>{t("배포본의 해설")}</summary>
                <JosekiComment text={textOf(old.comment, "ko")} />
              </details>
            )}
            {nodeIssues.length > 0 && <IssueList issues={nodeIssues} onOpen={onOpen} />}
          </section>
        )}

        <section className="stcard" data-k="review-checks">
          <h3 className="stcard__title">
            {t("검사")}
            <span className="stcount tnum" data-bad={errors ? "" : undefined}>
              {errors
                ? t("오류 {e} · 경고 {w}", { e: errors, w: d.checks.issues.length - errors })
                : t("오류 없음 · 경고 {w}", { w: d.checks.issues.length })}
            </span>
          </h3>
          <IssueList
            issues={d.checks.issues}
            empty={t("오류도 경고도 없습니다. 승인해도 됩니다")}
            onOpen={onOpen}
          />
        </section>
      </div>
    </aside>
  );
}

const NODE_CHANGE_LABEL: Record<NodeChange, string> = {
  added: msg("새 마디"),
  text: msg("해설 바뀜"),
  mark: msg("기호 바뀜"),
  "text+mark": msg("해설 · 기호 바뀜"),
};

/** 배포본 레슨에서 같은 수순의 경로(없으면 뿌리까지만). */
function pathIn(l: Lesson, moves: readonly { x: number; y: number }[]): number[] {
  const out: number[] = [];
  let n = l.root;
  for (const m of moves) {
    const i = n.children.findIndex((c) => sameMove(c.move, m));
    if (i < 0) return [-1];
    out.push(i);
    n = n.children[i]!;
  }
  return out;
}

function Facts({
  f,
  parent,
  onBest,
}: {
  f: PositionFacts;
  parent: PositionFacts | undefined;
  onBest: (m: string) => void;
}) {
  const loss = parent ? moveLoss(parent, f) : null;
  const grade = gradeOf(f.grade);
  const pct = f.winrate === undefined ? null : Math.round(f.winrate * 100);
  return (
    <dl className="strev__facts">
      {pct !== null && (
        <>
          <dt>{t("흑 승률")}</dt>
          <dd>
            <span className="strev__meter" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </span>
            <span className="tnum">
              {pct}% · {scoreText(f.score)}
            </span>
          </dd>
        </>
      )}
      {f.best && (
        <>
          <dt>{t("엔진 최선")}</dt>
          <dd>
            <button type="button" className="strev__coord" onClick={() => onBest(f.best!)}>
              {f.best}
            </button>
            {f.pv && f.pv.length > 1 && <span className="strev__pv tnum">{f.pv.join(" ")}</span>}
          </dd>
        </>
      )}
      {loss !== null && (
        <>
          <dt>{t("이 수의 손실")}</dt>
          <dd className="tnum" data-bad={loss > 0.25 ? "" : undefined}>
            {t("{p}%p", { p: Math.round(loss * 100) })}
          </dd>
        </>
      )}
      {f.opening && (
        <>
          <dt>{t("주형")}</dt>
          <dd>
            {openingName(indexOfAbbr(f.opening))} ({f.opening})
          </dd>
        </>
      )}
      {grade && (
        <>
          <dt>{t("평가표")}</dt>
          <dd>{gradeName(grade)}</dd>
        </>
      )}
      <dt>{t("흑의 금수")}</dt>
      <dd className="tnum">{f.forbidden.length ? f.forbidden.join(" ") : t("없음")}</dd>
      {f.depth !== undefined && (
        <>
          <dt>{t("깊이")}</dt>
          <dd className="tnum">{f.depth}</dd>
        </>
      )}
      {f.error && (
        <>
          <dt>{t("엔진")}</dt>
          <dd className="strev__missing">{f.error}</dd>
        </>
      )}
    </dl>
  );
}
