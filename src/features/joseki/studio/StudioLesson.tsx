import { useEffect, useMemo, useRef, useState } from "react";
import { BoardCanvas } from "../../../core/board/BoardCanvas";
import { emptyRender, type BoardRender } from "../../../core/board/board-renderer";
import type { TagKind } from "../../../core/board/ladder";
import type { Issue } from "../../../core/curriculum/audit";
import { idProblem, lessonIds, lessonOf, nameOf } from "../../../core/curriculum/edit";
import { lessonUrl } from "../../../core/curriculum/link";
import {
  learnerMoves,
  resolveNode,
  textOf,
  withLang,
  type Lesson,
} from "../../../core/curriculum/schema";
import { TEMPLATES, skeleton } from "../../../core/curriculum/templates";
import { movesText } from "../../../core/joseki/parse";
import {
  MARKS,
  MARK_LABEL,
  ROLES,
  ROLE_LABEL,
  countNodes,
  movesTo,
  nodeAt,
  type JosekiMark,
  type JosekiRole,
} from "../../../core/joseki/tree";
import { label, moveKey, sameMove, type Move } from "../../../core/model/move";
import { t } from "../../../i18n/i18n";
import { Segmented } from "../../../components/controls";
import { Icon } from "../../../components/icons";
import { ICON } from "../../../components/icon-paths";
import { copyOrShow } from "../../../components/copySheetStore";
import { useBoardStore } from "../../board/boardStore";
import { Coach } from "../curriculum/Coach";
import { whereText } from "../curriculum/coachText";
import { LessonView } from "../curriculum/LessonView";
import { JosekiComment } from "../JosekiComment";
import { TreeView } from "../TreeView";
import { CommentEditor } from "./CommentEditor";
import { DangerButton, DraftField, IssueList, TextPair } from "./StudioParts";
import { useStudio } from "./studioStore";
import { activeWriting, useWriting, type WritingTarget } from "./writing";

/**
 * 스튜디오의 레슨 — 가운데 **작업대**(판 · 툴바 · 수순 넣기 · 트리)와 오른쪽 **검사기**([해설 | 레슨 | 검사]).
 *
 * 해설 탭은 위에서 아래로 «이 수 → 쓰기 → 학습자 화면»이다. 쓰는 동안 판을 누르면 좌표가 들어가고(`writing.ts`),
 * 아래의 코치 말풍선은 배포했을 때의 학습자 화면과 같은 부품(`curriculum/Coach`)으로 치는 대로 바뀐다.
 */

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const SIZE = 15;
const ko = (x: Parameters<typeof textOf>[0]) => textOf(x, "ko");
const en = (x: Parameters<typeof textOf>[0]) => (typeof x === "object" ? (x.en ?? "") : "");

/** 판 · 트리가 함께 쓰는 지금 마디의 사실. */
function useCursor(lesson: Lesson) {
  const path = useStudio((s) => s.path);
  const shown = useMemo(() => resolveNode(lesson.root, "ko"), [lesson.root]);
  const raw = nodeAt(lesson.root, path) ?? lesson.root;
  const node = nodeAt(shown, path) ?? shown;
  const moves = useMemo(() => movesTo(lesson.root, path), [lesson.root, path]);
  // 지금 마디의 다음 수를 누가 두나 — 학습자 차례면 이 마디의 자식이 «문제»다.
  const learnerToMove = (moves.length % 2 === 0) === (lesson.quiz.side === "black");
  return { path, shown, raw, node, moves, learnerToMove };
}

// ── 가운데: 작업대 ───────────────────────────────────────────────────

