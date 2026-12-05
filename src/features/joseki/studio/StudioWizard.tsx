import { useEffect, useMemo, useRef, useState } from "react";
import { BoardCanvas } from "../../../core/board/BoardCanvas";
import { emptyRender, type BoardRender } from "../../../core/board/board-renderer";
import { courseOpenings } from "../../../core/curriculum/catalog";
import { nameOf } from "../../../core/curriculum/edit";
import { KINDS, LEVELS, type CourseKind, type Level } from "../../../core/curriculum/schema";
import {
  TEMPLATES,
  suggestTitle,
  type Heading,
  type OpeningDraft,
} from "../../../core/curriculum/templates";
import { parseMoveText } from "../../../core/joseki/parse";
import { label, sameMove, type Move } from "../../../core/model/move";
import {
  ABBR,
  isDirect,
  nameOf as openingNameOf,
  representative,
} from "../../../core/opening/opening26";
import { msg, pick, t } from "../../../i18n/i18n";
import { Segmented } from "../../../components/controls";
import { Icon } from "../../../components/icons";
import { ICON } from "../../../components/icon-paths";
import { MiniBoard } from "../../../components/MiniBoard";
import { useBoardStore } from "../../board/boardStore";
import { KIND_LABEL, LEVEL_LABEL, openingName } from "../curriculum/catalogText";
import { useStudio } from "./studioStore";

/**
 * «새 오프닝» 마법사(정석 확장 P2) — 유형 → 주형 → 수순 → 메모 네 걸음이면 레슨 하나가 선다.
 *
 *   1. 유형: 템플릿 카드 여섯. 고르면 수준 · 학습자가 그 유형의 기본값으로.
 *   2. 주형: 26주형 격자 — 누르면 첫 세 수가 놓이고 곧바로 3단계로. 빈 판에서 시작할 수도 있다.
 *   3. 수순: 판을 눌러 주 변화를 잇는다(무르기 · 첫 세 수로 · 글로 넣기). 갈래는 만든 뒤 편집기에서.
 *   4. 메모: 새 코스 또는 있는 코스, 제목 둘, 핵심 아이디어(첫 해설의 첫 단락으로).
 *
 * 만들면 코스(유형 · 주형 · 관점 · 수준을 적은) · 레슨(템플릿 해설)이 서고 그 레슨의 첫 화면이 열린다. 순수
 * 계산은 `core/curriculum/templates.ts` 의 `createOpening`.
 */

const STEPS = [msg("유형"), msg("주형"), msg("수순"), msg("메모")] as const;
const KIND_DESC: Record<CourseKind, string> = {
  guide: msg("규칙과 기본 모양을 처음 배우는 사람에게"),
  winning: msg("흑이 이기는 수순을 끝까지 익힙니다"),
  balanced: msg("양쪽의 계획과 대표 갈래를 견줍니다"),
  trap: msg("그럴듯한 수를 알아보고 응징합니다"),
  defense: msg("백의 자리에서 버티는 수를 익힙니다"),
  free: msg("정해진 틀 없이 자유롭게 씁니다"),
};
const SIZE = 15;

export function StudioWizard() {
  const open = useStudio((s) => s.wizard);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="wizard"
      data-k="studio-wizard"
      aria-label={t("새 오프닝")}
      onClose={() => useStudio.getState().setWizard(false)}
    >
      {open && <WizardBody />}
    </dialog>
  );
}

