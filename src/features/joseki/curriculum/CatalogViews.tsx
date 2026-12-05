import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  byLevel,
  courseOpenings,
  doneCount,
  filterCourses,
  kindsIn,
  openingCounts,
} from "../../../core/curriculum/catalog";
import { LEVELS, type Course, type CourseKind, type Level } from "../../../core/curriculum/schema";
import { ABBR, isDirect, nameOf, representative } from "../../../core/opening/opening26";
import { t } from "../../../i18n/i18n";
import { Chip, ChipGroup } from "../../../components/controls";
import { MiniBoard } from "../../../components/MiniBoard";
import { useStagger } from "../../../components/useStagger";
import { CourseCard, Meter } from "./catalogUi";
import { KIND_LABEL, LEVEL_LABEL, SIDE_LABEL, openingName } from "./catalogText";

/**
 * 정석 홈의 세 보기 — 입구를 둘로 나눈 것이 핵심이다(계획 §1).
 *
 *   - **학습 경로**: 수준은 «차례»다. 입문 → 중급 → 고급을 단계로 세우고, 단계 안은 파일 차례(스튜디오의
 *     «위로 · 아래로»). 처음 온 사람이 무엇부터 할지 고르지 않아도 된다.
 *   - **주형 도감**: 주형은 «색인»이다. 직접 · 간접 13칸씩 미니보드 격자, 고르면 그 주형의 코스를 수준별로.
 *   - **전체 코스**: 찾기 + 걸러 보기(수준 · 유형 · 주형 · 관점). 칩은 실린 코스에 있는 값만 올린다.
 */

interface ViewProps {
  courses: readonly Course[];
  lang: "ko" | "en";
  progress: Readonly<Record<string, unknown>>;
  onOpen: (id: string) => void;
}

