import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { auditCurriculum, errorsOf, type Issue } from "../../../core/curriculum/audit";
import { lessonOf, nameOf } from "../../../core/curriculum/edit";
import { formatCurriculum } from "../../../core/curriculum/format";
import { t } from "../../../i18n/i18n";
import { useAdminTools } from "../admin";
import { useJosekiStore } from "../josekiStore";
import { Icon } from "../../../components/icons";
import { ICON } from "../../../components/icon-paths";
import { KIND_LABEL, LEVEL_LABEL } from "../curriculum/catalogText";
import { CourseInspector, CourseWorkspace } from "./StudioCourse";
import { LessonInspector, LessonPreview, LessonWorkspace } from "./StudioLesson";
import { IssueList } from "./StudioParts";
import { ReviewHome, ReviewInspector, ReviewWorkspace } from "./StudioReview";
import { useReview } from "./reviewStore";
import { StudioWizard } from "./StudioWizard";
import { contentOf, useStudio } from "./studioStore";

/**
 * 커리큘럼 스튜디오(`/joseki/studio`) — 관리자가 공식 정석 커리큘럼 **전체**를 한 화면에서 만든다(정석 확장 P2).
 *
 *   머리: 되돌리기 · 검사 배지 · 파일 메뉴 · 저장(내려받기) · «새 오프닝»(마법사, `StudioWizard`).
 *   세 칸: 왼쪽 목록(찾기 · 수준 점 · 오류 점) | 가운데 작업대(레슨은 판 · 툴바 · 트리, 코스는 정보 · 분류 ·
 *   레슨 카드) | 오른쪽 검사기(레슨은 [해설 | 레슨 | 검사] · 학습자 화면 실시간 미리보기, 코스는 정석 홈 카드
 *   미리보기). 아무것도 고르지 않으면 개요(수치 · 새 오프닝 · 검사 · 배포). `pnpm studio` 로 띄우면 목록 위에
 *   «검토»가 생겨 이 PC 의 초안(`content/joseki/drafts/`)을 배포본과의 차이 · 엔진 사실 · 검사와 함께 보고 승인한다
 *   (`StudioReview`, 정석 확장 P3).
 *
 * 검사는 배포 시험과 같은 함수(`auditCurriculum`)라 여기서 오류가 0 이면 `pnpm test` 도 통과한다. 고친 것은 이
 * 브라우저에 초안으로 저절로 남고, 내보내기는 파일 내려받기 또는 (개발 서버면) 저장소에 바로 쓰기다. 배포 절차는
 * docs/공식-정석-관리.md.
 *
 * `?import=<내 정석 id>` 로 열면(정석 편집기의 «레슨으로 보내기») 어느 코스에 넣을지 묻는다.
 */
export function CurriculumStudio() {
  const admin = useAdminTools((a) => a.on);
  const setAdmin = useAdminTools((a) => a.set);
  const navigate = useNavigate();
  if (!admin) {
    return (
      <div className="studio">
        <section className="panel" data-k="studio-gate">
          <h2 className="panel__title">{t("커리큘럼 스튜디오")}</h2>
          <p className="panel__hint">
            {t(
              "공식 정석 커리큘럼을 만드는 관리자 도구입니다. 배포는 저장소에 쓸 권한이 있어야 합니다",
            )}
          </p>
          <div className="panel__actions">
            <button type="button" className="button--tonal" onClick={() => setAdmin(true)}>
              {t("관리자 도구 켜기")}
            </button>
            <button type="button" onClick={() => navigate("/joseki")}>
              {t("정석으로")}
            </button>
          </div>
        </section>
      </div>
    );
  }
  return <Studio />;
}

