import { useEffect, useState } from "react";
import { lessonOpenings } from "../../../core/curriculum/catalog";
import type { Issue } from "../../../core/curriculum/audit";
import { courseIds, idProblem, nameOf } from "../../../core/curriculum/edit";
import {
  KINDS,
  LEVELS,
  learnerMoves,
  mainLine,
  textOf,
  withLang,
  type Course,
  type CourseKind,
} from "../../../core/curriculum/schema";
import { countNodes } from "../../../core/joseki/tree";
import { ABBR, nameOf as openingNameOf } from "../../../core/opening/opening26";
import { t } from "../../../i18n/i18n";
import { Segmented } from "../../../components/controls";
import { Icon } from "../../../components/icons";
import { ICON } from "../../../components/icon-paths";
import { MiniBoard } from "../../../components/MiniBoard";
import { useJosekiStore } from "../josekiStore";
import { CourseCard } from "../curriculum/catalogUi";
import { KIND_LABEL, LEVEL_LABEL, openingName } from "../curriculum/catalogText";
import { DangerButton, DraftField, IssueList, TextPair } from "./StudioParts";
import { useStudio } from "./studioStore";

/**
 * 스튜디오의 코스 — 가운데는 **기본 정보 · 분류 · 레슨 · 관리** 네 카드, 오른쪽은 정석 홈에 보일 카드의 실시간
 * 미리보기와 검사. 분류(수준 · 유형 · 주형 · 관점)가 정석 홈의 학습 경로 · 주형 도감 · 걸러 보기를 정한다.
 */

const ko = (x: Parameters<typeof textOf>[0]) => textOf(x, "ko");
const en = (x: Parameters<typeof textOf>[0]) => (typeof x === "object" ? (x.en ?? "") : "");

export function CourseWorkspace({ course }: { course: Course }) {
  const s = useStudio();
  const file = s.file;
  const at = file.courses.findIndex((c) => c.id === course.id);
  const auto = lessonOpenings(course);
  const picked = course.openings ?? [];
  const toggleOpening = (o: string) => {
    const next = picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o];
    s.patchCourse(course.id, {
      openings: next.length ? next.sort((a, b) => ABBR.indexOf(a) - ABBR.indexOf(b)) : undefined,
    });
  };
  return (
    <section className="stwork stwork--form" data-k="studio-course" aria-label={t("코스")}>
      <header className="stwork__head">
        <div className="stwork__titles">
          <span className="stwork__crumb">{t("코스")}</span>
          <h2 className="stwork__title">{nameOf(course)}</h2>
        </div>
        <button type="button" className="stbtn stbtn--tonal" onClick={() => s.newLesson(course.id)}>
          <Icon d={ICON.add} className="icon" />
          {t("레슨 추가")}
        </button>
      </header>

      <section className="stcard">
        <h3 className="stcard__title">{t("기본 정보")}</h3>
        <div className="stform">
          <label className="sfield">
            <span className="sfield__label">{t("코스 id")}</span>
            <DraftField
              key={`cid:${course.id}`}
              label={t("코스 id")}
              value={course.id}
              check={(v) => {
                const why = idProblem(v, course.id, courseIds(file));
                return why ? t(why) : null;
              }}
              onCommit={(v) => s.patchCourse(course.id, { id: v })}
            />
          </label>
          <p className="stform__note">
            {t("id 는 링크 주소(?course=)입니다. 배포한 뒤에는 바꾸지 마세요")}
          </p>
          <TextPair
            label={t("제목")}
            ko={ko(course.title)}
            en={en(course.title)}
            onCommit={(lang, v) =>
              s.patchCourse(course.id, { title: withLang(course.title, lang, v) })
            }
          />
          <TextPair
            label={t("설명")}
            multiline
            ko={ko(course.summary)}
            en={en(course.summary)}
            onCommit={(lang, v) =>
              s.patchCourse(course.id, { summary: withLang(course.summary, lang, v) })
            }
          />
        </div>
      </section>

      <section className="stcard">
        <h3 className="stcard__title">{t("분류")}</h3>
        <p className="stcard__note">
          {t("정석 홈의 학습 경로 · 주형 도감 · 걸러 보기가 이것을 씁니다")}
        </p>
        <div className="stform">
          <div className="sfield">
            <span className="sfield__label">{t("수준")}</span>
            <Segmented
              label={t("수준")}
              value={course.level}
              options={LEVELS.map((l) => ({ value: l, label: t(LEVEL_LABEL[l]) }))}
              onChange={(level) => s.patchCourse(course.id, { level })}
            />
          </div>
          <div className="sfield">
            <span className="sfield__label">{t("유형")}</span>
            <div className="stkinds" role="radiogroup" aria-label={t("유형")}>
              {KINDS.map((k: CourseKind) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={course.kind === k}
                  className="stkind"
                  data-kind={k}
                  onClick={() =>
                    s.patchCourse(course.id, { kind: course.kind === k ? undefined : k })
                  }
                >
                  {t(KIND_LABEL[k])}
                </button>
              ))}
            </div>
          </div>
          <div className="sfield">
            <span className="sfield__label">{t("주형")}</span>
            <div className="stops">
              <div className="stops__grid" role="group" aria-label={t("주형")}>
                {ABBR.map((o, i) => (
                  <button
                    key={o}
                    type="button"
                    className="stop"
                    aria-pressed={picked.includes(o)}
                    data-auto={!picked.length && auto.includes(o) ? "" : undefined}
                    data-opening={o}
                    title={`${o} ${openingNameOf(i)}`}
                    onClick={() => toggleOpening(o)}
                  >
                    <span className="stop__abbr tnum">{o}</span>
                    <span className="stop__name">{openingNameOf(i)}</span>
                  </button>
                ))}
              </div>
              <p className="stform__note">
                {picked.length
                  ? t("고른 주형으로 도감에 실립니다. 모두 끄면 레슨 수순에서 가립니다")
                  : auto.length
                    ? t("비워 두면 레슨 수순에서 가립니다(지금: {list})", {
                        list: auto.map(openingName).join(" · "),
                      })
                    : t("비워 두면 레슨 수순에서 가립니다")}
              </p>
            </div>
          </div>
          <div className="sfield">
            <span className="sfield__label">{t("관점")}</span>
            <Segmented
              label={t("관점")}
              value={course.side ?? "auto"}
              options={[
                { value: "auto", label: t("자동") },
                { value: "black", label: t("흑") },
                { value: "white", label: t("백") },
              ]}
              onChange={(v) => s.patchCourse(course.id, { side: v === "auto" ? undefined : v })}
            />
          </div>
          <div className="sfield">
            <span className="sfield__label">{t("갱신")}</span>
            <span className="stform__value tnum">
              {course.updated ?? t("아직 없음")}
              <span className="stform__note">
                {t("내보낼 때 바뀐 코스에 오늘 날짜가 찍힙니다")}
              </span>
            </span>
          </div>
        </div>
      </section>

      <section className="stcard">
        <h3 className="stcard__title">
          {t("레슨")} <span className="stcount tnum">{course.lessons.length}</span>
        </h3>
        <ol className="stlessons">
          {course.lessons.map((l, i) => (
            <li key={l.id}>
              <button
                type="button"
                className="stlesson"
                data-lesson={l.id}
                onClick={() => s.select({ kind: "lesson", id: l.id })}
              >
                <span className="stlesson__num tnum">{i + 1}</span>
                <MiniBoard className="stlesson__thumb" moves={mainLine(l.root)} />
                <span className="stlesson__body">
                  <span className="stlesson__title">{nameOf(l)}</span>
                  <span className="stlesson__meta tnum">
                    {t("{n}수 · 학습자가 둘 수 {k}개", {
                      n: countNodes(l.root),
                      k: learnerMoves(l.root, l.quiz.side),
                    })}
                  </span>
                </span>
                <Icon d={ICON.next} className="icon stlesson__chev" />
              </button>
            </li>
          ))}
        </ol>
        <div className="stactions">
          <button type="button" className="stbtn" onClick={() => s.newLesson(course.id)}>
            <Icon d={ICON.add} className="icon" />
            {t("빈 레슨")}
          </button>
          <button type="button" className="stbtn" onClick={() => s.setWizard(true)}>
            <Icon d={ICON.edit} className="icon" />
            {t("새 오프닝 마법사")}
          </button>
        </div>
        <ImportTree courseId={course.id} />
      </section>

      <section className="stcard">
        <h3 className="stcard__title">{t("관리")}</h3>
        <div className="stactions">
          <button
            type="button"
            className="stbtn"
            disabled={at <= 0}
            onClick={() => s.shiftCourse(course.id, -1)}
          >
            <Icon d={ICON.up} className="icon" />
            {t("위로")}
          </button>
          <button
            type="button"
            className="stbtn"
            disabled={at < 0 || at >= file.courses.length - 1}
            onClick={() => s.shiftCourse(course.id, 1)}
          >
            <Icon d={ICON.down} className="icon" />
            {t("아래로")}
          </button>
          <DangerButton
            label={t("코스 지우기")}
            confirm={t("레슨 {n}개와 함께 지우기", { n: course.lessons.length })}
            onConfirm={() => s.deleteCourse(course.id)}
          />
        </div>
      </section>
    </section>
  );
}