function WizardBody() {
  const s = useStudio();
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState<CourseKind>("winning");
  const [level, setLevel] = useState<Level>(TEMPLATES.winning.level);
  const [side, setSide] = useState<"black" | "white">(TEMPLATES.winning.side);
  const [opening, setOpening] = useState<string | null | undefined>(undefined);
  const [moves, setMoves] = useState<Move[]>([]);
  const [courseMode, setCourseMode] = useState<"new" | "existing">("new");
  const [courseId, setCourseId] = useState("");
  const [courseTitle, setCourseTitle] = useState<Heading>({ ko: "", en: "" });
  const [lessonTitle, setLessonTitle] = useState<Heading>({ ko: "", en: "" });
  const [memo, setMemo] = useState("");
  const [moveText, setMoveText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const base = opening ? 3 : 0;
  const learnerCount = moves.filter((_, i) => (i % 2 === 0) === (side === "black")).length;
  const canNext = [true, opening !== undefined, learnerCount > 0, true][step]!;
  const courses = s.file.courses;

  const chooseKind = (k: CourseKind) => {
    setKind(k);
    setLevel(TEMPLATES[k].level);
    setSide(TEMPLATES[k].side);
  };
  const chooseOpening = (o: string | null) => {
    setOpening(o);
    setMoves(o ? representative(ABBR.indexOf(o)) : []);
    setProblem(null);
    setStep(2);
  };
  // 4단계에 들어갈 때 제목 · 코스의 처음 값(손대지 않은 칸만).
  const toStep = (n: number) => {
    if (n === 3) {
      const sug = suggestTitle(kind, opening ?? null);
      if (!courseTitle.ko) setCourseTitle(sug);
      if (!lessonTitle.ko) setLessonTitle(TEMPLATES[kind].lesson);
      const same = courses.find(
        (c) => c.kind === kind && (!opening || courseOpenings(c).includes(opening)),
      );
      if (!courseId) setCourseId(same?.id ?? courses[0]?.id ?? "");
    }
    setStep(n);
  };
  const tap = (m: Move) => {
    if (moves.some((x) => sameMove(x, m))) {
      setProblem(t("이미 돌이 있는 자리입니다"));
      return;
    }
    setProblem(null);
    setMoves([...moves, m]);
  };
  const addText = () => {
    const p = parseMoveText(moveText);
    if (!p.ok) return setProblem(p.error);
    const out = [...moves];
    for (const m of p.moves) {
      if (out.some((x) => sameMove(x, m))) {
        setProblem(t("이미 돌이 있는 자리입니다"));
        break;
      }
      out.push(m);
    }
    setMoves(out);
    setMoveText("");
  };
  const create = () => {
    const d: OpeningDraft = {
      kind,
      opening: opening ?? null,
      level,
      side,
      moves,
      course:
        courseMode === "existing" && courseId
          ? { id: courseId }
          : {
              title: {
                ko: courseTitle.ko.trim() || suggestTitle(kind, opening ?? null).ko,
                en: courseTitle.en.trim(),
              },
            },
      lessonTitle: {
        ko: lessonTitle.ko.trim() || TEMPLATES[kind].lesson.ko,
        en: lessonTitle.en.trim(),
      },
      memo,
    };
    s.createFromWizard(d);
  };

  return (
    <div className="wizard__inner">
      <header className="wizard__head">
        <h2 className="wizard__title">{t("새 오프닝")}</h2>
        <ol className="wsteps" aria-label={t("단계")}>
          {STEPS.map((name, i) => (
            <li key={name}>
              <button
                type="button"
                className="wsteps__step"
                data-state={i === step ? "now" : i < step ? "done" : "todo"}
                aria-current={i === step ? "step" : undefined}
                disabled={i > step}
                onClick={() => toStep(i)}
              >
                <span className="wsteps__num tnum">
                  {i < step ? <Icon d={ICON.check} className="icon" /> : i + 1}
                </span>
                {t(name)}
              </button>
            </li>
          ))}
        </ol>
        <button
          type="button"
          className="sticon"
          aria-label={t("닫기")}
          onClick={() => s.setWizard(false)}
        >
          <Icon d={ICON.close} className="icon" />
        </button>
      </header>

      <div className="wizard__body" data-step={step}>
        {step === 0 && (
          <div className="wstep" data-k="wizard-kind">
            <p className="wstep__lead">{t("어떤 코스를 만드나요? 유형마다 해설 틀이 다릅니다")}</p>
            <div className="wkinds" role="radiogroup" aria-label={t("유형")}>
              {KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  className="wkind"
                  data-kind={k}
                  onClick={() => chooseKind(k)}
                  onDoubleClick={() => {
                    chooseKind(k);
                    toStep(1);
                  }}
                >
                  <span className="wkind__top">
                    <span className="wkind__name">{t(KIND_LABEL[k])}</span>
                    {kind === k && (
                      <span className="wkind__check" aria-hidden="true">
                        <Icon d={ICON.check} className="icon" />
                      </span>
                    )}
                  </span>
                  <span className="wkind__desc">{t(KIND_DESC[k])}</span>
                  <span className="wkind__sections">
                    {TEMPLATES[k].sections.map((h) => pick(h.ko, h.en)).join(" · ")}
                  </span>
                </button>
              ))}
            </div>
            <div className="wrow">
              <div className="wrow__item">
                <span className="wrow__label">{t("수준")}</span>
                <Segmented
                  label={t("수준")}
                  value={level}
                  options={LEVELS.map((l) => ({ value: l, label: t(LEVEL_LABEL[l]) }))}
                  onChange={setLevel}
                />
              </div>
              <div className="wrow__item">
                <span className="wrow__label">{t("학습자")}</span>
                <Segmented
                  label={t("학습자")}
                  value={side}
                  options={[
                    { value: "black", label: t("흑") },
                    { value: "white", label: t("백") },
                  ]}
                  onChange={setSide}
                />
              </div>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="wstep" data-k="wizard-opening">
            <p className="wstep__lead">
              {t("주형을 누르면 첫 세 수가 놓이고 수순 단계로 넘어갑니다")}
            </p>
            {[true, false].map((direct) => (
              <section key={String(direct)} className="wops">
                <h3 className="wops__head">{direct ? t("직접 주형") : t("간접 주형")}</h3>
                <div className="wops__grid">
                  {ABBR.map((o, i) =>
                    isDirect(i) !== direct ? null : (
                      <button
                        key={o}
                        type="button"
                        className="wop"
                        data-opening={o}
                        aria-pressed={opening === o}
                        onClick={() => chooseOpening(o)}
                      >
                        <MiniBoard className="wop__board" moves={representative(i)} />
                        <span className="wop__name">{openingNameOf(i)}</span>
                        <span className="wop__abbr tnum">{o}</span>
                      </button>
                    ),
                  )}
                </div>
              </section>
            ))}
            <button
              type="button"
              className="stbtn stbtn--ghost wops__free"
              aria-pressed={opening === null}
              onClick={() => chooseOpening(null)}
            >
              {t("주형 없이 빈 판에서 시작")}
            </button>
          </div>
        )}

        {step === 2 && (
          <div className="wstep wstep--board" data-k="wizard-moves">
            <WizardBoard moves={moves} onTap={tap} />
            <div className="wmoves">
              <p className="wstep__lead">
                {t("판을 눌러 주 변화를 이어 두세요. 갈래와 해설은 만든 뒤 편집기에서 더합니다")}
              </p>
              <p className="wmoves__turn">
                <span
                  className="coach__stone"
                  data-side={moves.length % 2 === 0 ? "black" : "white"}
                  aria-hidden="true"
                />
                {moves.length % 2 === 0 ? t("흑 차례") : t("백 차례")}
                <span className="wmoves__who">
                  {(moves.length % 2 === 0) === (side === "black") ? t("학습자") : t("상대")}
                </span>
              </p>
              <ol className="wmoves__list" aria-label={t("수순")}>
                {moves.map((m, i) => (
                  <li
                    key={i}
                    className="wmoves__move tnum"
                    data-side={i % 2 === 0 ? "black" : "white"}
                    data-fixed={i < base ? "" : undefined}
                  >
                    <span className="wmoves__n">{i + 1}</span>
                    {label(m, SIZE).toLowerCase()}
                  </li>
                ))}
              </ol>
              <div className="stactions">
                <button
                  type="button"
                  className="stbtn"
                  disabled={moves.length <= base}
                  onClick={() => setMoves(moves.slice(0, -1))}
                >
                  <Icon d={ICON.undo} className="icon" />
                  {t("한 수 무르기")}
                </button>
                <button
                  type="button"
                  className="stbtn stbtn--ghost"
                  disabled={moves.length <= base}
                  onClick={() => setMoves(moves.slice(0, base))}
                >
                  {opening ? t("첫 세 수로") : t("모두 지우기")}
                </button>
              </div>
              <form
                className="stmoves"
                onSubmit={(e) => {
                  e.preventDefault();
                  addText();
                }}
              >
                <input
                  value={moveText}
                  onChange={(e) => setMoveText(e.target.value)}
                  placeholder={t("글로 잇기: h10 g9 …")}
                  aria-label={t("수순 글")}
                />
                <button type="submit" className="stbtn" disabled={!moveText.trim()}>
                  {t("넣기")}
                </button>
              </form>
              {problem && (
                <p className="wmoves__problem" role="alert">
                  {problem}
                </p>
              )}
              {learnerCount === 0 && (
                <p className="stform__note">{t("학습자가 둘 수가 하나 이상 있어야 합니다")}</p>
              )}
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="wstep wstep--memo" data-k="wizard-memo">
            <div className="wmemo">
              <div className="wfield">
                <span className="wfield__label">{t("코스")}</span>
                <Segmented
                  label={t("코스")}
                  value={courseMode}
                  options={[
                    { value: "new", label: t("새 코스") },
                    { value: "existing", label: t("있는 코스에 넣기"), disabled: !courses.length },
                  ]}
                  onChange={setCourseMode}
                />
              </div>
              {courseMode === "new" ? (
                <HeadingFields
                  label={t("코스 제목")}
                  value={courseTitle}
                  onChange={setCourseTitle}
                />
              ) : (
                <label className="wfield">
                  <span className="wfield__label">{t("넣을 코스")}</span>
                  <select
                    className="stselect"
                    value={courseId}
                    onChange={(e) => setCourseId(e.target.value)}
                  >
                    {courses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {nameOf(c)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <HeadingFields label={t("레슨 제목")} value={lessonTitle} onChange={setLessonTitle} />
              <label className="wfield">
                <span className="wfield__label">{t("핵심 아이디어")}</span>
                <textarea
                  className="wmemo__text"
                  rows={6}
                  value={memo}
                  placeholder={t(
                    "학습자가 꼭 알아야 할 것을 한 줄씩 적으세요. 첫 해설의 첫 단락에 들어갑니다",
                  )}
                  onChange={(e) => setMemo(e.target.value)}
                />
              </label>
            </div>
            <aside className="wsum" aria-label={t("만들 것")}>
              <MiniBoard className="wsum__board" moves={moves} />
              <dl className="facts">
                <div className="facts__row">
                  <dt>{t("유형")}</dt>
                  <dd>{t(KIND_LABEL[kind])}</dd>
                </div>
                <div className="facts__row">
                  <dt>{t("주형")}</dt>
                  <dd>{opening ? `${opening} ${openingName(opening)}` : t("없음")}</dd>
                </div>
                <div className="facts__row">
                  <dt>{t("수준")}</dt>
                  <dd>{t(LEVEL_LABEL[level])}</dd>
                </div>
                <div className="facts__row">
                  <dt>{t("학습자")}</dt>
                  <dd>{side === "black" ? t("흑") : t("백")}</dd>
                </div>
                <div className="facts__row">
                  <dt>{t("수순")}</dt>
                  <dd className="tnum">
                    {t("{n}수 · 학습자가 둘 수 {k}개", { n: moves.length, k: learnerCount })}
                  </dd>
                </div>
              </dl>
              <p className="stform__note">
                {t("첫 해설에 템플릿 단락 {n}개가 들어갑니다", {
                  n: TEMPLATES[kind].sections.length,
                })}
              </p>
            </aside>
          </div>
        )}
      </div>

      <footer className="wizard__foot">
        <span className="wizard__summary">
          <span className="wchip">{t(KIND_LABEL[kind])}</span>
          {opening !== undefined && (
            <span className="wchip">{opening ? openingName(opening) : t("빈 판")}</span>
          )}
          {moves.length > 0 && (
            <span className="wchip tnum">{t("{n}수", { n: moves.length })}</span>
          )}
        </span>
        <button
          type="button"
          className="stbtn stbtn--ghost"
          onClick={() => (step === 0 ? s.setWizard(false) : toStep(step - 1))}
        >
          {step === 0 ? t("취소") : t("이전")}
        </button>
        {step < 3 ? (
          <button
            type="button"
            className="stbtn stbtn--primary"
            data-k="wizard-next"
            disabled={!canNext}
            onClick={() => toStep(step + 1)}
          >
            {t("다음")}
          </button>
        ) : (
          <button
            type="button"
            className="stbtn stbtn--primary"
            data-k="wizard-create"
            disabled={courseMode === "existing" && !courseId}
            onClick={create}
          >
            <Icon d={ICON.check} className="icon" />
            {t("만들기")}
          </button>
        )}
      </footer>
    </div>
  );
}

function WizardBoard({ moves, onTap }: { moves: Move[]; onTap: (m: Move) => void }) {
  const board = useBoardStore((b) => b.render);
  const render: BoardRender = useMemo(
    () => ({
      ...emptyRender(SIZE),
      palette: board.palette,
      textScale: board.textScale,
      showNumbers: true,
      stones: moves,
      lastMove: moves.at(-1) ?? null,
    }),
    [moves, board.palette, board.textScale],
  );
  return (
    <div className="wboard">
      <BoardCanvas render={render} zoomable={false} keyboard onTap={onTap} />
    </div>
  );
}

function HeadingFields({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Heading;
  onChange: (v: Heading) => void;
}) {
  return (
    <div className="wfield">
      <span className="wfield__label">{label}</span>
      <div className="spair">
        <input
          className="stinput"
          lang="ko"
          value={value.ko}
          aria-label={`${label} (${t("한국어")})`}
          placeholder={t("한국어")}
          onChange={(e) => onChange({ ...value, ko: e.target.value })}
        />
        <input
          className="stinput"
          lang="en"
          value={value.en}
          aria-label={`${label} (English)`}
          placeholder="English"
          onChange={(e) => onChange({ ...value, en: e.target.value })}
        />
      </div>
    </div>
  );
}