function Studio() {
  const s = useStudio();
  const review = useReview((r) => r.open);
  const navigate = useNavigate();
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void useStudio.getState().load();
    void useReview.getState().probe();
  }, []);

  // 되돌리기 · 다시 하기 단축키(입력칸 밖에서).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return;
      e.preventDefault();
      if (e.shiftKey) useStudio.getState().redoEdit();
      else useStudio.getState().undoEdit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 창을 닫으려 할 때 초안이 아직 안 남았으면 묻는다.
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (useStudio.getState().undo.length > 0 && useStudio.getState().draftAt === null)
        e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);

  const issues = useMemo(() => auditCurriculum(s.file, s.published), [s.file, s.published]);
  const errors = errorsOf(issues).length;
  const warns = issues.length - errors;
  const changed = useMemo(
    () => !s.published || contentOf(s.published) !== contentOf(s.file),
    [s.file, s.published],
  );

  if (s.status !== "ready") {
    return (
      <div className="studio">
        <section className="panel" aria-busy="true">
          <p className="panel__hint">{t("커리큘럼을 받는 중입니다…")}</p>
        </section>
      </div>
    );
  }

  const sel = s.sel;
  const lessonSel = sel.kind === "lesson" ? lessonOf(s.file, sel.id) : null;
  const courseSel = sel.kind === "course" ? s.file.courses.find((c) => c.id === sel.id) : undefined;

  const openFile = async (f: File | undefined) => {
    if (!f) return;
    s.importFile(await f.text());
    if (fileInput.current) fileInput.current.value = "";
  };
  const repo = s.repo === "yes";

  return (
    <div className="studio" data-k="studio">
      <header className="stbar">
        <button
          type="button"
          className="sticon"
          aria-label={t("정석으로")}
          title={t("정석으로")}
          onClick={() => navigate("/joseki")}
        >
          <Icon d={ICON.back} className="icon" />
        </button>
        <div className="stbar__title">
          <h1 className="studio__title">{t("커리큘럼 스튜디오")}</h1>
          <span
            className="stbar__state tnum"
            data-k="studio-state"
            data-changed={changed ? "" : undefined}
          >
            <span className="stbar__dot" aria-hidden="true" />
            {changed ? t("배포본과 다름") : t("배포본과 같음")}
            {s.draftAt ? ` · ${t("초안 저장됨")}` : ""}
            {s.published ? ` · ${t("배포본 {v}", { v: s.published.version })}` : ""}
          </span>
        </div>
        <div className="stbar__tools">
          <span className="sttool__group">
            <button
              type="button"
              className="sticon"
              aria-label={t("되돌리기")}
              title={`${t("되돌리기")} (Ctrl+Z)`}
              onClick={s.undoEdit}
              disabled={s.undo.length === 0}
            >
              <Icon d={ICON.undo} className="icon" />
            </button>
            <button
              type="button"
              className="sticon"
              aria-label={t("다시 하기")}
              title={`${t("다시 하기")} (Ctrl+Shift+Z)`}
              onClick={s.redoEdit}
              disabled={s.redo.length === 0}
            >
              <Icon d={ICON.redo} className="icon" />
            </button>
          </span>
          <button
            type="button"
            className={errors ? "stcheck is-bad" : warns ? "stcheck is-warn" : "stcheck"}
            data-k="studio-check"
            onClick={() => s.select({ kind: "home" })}
          >
            <span className="stcheck__dot" aria-hidden="true" />
            {errors
              ? t("오류 {e} · 경고 {w}", { e: errors, w: warns })
              : warns
                ? t("오류 없음 · 경고 {w}", { w: warns })
                : t("오류 없음")}
          </button>
          <FileMenu changed={changed} repo={repo} onOpenFile={() => fileInput.current?.click()} />
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => void openFile(e.target.files?.[0])}
          />
          {repo ? (
            <button
              type="button"
              className="stbtn stbtn--outline"
              data-k="studio-save"
              disabled={!changed}
              onClick={() => void s.saveToRepo()}
              title={t("public/joseki/curriculum.json 에 씁니다(개발 서버)")}
            >
              <Icon d={ICON.fileSave} className="icon" />
              {t("저장소에 저장")}
            </button>
          ) : (
            <button
              type="button"
              className="stbtn stbtn--outline"
              data-k="studio-download"
              onClick={s.download}
            >
              <Icon d={ICON.fileSave} className="icon" />
              {t("curriculum.json 내려받기")}
            </button>
          )}
          <button
            type="button"
            className="stbtn stbtn--primary"
            data-k="studio-new-opening"
            onClick={() => s.setWizard(true)}
          >
            <Icon d={ICON.add} className="icon" />
            {t("새 오프닝")}
          </button>
        </div>
      </header>
      {s.notice && (
        <p className="stnotice" role="status" data-k="studio-notice">
          <span>{s.notice}</span>
          <button
            type="button"
            className="sticon sticon--small"
            aria-label={t("닫기")}
            onClick={() => s.tell(null)}
          >
            <Icon d={ICON.close} className="icon" />
          </button>
        </p>
      )}
      <ImportPrompt />

      <div
        className="studio__body"
        data-sel={
          s.preview && lessonSel
            ? "preview"
            : sel.kind === "review"
              ? review
                ? "review"
                : "home"
              : sel.kind
        }
      >
        <Outline issues={issues} />
        {sel.kind === "review" ? (
          review ? (
            <>
              <ReviewWorkspace key={review.draft.id} open={review} />
              <ReviewInspector key={`i:${review.draft.id}`} open={review} />
            </>
          ) : (
            <ReviewHome />
          )
        ) : lessonSel && s.preview ? (
          <LessonPreview key={lessonSel.lesson.id} lesson={lessonSel.lesson} />
        ) : lessonSel ? (
          <>
            <LessonWorkspace key={lessonSel.lesson.id} lesson={lessonSel.lesson} />
            <LessonInspector
              key={`i:${lessonSel.lesson.id}`}
              lesson={lessonSel.lesson}
              issues={issues.filter((i) => i.lesson === lessonSel.lesson.id)}
            />
          </>
        ) : courseSel ? (
          <>
            <CourseWorkspace key={courseSel.id} course={courseSel} />
            <CourseInspector
              course={courseSel}
              issues={issues.filter((i) => i.course === courseSel.id && !i.lesson)}
            />
          </>
        ) : (
          <Overview issues={issues} repo={repo} errors={errors} warns={warns} />
        )}
      </div>
      <StudioWizard />
    </div>
  );
}