/** 오른쪽 — 정석 홈 카드 미리보기와 검사. */
export function CourseInspector({ course, issues }: { course: Course; issues: Issue[] }) {
  return (
    <aside className="stinspect" aria-label={t("검사기")}>
      <div className="stinspect__body">
        <section className="stpreview" aria-label={t("정석 홈 미리 보기")}>
          <h3 className="stpreview__title">{t("정석 홈 미리 보기")}</h3>
          <ul className="cards stpreview__cards">
            <li>
              <CourseCard course={course} lang="ko" progress={{}} onOpen={() => undefined} />
            </li>
          </ul>
        </section>
        <section className="stcard">
          <h3 className="stcard__title">{t("검사")}</h3>
          <IssueList issues={issues} />
        </section>
      </div>
    </aside>
  );
}

/** «내 정석» 한 벌을 이 코스의 레슨으로. */
function ImportTree({ courseId }: { courseId: string }) {
  const list = useJosekiStore((s) => s.list);
  const loaded = useJosekiStore((s) => s.loaded);
  const importTree = useStudio((s) => s.importTree);
  const [pick, setPick] = useState("");
  useEffect(() => {
    if (!loaded) void useJosekiStore.getState().load();
  }, [loaded]);
  if (list.length === 0) return null;
  const tree = list.find((x) => x.id === pick);
  return (
    <div className="stimport">
      <span className="stform__note">{t("내 정석에서 가져오기")}</span>
      <select
        className="stselect"
        value={pick}
        onChange={(e) => setPick(e.target.value)}
        aria-label={t("가져올 내 정석")}
      >
        <option value="">{t("내 정석 고르기")}</option>
        {list.map((x) => (
          <option key={x.id} value={x.id}>
            {x.title || t("제목 없음")} ({t("{n}수", { n: countNodes(x.root) })})
          </option>
        ))}
      </select>
      <button
        type="button"
        className="stbtn"
        disabled={!tree}
        onClick={() => tree && importTree(tree, courseId)}
      >
        {t("레슨으로 가져오기")}
      </button>
    </div>
  );
}
