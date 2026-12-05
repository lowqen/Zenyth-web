import {
  courseOpenings,
  courseSide,
  courseStats,
  doneCount,
} from "../../../core/curriculum/catalog";
import { textOf, type Course, type Level } from "../../../core/curriculum/schema";
import { t } from "../../../i18n/i18n";
import { KIND_LABEL, LEVEL_LABEL, SIDE_LABEL, openingName, plain, thumbOf } from "./catalogText";
import { MiniBoard } from "../../../components/MiniBoard";
import { Icon } from "../../../components/icons";
import { ICON } from "../../../components/icon-paths";

/**
 * 정석 홈의 공통 조각 — 수준 · 유형 이름, 코스 카드, 진도 막대. 학습 경로 · 주형 도감 · 전체 코스 · 코스
 * 페이지가 같은 카드와 같은 말을 쓴다(한 화면에서 본 코스가 다른 화면에서도 같은 얼굴이게).
 */

export function LevelBadge({ level }: { level: Level }) {
  return (
    <span className="course__level" data-level={level}>
      {t(LEVEL_LABEL[level])}
    </span>
  );
}

/** 꼬리표 줄 — 수준 배지 · 유형 · 주형 이름. 유형 · 주형이 없으면 그 칸이 없다. */
export function CourseTags({
  course,
  max = 2,
  side = false,
}: {
  course: Course;
  max?: number;
  /** 관점도 붙인다(코스 머리 — 좁은 화면에서는 코스 정보 표가 없다). */
  side?: boolean;
}) {
  const ops = courseOpenings(course);
  return (
    <span className="ctags">
      <LevelBadge level={course.level} />
      {course.kind && <span className="ctags__kind">{t(KIND_LABEL[course.kind])}</span>}
      {ops.length > 0 && (
        <span className="ctags__ops">
          {ops.slice(0, max).map(openingName).join(" · ")}
          {ops.length > max ? ` +${ops.length - max}` : ""}
        </span>
      )}
      {side && <span className="ctags__side">{t(SIDE_LABEL[courseSide(course)])}</span>}
    </span>
  );
}

/** 체스닷컴 레슨 카드의 바닥 줄 — ▶ 시간 · ✓ 도전 · 레슨. */
export function StatLine({ course }: { course: Course }) {
  const s = courseStats(course);
  return (
    <span className="statline tnum">
      <span className="statline__item">
        <Icon d={ICON.play} className="icon statline__icon" />
        {t("약 {n}분", { n: s.minutes })}
      </span>
      <span className="statline__item">
        <Icon d={ICON.check} className="icon statline__icon" />
        {t("도전 {n}개", { n: s.challenges })}
      </span>
      <span className="statline__item">{t("레슨 {n}개", { n: s.lessons })}</span>
    </span>
  );
}

/**
 * 코스 카드 — 왼쪽 큰 썸네일, 오른쪽에 꼬리표 → 제목 → 두 줄 요약 → 바닥 줄(시간 · 도전 · 진도). 정보의
 * 높낮이는 체스닷컴 레슨 목록 그대로: 제목이 가장 크고, 요약은 보조, 수치는 가장 작고 흐리다.
 * `.card[data-course]` 는 스모크가 집는 자리다.
 */
export function CourseCard({
  course,
  lang,
  progress,
  onOpen,
}: {
  course: Course;
  lang: "ko" | "en";
  progress: Readonly<Record<string, unknown>>;
  onOpen: (id: string) => void;
}) {
  const done = doneCount(course, progress);
  const total = course.lessons.length;
  return (
    <button
      type="button"
      className="card ccard"
      data-course={course.id}
      data-done={total > 0 && done === total ? "" : undefined}
      onClick={() => onOpen(course.id)}
    >
      <span className="ccard__art">
        <MiniBoard className="card__thumb ccard__thumb" moves={thumbOf(course, progress)} />
        {total > 0 && done === total && (
          <span className="ccard__badge" aria-label={t("완료")}>
            <Icon d={ICON.check} className="icon" />
          </span>
        )}
      </span>
      <span className="card__body">
        <CourseTags course={course} />
        <span className="card__title">{textOf(course.title, lang)}</span>
        <span className="card__text">{plain(textOf(course.summary, lang))}</span>
        <span className="ccard__foot">
          <StatLine course={course} />
          <Meter done={done} total={total} />
        </span>
      </span>
      <Icon d={ICON.next} className="icon card__chev" />
    </button>
  );
}

/**
 * 코스 진도 — 앱 M4 `LabeledProgress`: 둥근 끝 막대 + 오른쪽에 강조색 양(«3/8»). 시작 전에는 그리지 않는다
 * (`always` 면 0 이어도).
 */
export function Meter({
  done,
  total,
  always = false,
}: {
  done: number;
  total: number;
  always?: boolean;
}) {
  if (total === 0 || (done === 0 && !always)) return null;
  return (
    <span className="lprogress" aria-hidden="true">
      <span className="lprogress__bar">
        <span style={{ width: `${(100 * done) / total}%` }} />
      </span>
      <span className="lprogress__value tnum">
        {done}/{total}
      </span>
    </span>
  );
}