/** 파일 메뉴 — 자주 쓰지 않는 것(파일 열기 · 저장소 쓰기와 함께 내려받기 · 배포본으로 되돌리기). */
function FileMenu({
  changed,
  repo,
  onOpenFile,
}: {
  changed: boolean;
  repo: boolean;
  onOpenFile: () => void;
}) {
  const s = useStudio();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        setOpen(false);
        setAsking(false);
      }
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const close = () => {
    setOpen(false);
    setAsking(false);
  };
  return (
    <div className="stmenu" ref={box}>
      <button
        type="button"
        className="sticon"
        aria-label={t("파일 메뉴")}
        title={t("파일 메뉴")}
        aria-expanded={open}
        aria-haspopup="menu"
        data-k="studio-menu"
        onClick={() => setOpen(!open)}
      >
        <Icon d={ICON.more} className="icon" />
      </button>
      {open && (
        <div className="stmenu__panel" role="menu">
          <button
            type="button"
            role="menuitem"
            className="stmenu__item"
            onClick={() => {
              close();
              onOpenFile();
            }}
          >
            <Icon d={ICON.fileOpen} className="icon" />
            {t("파일 열기")}
          </button>
          {repo && (
            <button
              type="button"
              role="menuitem"
              className="stmenu__item"
              data-k="studio-download"
              onClick={() => {
                close();
                s.download();
              }}
            >
              <Icon d={ICON.fileSave} className="icon" />
              {t("curriculum.json 내려받기")}
            </button>
          )}
          <span className="stmenu__sep" role="separator" />
          {asking ? (
            <div className="stmenu__confirm">
              <span className="stform__note">
                {t("이 브라우저의 초안을 버리고 배포본으로 돌아갑니다")}
              </span>
              <span className="stactions">
                <button
                  type="button"
                  className="stbtn stbtn--danger"
                  onClick={() => {
                    close();
                    s.resetToPublished();
                  }}
                >
                  {t("초안 버리기")}
                </button>
                <button
                  type="button"
                  className="stbtn stbtn--ghost"
                  onClick={() => setAsking(false)}
                >
                  {t("취소")}
                </button>
              </span>
            </div>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="stmenu__item stmenu__item--danger"
              disabled={!changed}
              onClick={() => setAsking(true)}
            >
              <Icon d={ICON.restart} className="icon" />
              {t("배포본으로 되돌리기")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 코스 › 레슨 목록 — 찾기, 수준 점, 오류 점, 레슨 더하기. */
function Outline({ issues }: { issues: Issue[] }) {
  const s = useStudio();
  const reviewReady = useReview((r) => r.status === "ready");
  const pending = useReview((r) => r.list.filter((d) => d.status === "draft" && !d.broken).length);
  const [q, setQ] = useState("");
  const bad = useMemo(() => {
    const m = new Set<string>();
    for (const i of issues)
      if (i.level === "error") {
        if (i.lesson) m.add(`l:${i.lesson}`);
        if (i.course) m.add(`c:${i.course}`);
      }
    return m;
  }, [issues]);
  const sel = s.sel;
  const lessonCount = s.file.courses.reduce((n, c) => n + c.lessons.length, 0);
  const needle = q.trim().toLowerCase();
  const hit = (x: { id: string; title: Parameters<typeof nameOf>[0]["title"] }) =>
    !needle || nameOf(x).toLowerCase().includes(needle) || x.id.includes(needle);
  return (
    <nav className="stoutline" aria-label={t("코스와 레슨")}>
      <button
        type="button"
        className={`sout__home${sel.kind === "home" ? " is-sel" : ""}`}
        onClick={() => s.select({ kind: "home" })}
      >
        <span className="sout__name">{t("개요")}</span>
        <span className="tnum">
          {t("코스 {c} · 레슨 {l}", { c: s.file.courses.length, l: lessonCount })}
        </span>
      </button>
      {reviewReady && (
        <button
          type="button"
          className={`sout__home${sel.kind === "review" ? " is-sel" : ""}`}
          data-k="studio-review-open"
          onClick={() => {
            useReview.getState().close();
            s.select({ kind: "review" });
          }}
        >
          <span className="sout__name">{t("초안 검토")}</span>
          <span className="tnum">{pending ? t("대기 {n}", { n: pending }) : t("대기 없음")}</span>
        </button>
      )}
      <input
        className="stinput stoutline__find"
        type="search"
        value={q}
        placeholder={t("코스 · 레슨 찾기")}
        aria-label={t("코스 · 레슨 찾기")}
        onChange={(e) => setQ(e.target.value)}
      />
      <ol className="sout" data-k="studio-outline">
        {s.file.courses.map((c) => {
          const lessons = c.lessons.filter((l) => hit(l) || hit(c));
          if (!hit(c) && lessons.length === 0) return null;
          return (
            <li key={c.id} className="sout__course">
              <button
                type="button"
                className={`sout__row${sel.kind === "course" && sel.id === c.id ? " is-sel" : ""}`}
                data-course={c.id}
                data-bad={bad.has(`c:${c.id}`) || undefined}
                onClick={() => s.select({ kind: "course", id: c.id })}
              >
                <span
                  className="sout__level"
                  data-level={c.level}
                  title={t(LEVEL_LABEL[c.level])}
                />
                <span className="sout__name">{nameOf(c)}</span>
                <span className="sout__meta tnum">{c.lessons.length}</span>
              </button>
              {c.kind && <span className="sout__kind">{t(KIND_LABEL[c.kind])}</span>}
              <ol className="sout__lessons">
                {lessons.map((l) => (
                  <li key={l.id}>
                    <button
                      type="button"
                      className={`sout__row sout__row--lesson${sel.kind === "lesson" && sel.id === l.id ? " is-sel" : ""}`}
                      data-lesson={l.id}
                      data-bad={bad.has(`l:${l.id}`) || undefined}
                      onClick={() => s.select({ kind: "lesson", id: l.id })}
                    >
                      <span className="sout__num tnum">{c.lessons.indexOf(l) + 1}</span>
                      <span className="sout__name">{nameOf(l)}</span>
                    </button>
                  </li>
                ))}
                {!needle && (
                  <li>
                    <button type="button" className="sout__add" onClick={() => s.newLesson(c.id)}>
                      <Icon d={ICON.add} className="icon" />
                      {t("레슨")}
                    </button>
                  </li>
                )}
              </ol>
            </li>
          );
        })}
      </ol>
      <div className="stoutline__foot">
        <button type="button" className="stbtn" data-k="studio-new-course" onClick={s.newCourse}>
          <Icon d={ICON.add} className="icon" />
          {t("코스 추가")}
        </button>
      </div>
    </nav>
  );
}

/** 개요 — 수치 · 새 오프닝 · 검사 전체 · 배포 길잡이. */
function Overview({
  issues,
  repo,
  errors,
  warns,
}: {
  issues: Issue[];
  repo: boolean;
  errors: number;
  warns: number;
}) {
  const s = useStudio();
  const out = s.outgoing();
  const bytes = useMemo(() => new Blob([formatCurriculum(out)]).size, [out]);
  const lessons = s.file.courses.reduce((n, c) => n + c.lessons.length, 0);
  return (
    <section className="stwork stoverview" data-k="studio-home" aria-label={t("개요")}>
      <div className="ststats">
        <Stat label={t("코스")} value={s.file.courses.length} />
        <Stat label={t("레슨")} value={lessons} />
        <Stat label={t("오류")} value={errors} tone={errors ? "bad" : undefined} />
        <Stat label={t("경고")} value={warns} tone={warns ? "warn" : undefined} />
      </div>
      <button type="button" className="stcta" onClick={() => s.setWizard(true)}>
        <span className="stcta__icon" aria-hidden="true">
          <Icon d={ICON.add} className="icon" />
        </span>
        <span className="stcta__body">
          <span className="stcta__title">{t("새 오프닝 만들기")}</span>
          <span className="stcta__text">
            {t("유형 → 주형 → 수순 → 메모, 네 걸음이면 템플릿 해설이 든 레슨이 섭니다")}
          </span>
        </span>
        <Icon d={ICON.next} className="icon stcta__chev" />
      </button>
      <section className="stcard">
        <h2 className="stcard__title">{t("검사")}</h2>
        <IssueList issues={issues} empty={t("오류도 경고도 없습니다. 배포해도 됩니다")} />
      </section>
      <section className="stcard">
        <h2 className="stcard__title">{t("배포")}</h2>
        <p className="stform__note tnum">
          {t("다음 버전 {v} · {kb}KB", {
            v: out.version,
            kb: Math.max(1, Math.round(bytes / 1024)),
          })}
        </p>
        <ol className="studio__steps">
          {repo ? (
            <li>{t("«저장소에 저장»을 누르면 public/joseki/curriculum.json 에 씁니다")}</li>
          ) : (
            <li>
              {t(
                "«curriculum.json 내려받기»로 파일을 받습니다(이 브라우저의 초안은 그대로 남습니다)",
              )}
            </li>
          )}
          <li>
            {repo
              ? t("터미널에서 pnpm curriculum:publish 를 실행합니다")
              : t("저장소에서 pnpm curriculum:publish <받은 파일> 을 실행합니다")}
          </li>
          <li>
            {t(
              "검사 · 시험을 통과하면 커밋 · push 되고, 몇 분 뒤 웹과 Zenyth 앱이 새 커리큘럼을 받습니다",
            )}
          </li>
        </ol>
        {!repo && (
          <p className="stform__note">
            {t("pnpm studio 로 띄우면 이 화면에서 저장소 파일에 바로 씁니다")}
          </p>
        )}
      </section>
    </section>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "bad" | "warn" | undefined;
}) {
  return (
    <div className="ststat" data-tone={tone}>
      <span className="ststat__value tnum">{value}</span>
      <span className="ststat__label">{label}</span>
    </div>
  );
}

/** `?import=<내 정석 id>` — 그 정석을 어느 코스의 레슨으로 넣을지. */
function ImportPrompt() {
  const [params, setParams] = useSearchParams();
  const id = params.get("import");
  const list = useJosekiStore((x) => x.list);
  const loaded = useJosekiStore((x) => x.loaded);
  const courses = useStudio((x) => x.file.courses);
  const importTree = useStudio((x) => x.importTree);
  const newCourse = useStudio((x) => x.newCourse);
  const [course, setCourse] = useState("");
  useEffect(() => {
    if (id && !loaded) void useJosekiStore.getState().load();
  }, [id, loaded]);
  if (!id) return null;
  const tree = list.find((x) => x.id === id);
  const done = () => setParams({}, { replace: true });
  if (!tree) {
    return loaded ? (
      <p className="panel__hint" role="alert">
        {t("가져올 정석을 찾지 못했습니다")}{" "}
        <button type="button" className="linkish" onClick={done}>
          {t("닫기")}
        </button>
      </p>
    ) : null;
  }
  const target = course || courses[0]?.id || "";
  return (
    <div className="studio__import" data-k="studio-import">
      <span>{t("«{title}» 을(를) 레슨으로 넣을 코스", { title: tree.title })}</span>
      {courses.length ? (
        <select value={target} onChange={(e) => setCourse(e.target.value)} aria-label={t("코스")}>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {nameOf(c)}
            </option>
          ))}
        </select>
      ) : (
        <button type="button" onClick={newCourse}>
          {t("코스 추가")}
        </button>
      )}
      <button
        type="button"
        className="button--tonal"
        disabled={!target}
        onClick={() => {
          importTree(tree, target);
          done();
        }}
      >
        {t("넣기")}
      </button>
      <button type="button" onClick={done}>
        {t("취소")}
      </button>
    </div>
  );
}
