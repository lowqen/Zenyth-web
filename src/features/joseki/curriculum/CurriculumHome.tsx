import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { continueCourse, doneCount } from "../../../core/curriculum/catalog";
import { findLesson, textOf } from "../../../core/curriculum/schema";
import { useCurriculum } from "../../../data/curriculum";
import { msg, t, useLang } from "../../../i18n/i18n";
import { MiniBoard } from "../../../components/MiniBoard";
import { Icon } from "../../../components/icons";
import { ICON } from "../../../components/icon-paths";
import { Segmented } from "../../../components/controls";
import { LessonView } from "./LessonView";
import { useAdminTools } from "../admin";
import { AllCourses, OpeningAtlas, PathView } from "./CatalogViews";
import { CoursePage } from "./CoursePage";
import { Meter } from "./catalogUi";
import { thumbOf } from "./catalogText";

/**
 * 공식 정석 커리큘럼 — 코스 목록 · 코스 · 레슨 세 층(docs/engineering-notes.md §6 화면). 모든 사용자에게 읽기
 * 전용이다. 고치는 길은 관리자의 내보내기(정석 편집기)와 저장소 커밋뿐이다.
 *
 * **배치는 체스닷컴 레슨을 따른다**(UI 개편): 맨 위는 그림 · 제목 · 한 줄의 머리와 썸네일 카드 목록,
 * 코스를 누르면 큰 썸네일 · 제목 · 설명 · 「시작」 단추의 머리와 레슨 카드 목록, 레슨은 판 + 오른쪽
 * 칸(`LessonView`). 글의 내용은 관리자가 채우므로 화면은 «구조»만 정한다 — 제목 · 요약 · 레벨 · 수순이
 * 비어 있어도 무너지지 않는다.
 *
 * **열린 층은 주소가 정한다** — 코스 `/joseki?course=<id>`, 레슨 `/joseki?lesson=<id>`(학습으로 바로
 * 열려면 `&mode=learn`). 링크로 주고받을 수 있고, 새로고침해도 그 자리이며, 브라우저 «뒤로»가 한 층
 * 위로 간다. 레슨의 ← 는 그 레슨의 코스로, 코스의 ← 는 목록으로.
 */

type View = "path" | "openings" | "all";
const VIEWS: readonly View[] = ["path", "openings", "all"];
const VIEW_LABEL: Record<View, string> = {
  path: msg("학습 경로"),
  openings: msg("주형 도감"),
  all: msg("전체 코스"),
};
const asView = (v: string | null): View =>
  (VIEWS as readonly string[]).includes(v ?? "") ? (v as View) : "path";

