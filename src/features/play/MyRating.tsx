import { useEffect, useMemo, useRef, useState } from "react";
import { NumberField } from "../../components/controls";
import { ENGINE_LEVELS } from "../../core/bots/levels";
import {
  CONFIRM,
  HUMAN_RANGE,
  recommend,
  winChance,
  type Estimate,
  type EstimatePoint,
} from "../../core/bots/my-rating";
import { REFERENCE_LEVELS, type ReferenceProfile } from "../../core/bots/reference";
import { RATED_BOTS, ROSTER, anyBot } from "../../core/bots/roster";
import { msg, t } from "../../i18n/i18n";
import {
  download,
  exportGames,
  exportReference,
  importGames,
  NotBotGamesError,
  useMyRatingStore,
} from "./myRatingStore";
import { type PlaySetup } from "./playTypes";
import { botName } from "./playRules";

/**
 * 내 렌주 레이팅 추정(docs/봇-대국-설계.md §7.2)의 화면: 고르는 패널 위의 작은 카드, «자세히»의 전체 보기(그래프 ·
 * 근거 · 추천 봇 · 내보내기 · 기준 대국), 끝난 판 카드의 한 줄.
 */

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

function useMyRating(): Estimate | null {
  const est = useMyRatingStore((s) => s.estimate);
  const loaded = useMyRatingStore((s) => s.loaded);
  const refresh = useMyRatingStore((s) => s.refresh);
  useEffect(() => {
    if (!loaded) void refresh();
  }, [loaded, refresh]);
  return est;
}

/** «1,840 (95% 1,720 ~ 1,960)» 또는 «추정 중 (n판 더)». */
function headline(e: Estimate | null): { main: string; sub: string } {
  if (!e)
    return {
      main: t("아직 넣은 판이 없어요"),
      sub: t("도전 모드로 봇과 두면 쌓여요"),
    };
  if (!e.confirmed)
    return {
      main: t("추정 중"),
      sub: t("{n}판 더 두면 나와요 · 지금 {k}판", { n: e.needMore, k: e.counted }),
    };
  return {
    main: fmt(e.rating),
    sub: t("95% 범위 {lo} ~ {hi} · 봇 대국 {n}판", {
      lo: fmt(e.rating - e.ci95),
      hi: fmt(e.rating + e.ci95),
      n: e.counted,
    }),
  };
}

function basisNote(e: Estimate | null): string {
  return e && e.calibratedBy > 0
    ? t("레이팅이 공개된 선수 {n}명의 앱 대국으로 교정했어요", { n: e.calibratedBy })
    : t(
        "RenjuNet 기보 통계 기반 1차 보정이에요. 대회 기보의 수의 질로 봇 척도를 맞춘 값이라, 앱에서 가볍게 둔 판이 많으면 실제보다 조금 낮게 나올 수 있어요",
      );
}

export function MyRatingCard({ onOpen }: { onOpen: () => void }) {
  const e = useMyRating();
  const h = headline(e);
  return (
    <section className="panel myrating" data-k="my-rating">
      <div className="myrating__row">
        <div className="myrating__text">
          <h2 className="panel__title">{t("내 렌주 레이팅")}</h2>
          <p className="myrating__main tnum" data-confirmed={e?.confirmed || undefined}>
            {h.main}
          </p>
          <p className="panel__hint tnum">{h.sub}</p>
        </div>
        <button type="button" className="button--tonal" data-k="my-rating-open" onClick={onOpen}>
          {t("자세히")}
        </button>
      </div>
    </section>
  );
}

/** 끝난 판 카드의 한 줄 — 이번 판을 넣은 뒤의 추정. */
export function ResultRatingLine() {
  const e = useMyRating();
  if (!e) return null;
  return (
    <p className="panel__hint tnum" data-k="result-rating">
      {e.confirmed
        ? t("내 렌주 레이팅 추정 {r} (±{ci})", { r: fmt(e.rating), ci: fmt(e.ci95) })
        : t("내 렌주 레이팅 추정 중 · {n}판 더", { n: e.needMore })}
    </p>
  );
}

// ── 그래프 ─────────────────────────────────────────────────────────────

const W = 320;
const H = 140;
const PAD = { l: 40, r: 8, t: 10, b: 20 };

