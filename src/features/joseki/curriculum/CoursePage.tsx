import type { ReactNode } from "react";
import {
  courseOpenings,
  courseSide,
  courseStats,
  doneCount,
  relatedCourses,
} from "../../../core/curriculum/catalog";
import { mainLine, textOf, type Course } from "../../../core/curriculum/schema";
import { t } from "../../../i18n/i18n";
import { MiniBoard } from "../../../components/MiniBoard";
import { Icon } from "../../../components/icons";
import { ICON } from "../../../components/icon-paths";
import { useStagger } from "../../../components/useStagger";
import { JosekiComment } from "../JosekiComment";
import { CourseTags, Meter, StatLine } from "./catalogUi";
import { KIND_LABEL, LEVEL_LABEL, SIDE_LABEL, openingName, plain, thumbOf } from "./catalogText";

/**
 * 코스 한 장 — 체스닷컴 코스 페이지의 세 덩이(계획 §1).
 *
 *   - **머리**: 큰 썸네일 · 꼬리표 · 제목 · 수치 한 줄 · 「시작」 · 설명.
 *   - **옆 칸**(넓은 화면 오른쪽, 좁으면 머리 아래): 코스 정보 표(수준 · 유형 · 주형 · 관점 · 레슨 · 시간 ·
 *     도전 · 갱신일), 진도, 관련 코스. 주형을 누르면 주형 도감의 그 칸으로.
 *   - **레슨 목록**: 번호 · 썸네일 · 제목 · 요약, 끝낸 레슨은 ✓ 와 최고 점수, 다음에 할 레슨은 강조.
 *
 * `.lessonlist__item[data-lesson]` · `[data-k="course-start"]` 는 스모크가 집는 자리다.
 */
export function CoursePage({
  course,
  courses,
  lang,
  progress,
  onBack,
  onLesson,
  onCourse,
  onOpening,
}: {
  course: Course;
  courses: readonly Course[];
  lang: "ko" | "en";
  progress: Readonly<Record<string, { best: number } | undefined>>;
  onBack: () => void;
  onLesson: (id: string) => void;
  onCourse: (id: string) => void;
  onOpening: (abbr: string) => void;
}) {
  const lessons = course.lessons;
  const stagger = useStagger(`course-${course.id}`);
  const done = doneCount(course, progress);
  const stats = courseStats(course);
  const ops = courseOpenings(course);
  const related = relatedCourses(courses, course);
  // 「시작」은 아직 안 한 첫 레슨으로 — 다 했으면 첫 레슨부터 다시.
  const target = lessons.find((l) => !progress[l.id]) ?? lessons[0];
  const cta =
    done === 0 ? t("시작") : done < lessons.length ? t("이어서 배우기") : t("처음부터 다시");
  return (
    <div className="cur cur--course" data-k="course" data-course={course.id}>
      <nav className="cur__bar">
        <button
          type="button"
          className="iconbtn iconbtn--back"
          aria-label={t("커리큘럼으로 돌아가기")}
          onClick={onBack}
        >
          <Icon d={ICON.back} />
        </button>
        <span className="cur__crumb">
          {t("공식 커리큘럼")}
          <span aria-hidden="true"> › </span>
          {t(LEVEL_LABEL[course.level])}
        </span>
      </nav>

      <div className="coursepage">
        <header className="coursehero">
          <div className="coursehero__art">
            <MiniBoard moves={thumbOf(course, progress)} />
          </div>
          <div className="coursehero__text">
            <CourseTags course={course} max={4} side />
            <h2 className="coursehero__title">{textOf(course.title, lang)}</h2>
            <StatLine course={course} />
            {target && (
              <div className="coursehero__actions">
                <button
                  type="button"
                  className="cta"
                  data-k="course-start"
                  onClick={() => onLesson(target.id)}
                >
                  <Icon d={ICON.play} className="icon" />
                  {cta}
                </button>
                {done > 0 && <Meter done={done} total={lessons.length} />}
              </div>
            )}
          </div>
          {textOf(course.summary, lang) && (
            <div className="coursehero__summary">
              <JosekiComment text={textOf(course.summary, lang)} />
            </div>
          )}
        </header>

        <aside className="courseside" aria-label={t("코스 정보")}>
          <section className="courseside__card">
            <h3 className="courseside__title">{t("코스 정보")}</h3>
            <dl className="facts">
              <Fact label={t("수준")}>{t(LEVEL_LABEL[course.level])}</Fact>
              {course.kind && <Fact label={t("유형")}>{t(KIND_LABEL[course.kind])}</Fact>}
              {ops.length > 0 && (
                <Fact label={t("주형")}>
                  <span className="facts__ops">
                    {ops.map((o) => (
                      <button
                        key={o}
                        type="button"
                        className="facts__op"
                        data-opening={o}
                        onClick={() => onOpening(o)}
                      >
                        <span className="tnum">{o}</span> {openingName(o)}
                      </button>
                    ))}
                  </span>
                </Fact>
              )}
              <Fact label={t("관점")}>{t(SIDE_LABEL[courseSide(course)])}</Fact>
              <Fact label={t("레슨")}>{t("{n}개", { n: stats.lessons })}</Fact>
              <Fact label={t("예상 시간")}>{t("약 {n}분", { n: stats.minutes })}</Fact>
              <Fact label={t("도전")}>{t("{n}개", { n: stats.challenges })}</Fact>
              {course.updated && <Fact label={t("갱신")}>{course.updated}</Fact>}
            </dl>
            <div className="courseside__progress">
              <span className="courseside__plabel">{t("진도")}</span>
              <Meter done={done} total={lessons.length} always />
            </div>
          </section>
          {related.length > 0 && (
            <section className="courseside__card">
              <h3 className="courseside__title">{t("관련 코스")}</h3>
              <ul className="related">
                {related.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      className="related__item"
                      data-related={r.id}
                      onClick={() => onCourse(r.id)}
                    >
                      <MiniBoard className="related__thumb" moves={thumbOf(r)} />
                      <span className="related__body">
                        <span className="related__title">{textOf(r.title, lang)}</span>
                        <span className="related__meta">
                          {t(LEVEL_LABEL[r.level])}
                          {r.kind && ` · ${t(KIND_LABEL[r.kind])}`}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>

        <section className="courselessons" aria-label={t("레슨")}>
          <h3 className="courselessons__title">
            {t("레슨")} <span className="courselessons__count tnum">{lessons.length}</span>
          </h3>
          <ol className={"cards lessonlist" + stagger}>
            {lessons.map((l, i) => {
              const p = progress[l.id];
              const next = l.id === target?.id && done < lessons.length;
              return (
                <li key={l.id}>
                  <button
                    type="button"
                    className="card lessonlist__item"
                    data-lesson={l.id}
                    data-done={p ? "" : undefined}
                    data-next={next ? "" : undefined}
                    onClick={() => onLesson(l.id)}
                  >
                    <span className="lessonlist__step tnum" aria-hidden="true">
                      {p ? <Icon d={ICON.check} className="icon" /> : i + 1}
                    </span>
                    <MiniBoard className="card__thumb" moves={mainLine(l.root)} />
                    <span className="card__body">
                      <span className="card__title">{textOf(l.title, lang)}</span>
                      <span className="card__text">{plain(textOf(l.summary, lang))}</span>
                      {p && (
                        <span className="card__done tnum">
                          <Icon d={ICON.check} className="icon card__check" />
                          {t("최고 {n}점", { n: p.best })}
                        </span>
                      )}
                    </span>
                    <Icon d={ICON.next} className="icon card__chev" />
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="facts__row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