function CardList({ courses, lang, progress, onOpen, k }: ViewProps & { k: string }) {
  const stagger = useStagger(k);
  return (
    <ul className={"cards catcards" + stagger}>
      {courses.map((c) => (
        <li key={c.id}>
          <CourseCard course={c} lang={lang} progress={progress} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

// ── 학습 경로 ───────────────────────────────────────────────────────

export function PathView(p: ViewProps) {
  const levels = byLevel(p.courses);
  const shown = LEVELS.filter((lv) => levels[lv].length > 0);
  return (
    <ol className="path" aria-label={t("학습 경로")} data-k="path">
      {shown.map((lv, i) => {
        const list = levels[lv];
        const done = list.filter(
          (c) => c.lessons.length > 0 && doneCount(c, p.progress) === c.lessons.length,
        ).length;
        return (
          <li
            key={lv}
            className="path__step"
            data-level={lv}
            data-done={done === list.length ? "" : undefined}
          >
            <header className="path__head">
              <span className="path__num tnum" aria-hidden="true">
                {i + 1}
              </span>
              <span className="path__title">
                <h3 className="path__name">{t(LEVEL_LABEL[lv])}</h3>
                <span className="path__meta tnum">
                  {t("코스 {n}개", { n: list.length })}
                  {done > 0 && ` · ${t("{n}개 완료", { n: done })}`}
                </span>
              </span>
              <span className="path__meter">
                <Meter done={done} total={list.length} />
              </span>
            </header>
            <CardList {...p} courses={list} k={`path-${lv}`} />
          </li>
        );
      })}
    </ol>
  );
}

// ── 주형 도감 ───────────────────────────────────────────────────────

export function OpeningAtlas({
  selected,
  onSelect,
  ...p
}: ViewProps & { selected: string | null; onSelect: (abbr: string | null) => void }) {
  const counts = useMemo(() => openingCounts(p.courses), [p.courses]);
  const pickRef = useRef<HTMLElement>(null);
  /**
   * 좁은 화면(한 단)에서는 코스 칸이 26칸 아래에 있다 — 주형을 고르면 그리로 내려 준다. 넓으면 옆에 붙어
   * 따라오므로 움직이지 않는다. 주소로 연 처음에는 움직이지 않는다(누른 때만).
   */
  const choose = (abbr: string | null) => {
    onSelect(abbr);
    if (!abbr || !window.matchMedia("(max-width: 999px)").matches) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    requestAnimationFrame(() =>
      pickRef.current?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" }),
    );
  };
  const picked = selected && ABBR.includes(selected) ? selected : null;
  const list = picked ? p.courses.filter((c) => courseOpenings(c).includes(picked)) : [];
  const levels = byLevel(list);
  const group = (direct: boolean) => (
    <section className="atlas__group" aria-label={direct ? t("직접 주형") : t("간접 주형")}>
      <h3 className="atlas__head">
        {direct ? t("직접 주형") : t("간접 주형")}
        <span className="atlas__sub">
          {direct ? t("2수가 천원에 곧게 붙은 13주형") : t("2수가 천원에 비스듬히 붙은 13주형")}
        </span>
      </h3>
      <ul className="atlas__grid">
        {ABBR.map((abbr, i) =>
          isDirect(i) !== direct ? null : (
            <li key={abbr}>
              <button
                type="button"
                className="atlas__tile"
                data-opening={abbr}
                data-empty={counts[i] === 0 ? "" : undefined}
                aria-pressed={picked === abbr}
                onClick={() => choose(picked === abbr ? null : abbr)}
              >
                <MiniBoard className="atlas__board" moves={representative(i)} />
                <span className="atlas__name">{nameOf(i)}</span>
                <span className="atlas__abbr tnum">
                  {abbr}
                  {counts[i]! > 0 && <span className="atlas__count">{counts[i]}</span>}
                </span>
              </button>
            </li>
          ),
        )}
      </ul>
    </section>
  );
  return (
    <div className="atlas" data-k="atlas" data-picked={picked ? "" : undefined}>
      <div className="atlas__maps">
        {group(true)}
        {group(false)}
      </div>
      <section ref={pickRef} className="atlas__pick" aria-live="polite">
        {picked ? (
          <>
            <header className="atlas__pickhead">
              <MiniBoard
                className="atlas__pickboard"
                moves={representative(ABBR.indexOf(picked))}
              />
              <span>
                <span className="atlas__pickabbr tnum">{picked}</span>
                <h3 className="atlas__pickname">{openingName(picked)}</h3>
                <span className="atlas__sub tnum">{t("코스 {n}개", { n: list.length })}</span>
              </span>
            </header>
            {list.length === 0 ? (
              <p className="cur__empty">{t("이 주형의 코스는 아직 준비 중입니다.")}</p>
            ) : (
              LEVELS.filter((lv) => levels[lv].length > 0).map((lv) => (
                <div key={lv} className="atlas__level">
                  <h4 className="atlas__levelname">{t(LEVEL_LABEL[lv])}</h4>
                  <CardList {...p} courses={levels[lv]} k={`atlas-${picked}-${lv}`} />
                </div>
              ))
            )}
          </>
        ) : (
          <p className="atlas__hint">{t("주형을 고르면 그 주형의 코스를 수준별로 보여 줍니다.")}</p>
        )}
      </section>
    </div>
  );
}

// ── 전체 코스 ───────────────────────────────────────────────────────

export function AllCourses(p: ViewProps) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Level | null>(null);
  const [kind, setKind] = useState<CourseKind | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [side, setSide] = useState<"black" | "white" | null>(null);
  const kinds = kindsIn(p.courses);
  const counts = openingCounts(p.courses);
  const ops = ABBR.filter((_, i) => counts[i]! > 0);
  const found = filterCourses(p.courses, { query, level, kind, opening, side });
  const filtered = !!(query.trim() || level || kind || opening || side);
  const reset = () => {
    setQuery("");
    setLevel(null);
    setKind(null);
    setOpening(null);
    setSide(null);
  };
  return (
    <div className="catalog" data-k="all-courses">
      <div className="catalog__tools">
        <div className="search catalog__search">
          <svg className="icon search__icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
          </svg>
          <input
            className="search__input"
            type="search"
            placeholder={t("코스 · 레슨 제목에서 찾기")}
            aria-label={t("코스 찾기")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <FilterRow label={t("수준")}>
          {LEVELS.map((lv) => (
            <Chip key={lv} on={level === lv} onClick={() => setLevel(level === lv ? null : lv)}>
              {t(LEVEL_LABEL[lv])}
            </Chip>
          ))}
        </FilterRow>
        {kinds.length > 0 && (
          <FilterRow label={t("유형")}>
            {kinds.map((k) => (
              <Chip key={k} on={kind === k} onClick={() => setKind(kind === k ? null : k)}>
                {t(KIND_LABEL[k])}
              </Chip>
            ))}
          </FilterRow>
        )}
        {ops.length > 0 && (
          <FilterRow label={t("주형")}>
            {ops.map((o) => (
              <Chip key={o} on={opening === o} onClick={() => setOpening(opening === o ? null : o)}>
                {openingName(o)}
              </Chip>
            ))}
          </FilterRow>
        )}
        <FilterRow label={t("관점")}>
          {(["black", "white"] as const).map((s) => (
            <Chip key={s} on={side === s} onClick={() => setSide(side === s ? null : s)}>
              {t(SIDE_LABEL[s])}
            </Chip>
          ))}
        </FilterRow>
      </div>
      <div className="catalog__bar">
        <span className="catalog__count tnum" aria-live="polite">
          {t("코스 {n}개", { n: found.length })}
        </span>
        {filtered && (
          <button type="button" className="textbtn" onClick={reset}>
            {t("걸러 보기 지우기")}
          </button>
        )}
      </div>
      {found.length === 0 ? (
        <p className="cur__empty">{t("조건에 맞는 코스가 없습니다.")}</p>
      ) : (
        <CardList {...p} courses={found} k="all" />
      )}
    </div>
  );
}

/** 이름 + 가로로 미는 칩 한 줄. */
function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="frow">
      <span className="frow__label">{label}</span>
      <ChipGroup label={label} row>
        {children}
      </ChipGroup>
    </div>
  );
}