export function LessonWorkspace({ lesson }: { lesson: Lesson }) {
  const s = useStudio();
  const found = lessonOf(s.file, lesson.id)!;
  const board = useBoardStore((b) => b.render);
  const writing = useWriting((w) => w.focused);
  const { path, shown, raw, node, moves, learnerToMove } = useCursor(lesson);
  const [text, setText] = useState("");
  const armed = useRef<WritingTarget | null>(null);

  const render: BoardRender = useMemo(() => {
    const tags = new Map<number, { label: string; kind: TagKind; winRatePct?: number }>();
    node.children.forEach((c, i) => {
      const bad = c.mark === "?" || c.mark === "??" || c.role === "trap";
      const good = i === 0 || c.mark === "!" || c.mark === "!!";
      tags.set(moveKey(c.move!, SIZE), {
        label: c.mark ?? LETTERS[i] ?? "+",
        kind: bad ? "lose" : good ? "win" : "rate",
        winRatePct: 50,
      });
    });
    return {
      ...emptyRender(SIZE),
      palette: board.palette,
      textScale: board.textScale,
      showNumbers: board.showNumbers,
      stones: moves,
      lastMove: moves.at(-1) ?? null,
      tags,
    };
  }, [node, moves, board.palette, board.textScale, board.showNumbers]);

  // 키보드: ← → Home End — 입력칸에서는 글자 이동이 먼저다.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const st = useStudio.getState();
      if (st.wizard) return;
      if (e.key === "ArrowLeft") st.back();
      else if (e.key === "ArrowRight") st.forward();
      else if (e.key === "Home") st.first();
      else if (e.key === "End") st.last();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** 글칸이 초점을 쥔 채 판을 누르면 그 탭은 좌표 넣기다. */
  const onTap = (m: Move) => {
    const target = armed.current;
    armed.current = null;
    if (target) target.insert(label(m, SIZE).toLowerCase());
    else s.play(m);
  };
  const parent = nodeAt(lesson.root, path.slice(0, -1));
  const at = path.at(-1) ?? 0;

  return (
    <section className="stwork" data-k="studio-lesson" aria-label={t("작업대")}>
      <header className="stwork__head">
        <div className="stwork__titles">
          <span className="stwork__crumb">{nameOf(found.course)}</span>
          <h2 className="stwork__title">
            <span className="tnum">{found.index + 1}.</span> {nameOf(lesson)}
          </h2>
        </div>
        <button
          type="button"
          className="stbtn stbtn--tonal"
          data-k="studio-preview-open"
          onClick={() => s.setPreview(true)}
        >
          <Icon d={ICON.visibility} className="icon" />
          {t("미리 보기")}
        </button>
      </header>

      <div className="stwhere" data-k="studio-where">
        <span className="stwhere__pos tnum">{whereText(moves, SIZE)}</span>
        <span className="stturn" data-who={learnerToMove ? "learner" : "opponent"}>
          {learnerToMove
            ? t("다음은 학습자 차례(정답을 고르는 수)")
            : t("다음은 상대 차례(저절로 두는 수)")}
        </span>
        {writing && (
          <span className="stwhere__coord" data-k="studio-coord-hint">
            {t("판을 누르면 좌표를 넣습니다")}
          </span>
        )}
      </div>

      <div
        className="stboard"
        data-writing={writing ? "" : undefined}
        onPointerDownCapture={() => {
          armed.current = activeWriting();
        }}
      >
        <BoardCanvas render={render} zoomable={false} keyboard onTap={onTap} />
      </div>

      <div className="sttool" role="toolbar" aria-label={t("수순 도구")}>
        <div className="sttool__group">
          <IconBtn icon={ICON.first} label={t("처음")} onClick={s.first} disabled={!path.length} />
          <IconBtn icon={ICON.prev} label={t("뒤로")} onClick={s.back} disabled={!path.length} />
          <IconBtn
            icon={ICON.next}
            label={t("앞으로")}
            onClick={s.forward}
            disabled={!node.children.length}
          />
          <IconBtn
            icon={ICON.last}
            label={t("끝")}
            onClick={s.last}
            disabled={!node.children.length}
          />
        </div>
        {node.children.length > 1 && (
          <select
            className="sttool__select"
            aria-label={t("갈래 고르기")}
            value=""
            onChange={(e) => s.go([...path, Number(e.target.value)])}
          >
            <option value="" disabled>
              {t("갈래 ({n})", { n: node.children.length })}
            </option>
            {node.children.map((c, i) => (
              <option key={i} value={i}>
                {LETTERS[i]}. {label(c.move!, SIZE)}
                {c.mark ?? ""}
                {i === 0 ? ` (${t("주 변화")})` : ""}
              </option>
            ))}
          </select>
        )}
        {path.length > 0 && (
          <div className="sttool__group sttool__group--edit">
            <button
              type="button"
              className="stbtn"
              onClick={s.promote}
              disabled={path.every((i) => i === 0)}
            >
              <Icon d={ICON.star} className="icon" />
              {t("주 변화로")}
            </button>
            <IconBtn
              icon={ICON.up}
              label={t("갈래 앞으로")}
              onClick={() => s.shift(-1)}
              disabled={at === 0}
            />
            <IconBtn
              icon={ICON.down}
              label={t("갈래 뒤로")}
              onClick={() => s.shift(1)}
              disabled={(parent?.children.length ?? 0) - 1 <= at}
            />
            <DangerButton
              key={path.join(".")}
              label={t("이 수부터 지우기")}
              confirm={t("{n}수 지우기", { n: countNodes(raw) + 1 })}
              onConfirm={s.deleteNode}
              icon
            />
          </div>
        )}
      </div>

      <form
        className="stmoves"
        onSubmit={(e) => {
          e.preventDefault();
          if (s.addText(text)) setText("");
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("수순 넣기: h8 i9 j10 (지금 마디부터)")}
          aria-label={t("수순 글")}
        />
        <button type="submit" className="stbtn" disabled={!text.trim()}>
          {t("넣기")}
        </button>
        <button
          type="button"
          className="stbtn stbtn--ghost"
          onClick={s.addBoardLine}
          title={t("보드 탭에 놓인 수순을 뿌리부터 넣습니다")}
        >
          {t("보드의 수순 넣기")}
        </button>
      </form>

      <section className="sttree" aria-label={t("트리")}>
        <header className="sttree__head">
          <h3 className="sttree__title">{t("수순")}</h3>
          <span className="sttree__meta tnum">
            {t("{n}수 · 학습자가 둘 수 {k}개", {
              n: countNodes(lesson.root),
              k: learnerMoves(lesson.root, lesson.quiz.side),
            })}
          </span>
        </header>
        <TreeView root={shown} path={path} size={SIZE} onGo={s.go} />
        {moves.length > 0 && <p className="sttree__line tnum">{movesText(moves)}</p>}
      </section>
    </section>
  );
}

function IconBtn({
  icon,
  label,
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
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon d={icon} className="icon" />
    </button>
  );
}

// ── 오른쪽: 검사기 ───────────────────────────────────────────────────

type Tab = "note" | "lesson" | "check";

export function LessonInspector({ lesson, issues }: { lesson: Lesson; issues: Issue[] }) {
  const [tab, setTab] = useState<Tab>("note");
  const errors = issues.filter((i) => i.level === "error").length;
  return (
    <aside className="stinspect" aria-label={t("검사기")}>
      <div className="sttabs" role="tablist" aria-label={t("검사기")}>
        {(["note", "lesson", "check"] as const).map((x) => (
          <button
            key={x}
            type="button"
            role="tab"
            className="sttabs__tab"
            data-tab={x}
            aria-selected={tab === x}
            onClick={() => setTab(x)}
          >
            {x === "note" ? t("해설") : x === "lesson" ? t("레슨") : t("검사")}
            {x === "check" && issues.length > 0 && (
              <span className="sttabs__count tnum" data-bad={errors ? "" : undefined}>
                {issues.length}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="stinspect__body">
        {tab === "note" ? (
          <NoteTab lesson={lesson} />
        ) : tab === "lesson" ? (
          <LessonTab lesson={lesson} />
        ) : (
          <IssueList issues={issues} />
        )}
      </div>
    </aside>
  );
}

/** 해설 탭 — 이 수(평가 · 쓰임) → 쓰기(두 언어) → 학습자 화면(실시간). */
function NoteTab({ lesson }: { lesson: Lesson }) {
  const s = useStudio();
  const found = lessonOf(s.file, lesson.id)!;
  const kind = found.course.kind ?? "free";
  const { path, raw, moves, learnerToMove } = useCursor(lesson);
  const [lang, setLang] = useState<"ko" | "en">("ko");
  const committed = textOf(raw.comment, lang);
  const own = lang === "ko" ? ko(raw.comment) : en(raw.comment);
  const [live, setLive] = useState<{ key: string; text: string } | null>(null);
  const key = `${lesson.id}:${path.join(".")}:${lang}`;
  // 미리보기 글 — 치는 중이면 그 글, 아니면 들인 글. 영어가 비면 학습자에게는 한국어가 보인다(그대로).
  const shownText =
    live?.key === key ? live.text || (lang === "en" ? ko(raw.comment) : "") : committed;
  const missingEn = !!ko(raw.comment) && !en(raw.comment);
  const isRoot = path.length === 0;
  // 지금 마디(방금 둔 수)를 누가 뒀나 — 학습자 수면 «왜 이 수인가», 상대 수면 «무엇을 노리나».
  const byLearner = !isRoot && !learnerToMove;
  const placeholder = isRoot
    ? t("레슨을 열면 처음 보이는 글입니다. 위의 단락 머리로 틀을 잡으세요")
    : raw.role === "trap"
      ? t("그럴듯하지만 왜 나쁜 수인가요?")
      : raw.role === "refute"
        ? t("어떻게 응징하나요?")
        : byLearner
          ? t("왜 이 수인가요? 노림과 위협을 적어 주세요")
          : t("상대는 무엇을 노리나요? 학습자가 볼 것을 적어 주세요");

  /** 미리보기의 좌표 칩 — 지금 수순과 그 주 변화에서 그 수를 찾아 간다. */
  const onCoord = (m: Move) => {
    for (let i = 0; i < moves.length; i++)
      if (sameMove(moves[i]!, m)) return s.go(path.slice(0, i + 1));
    let p = [...path];
    for (let n = raw; n.children[0]; n = n.children[0]) {
      p = [...p, 0];
      if (sameMove(n.children[0].move, m)) return s.go(p);
    }
  };

  return (
    <div className="stnote" data-k="studio-note">
      <section className="stcard stnode">
        <header className="stnode__head">
          <span
            className="stnode__stone"
            data-side={moves.length % 2 ? "black" : "white"}
            hidden={isRoot}
          />
          <span className="stnode__where tnum">
            {isRoot ? t("첫 화면") : whereText(moves, SIZE)}
          </span>
          <span className="stnode__who">
            {isRoot ? t("레슨을 열면 보이는 글") : byLearner ? t("학습자의 수") : t("상대의 수")}
          </span>
        </header>
        {!isRoot && (
          <>
            <div className="stnode__row">
              <span className="stnode__label">{t("평가")}</span>
              <div className="stmarks" role="radiogroup" aria-label={t("평가 기호")}>
                {MARKS.map((mk: JosekiMark) => (
                  <button
                    key={mk}
                    type="button"
                    role="radio"
                    aria-checked={raw.mark === mk}
                    title={MARK_LABEL[mk]}
                    aria-label={`${mk} ${MARK_LABEL[mk]}`}
                    className="stmark"
                    data-quality={mk.includes("?") && mk !== "!?" ? "bad" : "good"}
                    onClick={() => s.setNodeMark(raw.mark === mk ? null : mk)}
                  >
                    {mk}
                  </button>
                ))}
              </div>
            </div>
            <div className="stnode__row">
              <span className="stnode__label">{t("쓰임")}</span>
              <div className="stmarks" role="group" aria-label={t("갈래 쓰임")}>
                {ROLES.map((r: JosekiRole) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={raw.role === r}
                    className="stmark stmark--role"
                    data-role={r}
                    onClick={() => s.setNodeRole(raw.role === r ? null : r)}
                  >
                    {t(ROLE_LABEL[r])}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </section>

      <section className="stcard stwrite">
        <header className="stwrite__head">
          <Segmented
            label={t("해설 언어")}
            value={lang}
            options={[
              { value: "ko", label: "한국어", lang: "ko" },
              { value: "en", label: "English", lang: "en" },
            ]}
            onChange={setLang}
          />
          {missingEn && (
            <span className="stwrite__missing" data-k="studio-missing-en">
              {t("영어 없음")}
            </span>
          )}
        </header>
        <CommentEditor
          key={key}
          value={own}
          lang={lang}
          label={t("해설")}
          placeholder={placeholder}
          sections={TEMPLATES[kind].sections.map((h) => h[lang])}
          skeleton={isRoot ? skeleton(kind, lang) : undefined}
          onCommit={(v) => s.setNodeText(lang, v)}
          onDraft={(text) => setLive({ key, text })}
        />
        <p className="stwrite__hint">
          {t("판을 누르면 좌표(h8)가 들어갑니다. **굵게**, *기울임*, 줄 앞 하이픈은 목록")}
        </p>
      </section>

      <section className="stpreview" aria-label={t("학습자 화면")}>
        <h3 className="stpreview__title">
          {t("학습자 화면")}
          <span className="stpreview__mode">{t("살펴보기")}</span>
        </h3>
        <div data-k="studio-live-preview">
          <Coach side={moves.length % 2 === 0 ? "black" : "white"} where={whereText(moves, SIZE)}>
            <div className="jcomment">
              {raw.role && (
                <span className="jtree__role" data-role={raw.role}>
                  {t(ROLE_LABEL[raw.role])}
                </span>
              )}
              <JosekiComment
                text={shownText || (isRoot ? textOf(lesson.summary, lang) : t("해설이 없습니다."))}
                onCoord={onCoord}
              />
            </div>
          </Coach>
        </div>
      </section>
    </div>
  );
}

/** 레슨 탭 — id · 제목 · 요약 · 학습자 · 코스, 차례 · 사본 · 링크 · 지우기. */
function LessonTab({ lesson }: { lesson: Lesson }) {
  const s = useStudio();
  const found = lessonOf(s.file, lesson.id)!;
  const [copied, setCopied] = useState(false);
  const copyLink = async () => {
    const url = lessonUrl(location.origin, import.meta.env.BASE_URL, lesson.id, "browse");
    // 클립보드를 쓸 수 없는 곳(보안 맥락이 아님 · 권한 거부)에서는 직접 복사하게 시트로 보여 준다.
    if (await copyOrShow(url, t("이 레슨의 링크입니다. 복사해 쓰세요"))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };
  return (
    <div className="stform" data-k="studio-lesson-props">
      <label className="sfield">
        <span className="sfield__label">{t("레슨 id")}</span>
        <DraftField
          key={`lid:${lesson.id}`}
          label={t("레슨 id")}
          value={lesson.id}
          check={(v) => {
            const why = idProblem(v, lesson.id, lessonIds(s.file));
            return why ? t(why) : null;
          }}
          onCommit={(v) => s.patchLesson(lesson.id, { id: v })}
        />
      </label>
      <p className="stform__note">
        {t("id 는 링크 주소(?lesson=)이자 사용자 진도의 열쇠입니다. 배포한 뒤에는 바꾸지 마세요")}
      </p>
      <TextPair
        label={t("제목")}
        ko={ko(lesson.title)}
        en={en(lesson.title)}
        onCommit={(lang, v) => s.patchLesson(lesson.id, { title: withLang(lesson.title, lang, v) })}
      />
      <TextPair
        label={t("요약")}
        multiline
        rows={2}
        ko={ko(lesson.summary)}
        en={en(lesson.summary)}
        onCommit={(lang, v) =>
          s.patchLesson(lesson.id, { summary: withLang(lesson.summary, lang, v) })
        }
      />
      <div className="sfield">
        <span className="sfield__label">{t("학습자")}</span>
        <Segmented
          label={t("학습자")}
          value={lesson.quiz.side}
          options={[
            { value: "black", label: t("흑") },
            { value: "white", label: t("백") },
          ]}
          onChange={(side) => s.patchLesson(lesson.id, { quiz: { side } })}
        />
      </div>
      <label className="sfield">
        <span className="sfield__label">{t("코스")}</span>
        <select
          className="stselect"
          value={found.course.id}
          onChange={(e) => s.moveLessonToCourse(lesson.id, e.target.value)}
        >
          {s.file.courses.map((c) => (
            <option key={c.id} value={c.id}>
              {nameOf(c)}
            </option>
          ))}
        </select>
      </label>
      <div className="stactions">
        <button
          type="button"
          className="stbtn"
          disabled={found.index <= 0}
          onClick={() => s.shiftLesson(lesson.id, -1)}
        >
          <Icon d={ICON.up} className="icon" />
          {t("위로")}
        </button>
        <button
          type="button"
          className="stbtn"
          disabled={found.index >= found.course.lessons.length - 1}
          onClick={() => s.shiftLesson(lesson.id, 1)}
        >
          <Icon d={ICON.down} className="icon" />
          {t("아래로")}
        </button>
        <button type="button" className="stbtn" onClick={() => s.copyLesson(lesson.id)}>
          <Icon d={ICON.copy} className="icon" />
          {t("사본 만들기")}
        </button>
        <button type="button" className="stbtn" onClick={() => void copyLink()}>
          <Icon d={ICON.link} className="icon" />
          {copied ? t("링크를 복사했습니다") : t("링크 복사")}
        </button>
      </div>
      <div className="stactions stactions--danger">
        <DangerButton
          label={t("레슨 지우기")}
          confirm={t("{n}수와 함께 지우기", { n: countNodes(lesson.root) })}
          onConfirm={() => s.deleteLesson(lesson.id)}
        />
      </div>
    </div>
  );
}

/** 레슨 미리 보기 — 배포했을 때의 살펴보기 · 학습 화면 그대로(진도는 남지 않는다). */
export function LessonPreview({ lesson }: { lesson: Lesson }) {
  const s = useStudio();
  const found = lessonOf(s.file, lesson.id)!;
  const [mode, setMode] = useState<"browse" | "learn">("learn");
  return (
    <div className="stpreviewfull" data-k="studio-preview">
      <div className="stpreviewfull__bar">
        <button type="button" className="stbtn stbtn--tonal" onClick={() => s.setPreview(false)}>
          {t("미리 보기 닫기")}
        </button>
        <span className="stform__note">{t("배포했을 때의 화면입니다. 진도는 남지 않습니다")}</span>
      </div>
      <LessonView
        course={found.course}
        lesson={lesson}
        index={found.index}
        next={null}
        mode={mode}
        onMode={setMode}
        onBack={() => s.setPreview(false)}
        onNext={() => undefined}
        preview
      />
    </div>
  );
}