export function CurriculumHome() {
  const lang = useLang((s) => s.lang);
  const status = useCurriculum((s) => s.status);
  const file = useCurriculum((s) => s.file);
  const error = useCurriculum((s) => s.error);
  const progress = useCurriculum((s) => s.progress);
  const [params, setParams] = useSearchParams();
  const admin = useAdminTools((a) => a.on);
  const navigate = useNavigate();
  const open = params.get("lesson");
  const courseId = params.get("course");
  const mode = params.get("mode") === "learn" ? "learn" : "browse";
  const view = asView(params.get("view"));
  /** 홈의 보기(`view` · `opening`)는 코스에 들어가도 주소에 남긴다 — 코스의 ← 가 온 보기로 돌아가게. */
  const keep = (p: Record<string, string>): Record<string, string> => {
    const out = { ...p };
    const v = params.get("view");
    const o = params.get("opening");
    if (v) out.view = v;
    if (o) out.opening = o;
    return out;
  };
  /** 층을 옮기는 것은 기록에 남긴다(뒤로 = 한 층 위). 모드 · 보기 바꾸기는 기록을 늘리지 않는다. */
  const openLesson = (id: string) => setParams({ lesson: id });
  const openCourse = (id: string) => setParams(keep({ course: id }));
  const setView = (v: View) => setParams(v === "path" ? {} : { view: v }, { replace: true });
  const setMode = (m: "browse" | "learn") =>
    open &&
    setParams(m === "learn" ? { lesson: open, mode: m } : { lesson: open }, { replace: true });

  useEffect(() => {
    void useCurriculum.getState().load();
  }, []);

  if (status !== "ready" || !file) {
    return (
      <div className="cur">
        <section className="panel" aria-busy={status === "loading" || undefined}>
          <h2 className="panel__title">{t("공식 커리큘럼")}</h2>
          <p className="panel__hint" role={error ? "alert" : undefined}>
            {error ? t(error) : t("커리큘럼을 받는 중입니다…")}
          </p>
          {error && (
            <div className="panel__actions">
              <button
                type="button"
                onClick={() => {
                  useCurriculum.setState({ status: "idle" });
                  void useCurriculum.getState().load();
                }}
              >
                {t("다시 시도")}
              </button>
            </div>
          )}
        </section>
      </div>
    );
  }

  const found = open ? findLesson(file, open) : null;
  if (found) {
    const list = found.course.lessons;
    const at = list.findIndex((l) => l.id === found.lesson.id);
    const next = list[at + 1] ?? null;
    return (
      <LessonView
        key={found.lesson.id}
        course={found.course}
        lesson={found.lesson}
        index={at}
        next={next}
        mode={mode}
        onMode={setMode}
        onBack={() => openCourse(found.course.id)}
        onNext={() => next && openLesson(next.id)}
      />
    );
  }

  const course = courseId ? file.courses.find((c) => c.id === courseId) : undefined;
  if (course) {
    return (
      <CoursePage
        key={course.id}
        course={course}
        courses={file.courses}
        lang={lang}
        progress={progress}
        onBack={() => setParams(keep({}))}
        onLesson={openLesson}
        onCourse={openCourse}
        onOpening={(o) => setParams({ view: "openings", opening: o })}
      />
    );
  }

  const lessonCount = file.courses.reduce((n, c) => n + c.lessons.length, 0);
  const doneLessons = file.courses.reduce((n, c) => n + doneCount(c, progress), 0);
  const resume = continueCourse(file.courses, progress);
  const viewProps = { courses: file.courses, lang, progress, onOpen: openCourse };

  return (
    <div className="cur cat" data-k="curriculum" data-view={view}>
      <header className="cat__head">
        <BooksArt />
        <div className="cat__headtext">
          {/* «공식 커리큘럼» 제목은 걷었다 — 페이지 제목(정석)과 바로 위 세그먼트가 이미 말한다(앱 M2). */}
          <p className="cur__lead">{t("정해진 차례대로 오프닝 정석을 배웁니다")}</p>
          <p className="cat__stats tnum">
            <span>{t("코스 {n}개", { n: file.courses.length })}</span>
            <span>{t("레슨 {n}개", { n: lessonCount })}</span>
            {doneLessons > 0 && <span>{t("{n}개 완료", { n: doneLessons })}</span>}
          </p>
        </div>
        {admin && (
          <button
            type="button"
            className="textbtn cat__admin"
            data-k="open-studio"
            onClick={() => navigate("/joseki/studio")}
          >
            {t("커리큘럼 편집")}
          </button>
        )}
      </header>
      {(open || courseId) && (
        <p className="cur__notice" role="alert" data-k="lesson-missing">
          {t("레슨 «{id}» 을(를) 찾지 못했습니다. 아래 목록에서 고르세요.", {
            id: open ?? courseId ?? "",
          })}
        </p>
      )}
      {resume && (
        <button
          type="button"
          className="resume"
          data-k="resume"
          onClick={() => openCourse(resume.id)}
        >
          <MiniBoard className="resume__thumb" moves={thumbOf(resume, progress)} />
          <span className="resume__body">
            <span className="resume__label">{t("이어서 학습")}</span>
            <span className="resume__title">{textOf(resume.title, lang)}</span>
            <Meter done={doneCount(resume, progress)} total={resume.lessons.length} />
          </span>
          <span className="resume__go">
            <Icon d={ICON.play} className="icon" />
          </span>
        </button>
      )}
      {file.courses.length === 0 ? (
        <p className="cur__empty">{t("아직 실린 코스가 없습니다.")}</p>
      ) : (
        <>
          <div className="cat__views">
            <Segmented
              label={t("커리큘럼 보기")}
              value={view}
              options={VIEWS.map((v) => ({ value: v, label: t(VIEW_LABEL[v]) }))}
              onChange={setView}
            />
          </div>
          {view === "path" && <PathView {...viewProps} />}
          {view === "openings" && (
            <OpeningAtlas
              {...viewProps}
              selected={params.get("opening")}
              onSelect={(o) =>
                setParams(o ? { view: "openings", opening: o } : { view: "openings" }, {
                  replace: true,
                })
              }
            />
          )}
          {view === "all" && <AllCourses {...viewProps} />}
        </>
      )}
    </div>
  );
}

/**
 * 목록 머리의 그림 — 쌓인 책 세 권과 그 위의 흑백 돌(체스닷컴 오프닝 화면의 책 더미 자리). 색은 판 · 돌
 * 토큰이라 다크에서도 같은 결로 바뀐다. 장식이라 낭독기에는 숨긴다.
 */
function BooksArt() {
  return (
    <svg className="cur__art" viewBox="0 0 96 80" aria-hidden="true">
      <rect className="books__c" x="14" y="58" width="68" height="14" rx="3" />
      <rect className="books__page" x="18" y="62" width="60" height="3" rx="1" />
      <rect className="books__b" x="9" y="44" width="72" height="14" rx="3" />
      <rect className="books__page" x="13" y="48" width="64" height="3" rx="1" />
      <rect className="books__a" x="17" y="30" width="64" height="14" rx="3" />
      <rect className="books__page" x="21" y="34" width="56" height="3" rx="1" />
      <circle className="books__black" cx="40" cy="20" r="9" />
      <circle className="books__white" cx="59" cy="21" r="9" />
    </svg>
  );
}