/** 날짜별 추정과 95% 범위. 선 하나라 범례는 없고, 점에 대면 그날 값이 뜬다. */
function RatingChart({ points }: { points: readonly EstimatePoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const geo = useMemo(() => {
    const lo = Math.min(...points.map((p) => p.rating - p.ci95));
    const hi = Math.max(...points.map((p) => p.rating + p.ci95));
    const step = hi - lo > 800 ? 400 : 200;
    const y0 = Math.floor(lo / step) * step;
    const y1 = Math.ceil(hi / step) * step;
    const d0 = points[0]!.day;
    const d1 = Math.max(points.at(-1)!.day, d0 + 1);
    const x = (d: number) => PAD.l + ((d - d0) / (d1 - d0)) * (W - PAD.l - PAD.r);
    const y = (r: number) => PAD.t + ((y1 - r) / (y1 - y0)) * (H - PAD.t - PAD.b);
    const ticks: number[] = [];
    for (let v = y0; v <= y1; v += step) ticks.push(v);
    return { x, y, ticks };
  }, [points]);
  const { x, y, ticks } = geo;
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.day)},${y(p.rating)}`).join("");
  const band =
    points.map((p, i) => `${i ? "L" : "M"}${x(p.day)},${y(p.rating + p.ci95)}`).join("") +
    [...points]
      .reverse()
      .map((p) => `L${x(p.day)},${y(p.rating - p.ci95)}`)
      .join("") +
    "Z";
  const dayText = (d: number) => new Date(d * 86_400_000).toISOString().slice(0, 10);
  const hp = hover === null ? null : points[hover]!;
  return (
    <figure className="ratingchart" data-k="rating-chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={t("날짜별 내 렌주 레이팅 추정과 95% 범위")}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line className="ratingchart__grid" x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} />
            <text className="ratingchart__tick" x={PAD.l - 6} y={y(v) + 4} textAnchor="end">
              {fmt(v)}
            </text>
          </g>
        ))}
        <path className="ratingchart__band" d={band} />
        <path className="ratingchart__line" d={line} />
        {points.map((p, i) => (
          <g key={p.day}>
            <circle
              className="ratingchart__dot"
              cx={x(p.day)}
              cy={y(p.rating)}
              r={hover === i ? 5 : points.length > 30 ? 0 : 3}
            />
            <rect
              x={x(p.day) - 8}
              y={PAD.t}
              width={16}
              height={H - PAD.t - PAD.b}
              fill="transparent"
              onPointerEnter={() => setHover(i)}
            />
          </g>
        ))}
        {hp && (
          <line
            className="ratingchart__cross"
            x1={x(hp.day)}
            x2={x(hp.day)}
            y1={PAD.t}
            y2={H - PAD.b}
          />
        )}
      </svg>
      <figcaption className="panel__hint tnum" aria-live="polite">
        {hp
          ? t("{date} · {r} (±{ci})", {
              date: dayText(hp.day),
              r: fmt(hp.rating),
              ci: fmt(hp.ci95),
            })
          : t("{from} ~ {to}", {
              from: dayText(points[0]!.day),
              to: dayText(points.at(-1)!.day),
            })}
      </figcaption>
      <table className="sr-only">
        <thead>
          <tr>
            <th>{t("날짜")}</th>
            <th>{t("추정")}</th>
            <th>{t("95% 범위")}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.day}>
              <td>{dayText(p.day)}</td>
              <td>{fmt(p.rating)}</td>
              <td>±{fmt(p.ci95)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

// ── 전체 보기 ───────────────────────────────────────────────────────────

const EXCLUSION_TEXT: Record<string, string> = {
  help: msg("힌트 · 무르기를 쓴 판"),
  custom: msg("사용자 정의 모드 판"),
  blind: msg("블라인드로 둔 판"),
  continued: msg("끝난 뒤 무르고 이어 둔 판"),
  retired: msg("뺀 RIF 개시로 둔 판"),
  adaptive: msg("적응형 봇과 둔 판"),
  unknownBot: msg("지금 없는 봇과 둔 판"),
  version: msg("그 뒤 다시 잰 봇과 둔 판"),
  engine: msg("엔진이 바뀌기 전의 판"),
};

/** 추천 봇을 누르면 고르는 화면의 그 봇으로. */
function setupFor(id: string): Partial<PlaySetup> | null {
  const l = ENGINE_LEVELS.find((x) => x.bot.id === id);
  if (l) return { category: "engine", level: l.level };
  const b = ROSTER.find((x) => x.id === id);
  if (
    b &&
    (b.category === "intro" ||
      b.category === "beginner" ||
      b.category === "intermediate" ||
      b.category === "style")
  )
    return { category: b.category, botId: b.id };
  return null;
}

export function MyRatingDetail({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (patch: Partial<PlaySetup>) => void;
}) {
  const e = useMyRating();
  const rows = useMyRatingStore((s) => s.rows);
  const counted = useMyRatingStore((s) => s.counted);
  const h = headline(e);
  const file = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const recs = e ? recommend(e.rating, RATED_BOTS, counted) : [];
  const excluded = e ? Object.entries(e.excluded).filter(([, n]) => (n ?? 0) > 0) : [];

  return (
    <>
      <section className="panel" data-k="my-rating-detail">
        <div className="myrating__row">
          <div className="myrating__text">
            <h2 className="panel__title">{t("내 렌주 레이팅")}</h2>
            <p className="myrating__main tnum" data-confirmed={e?.confirmed || undefined}>
              {h.main}
            </p>
            <p className="panel__hint tnum">{h.sub}</p>
          </div>
          <button type="button" onClick={onClose}>
            {t("돌아가기")}
          </button>
        </div>
        <p className="panel__hint">{basisNote(e)}</p>
        {e?.extrapolated && (
          <p className="panel__hint">
            {t("사람 기보({lo} ~ {hi}) 밖이라 늘인 추정이에요", {
              lo: fmt(HUMAN_RANGE[0]),
              hi: fmt(HUMAN_RANGE[1]),
            })}
          </p>
        )}
        {e && e.history.length >= 2 && <RatingChart points={e.history} />}
        {e && (
          <dl className="myrating__facts tnum">
            <dt>{t("판수 몫")}</dt>
            <dd>±{fmt(e.parts.games)}</dd>
            <dt>{t("봇 레이팅 몫")}</dt>
            <dd>±{fmt(e.parts.bots)}</dd>
            <dt>{t("척도 몫")}</dt>
            <dd>±{fmt(e.parts.scale)}</dd>
            <dt>{t("내 몫(판수 · 봇)")}</dt>
            <dd>
              ±{fmt(e.own95)} / ±{fmt(e.ownLimit)}
            </dd>
            <dt>{t("서로 다른 봇")}</dt>
            <dd>
              {e.distinctBots} / {CONFIRM.distinctBots}
            </dd>
            <dt>{t("비슷한 봇(±200)")}</dt>
            <dd>
              {e.nearBots} / {CONFIRM.nearBots}
            </dd>
            <dt>{t("흑 · 백")}</dt>
            <dd>
              {e.colors.black} · {e.colors.white}
            </dd>
            <dt>{t("무게를 단 판수")}</dt>
            <dd>{e.effective.toFixed(1)}</dd>
          </dl>
        )}
        {excluded.length > 0 && (
          <p className="panel__hint" data-k="my-rating-excluded">
            {t("넣지 않은 판")}:{" "}
            {excluded.map(([k, n]) => `${t(EXCLUSION_TEXT[k] ?? k)} ${n}`).join(", ")}
          </p>
        )}
      </section>

      {recs.length > 0 && e && (
        <section className="panel" data-k="my-rating-recs">
          <h2 className="panel__title">{t("다음 추천 봇")}</h2>
          <p className="panel__hint">
            {t(
              "이길 확률이 반반에 가까운 봇과 둘수록 적은 판으로 범위가 좁아져요. 훨씬 약한 봇을 이긴 판은 거의 반영되지 않아요",
            )}
          </p>
          <ul className="botlist">
            {recs.map((r) => {
              const bot = anyBot(r.id);
              const patch = setupFor(r.id);
              if (!bot || !patch) return null;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    className="botlist__item"
                    onClick={() => onPick(patch)}
                    data-bot={r.id}
                  >
                    <span className="botlist__text">
                      <span className="botlist__name">
                        {botName(bot)} <span className="bothead__rating tnum">{r.rating}</span>
                      </span>
                      <span className="botlist__blurb tnum">
                        {t("이길 확률 {p}%", {
                          p: Math.round(winChance(e.rating, r.rating) * 100),
                        })}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="panel" data-k="my-rating-how">
        <h2 className="panel__title">{t("어떻게 계산하나요")}</h2>
        <p className="panel__hint">
          {t(
            "rating.renju.net 과 같은 WHR 이에요. 하루마다의 레이팅이 천천히 변한다고 보고, 봇 레이팅을 아는 상대로 둔 판으로 내 레이팅만 풀어요. 오래전 판일수록 덜 반영돼요",
          )}
        </p>
        <p className="panel__hint">
          {t(
            "도전 모드와 도움을 쓰지 않은 친선 모드 판만 넣어요. 같은 봇과 거듭 둔 판은 갈수록 덜 세고, 같은 수순을 되풀이한 판은 크게 줄여요",
          )}
        </p>
        <p className="panel__hint">
          {t(
            "서로 다른 봇 {a}개 이상, 추정 근처 봇 {b}개 이상, 흑백 모두, {c}판 이상이고 내 몫(판수 · 봇) 범위가 ±{d} 안이면 숫자가 나와요",
            {
              a: CONFIRM.distinctBots,
              b: CONFIRM.nearBots,
              c: CONFIRM.games,
              d: e ? fmt(e.ownLimit) : `${CONFIRM.ownMin}~${CONFIRM.ownMax}`,
            },
          )}
        </p>
        <p className="panel__hint">
          {t(
            "척도 몫은 모두에게 같고 판을 더 둬도 줄지 않아요. 그래서 확정 조건에는 넣지 않고 95% 범위에만 더해요. 내 몫의 기준은 판을 더 둬도 전체 범위가 크게 줄지 않는 크기예요",
          )}
        </p>
        <div className="panel__actions">
          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() => download("zenyth-bot-games.json", exportGames(rows))}
          >
            {t("기록 내보내기")}
          </button>
          <button type="button" onClick={() => file.current?.click()}>
            {t("기록 가져오기")}
          </button>
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(ev) => {
              const f = ev.currentTarget.files?.[0];
              ev.currentTarget.value = "";
              if (!f) return;
              void f
                .text()
                .then(importGames)
                .then((r) =>
                  setNote(t("{a}판을 가져왔어요 · 이미 있는 판 {b}", { a: r.added, b: r.skipped })),
                )
                .catch((e: unknown) =>
                  setNote(
                    e instanceof NotBotGamesError
                      ? t("봇 대국 기록 파일이 아니에요")
                      : t("기록을 가져오지 못했어요"),
                  ),
                );
            }}
          />
        </div>
        {note && (
          <p className="panel__hint" role="status">
            {note}
          </p>
        )}
      </section>

      <ReferencePanel onPick={onPick} />
    </>
  );
}

// ── 기준 대국 ───────────────────────────────────────────────────────────

function ReferencePanel({ onPick }: { onPick: (patch: Partial<PlaySetup>) => void }) {
  const profile = useMyRatingStore((s) => s.profile);
  const setProfile = useMyRatingStore((s) => s.setProfile);
  const rows = useMyRatingStore((s) => s.rows);
  const refGames = rows.filter((r) => r.mode === "reference").length;
  const p: ReferenceProfile = profile ?? { rating: 1900, uncertainty: null, lastOfficial: null };
  const nearest = REFERENCE_LEVELS.reduce((best, n) =>
    Math.abs((ENGINE_LEVELS[n - 1]!.bot.rating ?? 0) - p.rating) <
    Math.abs((ENGINE_LEVELS[best - 1]!.bot.rating ?? 0) - p.rating)
      ? n
      : best,
  );
  return (
    <section className="panel" data-k="reference">
      <h2 className="panel__title">{t("기준 대국")}</h2>
      <p className="panel__hint">
        {t(
          "rating.renju.net 에 레이팅이 있다면 기준 대국으로 봇 척도의 영점을 맞추는 데 도움을 줄 수 있어요. 이름은 남기지 않고 공개 레이팅 숫자만 파일에 담겨요",
        )}
      </p>
      <div className="panel__rows">
        <NumberField
          label={t("공개 레이팅")}
          value={p.rating}
          min={800}
          max={3200}
          onCommit={(rating) => setProfile({ ...p, rating })}
        />
        <NumberField
          label={t("± (모르면 0)")}
          value={p.uncertainty ?? 0}
          min={0}
          max={400}
          onCommit={(u) => setProfile({ ...p, uncertainty: u > 0 ? u : null })}
        />
        <label className="field">
          <span className="field__label">{t("마지막 공식 대국 날짜")}</span>
          <span className="field__box">
            <input
              className="field__input tnum"
              type="date"
              value={p.lastOfficial ?? ""}
              onChange={(ev) => setProfile({ ...p, lastOfficial: ev.target.value || null })}
            />
          </span>
        </label>
      </div>
      <p className="panel__hint">
        {t(
          "자기 레이팅 근처의 서로 다른 엔진 단계 2개 이상과 10~20판을 권해요. 개시는 아레나와 같은 균형 5수이고, 흑백은 판마다 번갈아요",
        )}
      </p>
      <div className="panel__actions">
        <button
          type="button"
          className="button--primary"
          data-k="reference-start"
          onClick={() => {
            if (!profile) setProfile(p);
            onPick({ category: "reference", level: nearest });
          }}
        >
          {t("기준 대국 고르기")}
        </button>
        <button
          type="button"
          disabled={!profile || refGames === 0}
          onClick={() =>
            profile && download("zenyth-reference.json", exportReference(rows, profile))
          }
        >
          {t("기준 대국 내보내기 ({n}판)", { n: refGames })}
        </button>
      </div>
    </section>
  );
}
