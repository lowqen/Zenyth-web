import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { BoardCanvas } from "../../core/board/BoardCanvas";
import type { BoardRender } from "../../core/board/board-renderer";
import { ADAPTIVE, adaptiveRange } from "../../core/bots/adaptive";
import { ENGINE_LEVELS, levelOf, shownRating } from "../../core/bots/levels";
import { REFERENCE_LEVELS, clampReferenceLevel } from "../../core/bots/reference";
import { botsIn } from "../../core/bots/roster";
import type { BotDefinition } from "../../core/bots/definition";
import { T10_OFFER } from "../../core/bots/taraguchi";
import { moveKey, type Move } from "../../core/model/move";
import { Segmented } from "../../components/controls";
import { ConfirmBox } from "../../components/ConfirmBox";
import { getLang, msg, t } from "../../i18n/i18n";
import { IS_DESKTOP } from "../../app/desktop/platform";
import { useBoardStore } from "../board/boardStore";
import { useClockStore } from "./clockStore";
import { ClockControl, ClockView } from "./ClockPanel";
import { useBoardNotice } from "../board/boardNotice";
import { useGameStore } from "../board/gameStore";
import { MyRatingCard, MyRatingDetail, ResultRatingLine } from "./MyRating";
import { useMyRatingStore } from "./myRatingStore";
import {
  type ColorChoice,
  type FirstChoice,
  type PlayCategory,
  type PlayGame,
  type PlayMode,
  type PlayRule,
  type RenjuOpening,
  type PlayBlind,
  BLIND_CHOICES,
  blindShown,
} from "./playTypes";
import {
  botName,
  botOf,
  canUndo,
  chosenBot,
  forfeitOnQuit,
  needsForbidden,
  nextSetup,
  remaining,
  threatCells,
  zoneFor,
} from "./playRules";
import { usePlayStore } from "./playStore";

/**
 * «봇과 대국»(`/play`, docs/봇-대국-설계.md §7). 왼쪽 판, 오른쪽 패널(좁은 화면에서는 판 아래). 대국 전에는 봇 ·
 * 옵션 · 모드를 고르고, 대국 중에는 차례 · 물음(교환 · 타라구치 협상) · 힌트 · 무르기 · 기권, 끝나면 리뷰 · 다시 ·
 * 다음 봇.
 */
export function PlayScreen() {
  const attach = usePlayStore((s) => s.attach);
  const detach = usePlayStore((s) => s.detach);
  useEffect(() => {
    attach();
    return detach;
  }, [attach, detach]);
  const game = usePlayStore((s) => s.game);

  return (
    <div className="playscreen" data-k="play">
      <div className="playscreen__board">
        <PlayBoard />
      </div>
      <aside className="playscreen__side" aria-label={t("봇과 대국")}>
        {game ? <GameSide game={game} /> : <SetupSide />}
      </aside>
    </div>
  );
}

// ── 판 ───────────────────────────────────────────────────────────────

function PlayBoard() {
  const game = usePlayStore((s) => s.game);
  const forbidden = usePlayStore((s) => s.forbidden);
  const hint = usePlayStore((s) => s.hint);
  const draft = usePlayStore((s) => s.draftOffers);
  const ask = usePlayStore((s) => s.ask);
  const tap = usePlayStore((s) => s.tap);
  const evalBlack = usePlayStore((s) => s.evalBlack);
  const base = useBoardStore((s) => s.render);
  const showNotice = useBoardNotice((s) => s.show);
  const notice = useBoardNotice((s) => s.text);

  const render: BoardRender = useMemo(() => {
    const stones = game?.moves ?? [];
    const size = base.size;
    const offers =
      ask?.kind === "t10offer" ? draft : ask?.kind === "t10pick" ? (game?.t10?.offers ?? []) : [];
    const candidates = new Map<number, "live" | "done">(
      offers.map((m) => [moveKey(m, size), "live"]),
    );
    const lose = new Set<number>();
    if (game && game.setup.mode === "custom" && !game.result)
      for (const m of threatCells(game)) lose.add(moveKey(m, size));
    const humanPlaces = game && !game.result && !ask;
    // 블라인드(B6): 판이 끝나기 전에는 최근 몇 수만 그린다. 금수 표시도 숨은 돌을 드러내서 끈다(두면 알려 줘요).
    const shown = game && !game.result ? blindShown(game.setup.blind) : null;
    return {
      ...base,
      stones,
      hiddenBefore: shown === null ? 0 : Math.max(0, stones.length - shown),
      lastMove: stones.at(-1) ?? null,
      forbidden: game && needsForbidden(game) && shown === null ? forbidden : [],
      ghosts: [],
      bestMark: hint && game && hint.ply === game.moves.length ? hint.move : null,
      tags: new Map(),
      candidates,
      loseCells: lose,
      blocked: new Set(),
      marks: new Map(),
      waypoints: new Set(),
      zone: humanPlaces ? zoneFor(game) : null,
    };
  }, [game, forbidden, hint, draft, ask, base]);

  const onTap = (m: Move) => {
    const why = tap(m);
    showNotice(why);
  };

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => showNotice(null), 2200);
    return () => window.clearTimeout(id);
  }, [notice, showNotice]);

  return (
    <>
      <div className="boardrow">
        <BoardCanvas render={render} onTap={onTap} keyboard />
      </div>
      {game?.setup.mode === "custom" && evalBlack && evalBlack.ply === game.moves.length && (
        <div
          className="playeval"
          role="meter"
          aria-label={t("흑의 승률")}
          aria-valuenow={Math.round(evalBlack.p * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span className="playeval__fill" style={{ width: `${evalBlack.p * 100}%` }} />
          <span className="playeval__label tnum">
            {t("흑 {n}%", { n: Math.round(evalBlack.p * 100) })}
          </span>
        </div>
      )}
      {notice && (
        <p className="board-notice" role="status">
          {notice}
        </p>
      )}
    </>
  );
}

// ── 봇 얼굴 ─────────────────────────────────────────────────────────────

/** 이니셜 원의 글자색 — 바탕의 밝기로 검정 · 흰색 중 명암비가 큰 쪽(WCAG 상대 휘도). */
function inkOn(hex: string): string {
  const ch = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
  return (l + 0.05) / 0.05 > 1.05 / (l + 0.05) ? "#111111" : "#ffffff";
}

function BotFace({ bot }: { bot: BotDefinition }) {
  const name = botName(bot);
  return (
    <span
      className="botface"
      style={{ background: bot.color, color: inkOn(bot.color) }}
      aria-hidden="true"
    >
      {name.replace(/[^0-9A-Za-z가-힣]/g, "").slice(0, 1) || "?"}
    </span>
  );
}

function BotHeader({ bot, bubble }: { bot: BotDefinition; bubble: string | null }) {
  const adaptive = bot.category === "adaptive";
  const outside =
    !adaptive && (bot.tier === "L" || bot.id === ENGINE_LEVELS[ENGINE_LEVELS.length - 1]!.bot.id);
  return (
    <div className="bothead" data-k="bot-head">
      <BotFace bot={bot} />
      <div className="bothead__text">
        {bubble && (
          <p className="bothead__bubble" role="status">
            {bubble}
          </p>
        )}
        <p className="bothead__name">
          {botName(bot)} <span className="bothead__rating tnum">{shownRating(bot)}</span>
        </p>
        {adaptive && (
          <p className="panel__hint">
            {t("판 흐름에 따라 세기가 바뀌어요. 지금 세기의 레이팅이에요")}
          </p>
        )}
        {outside && (
          <p className="panel__hint">{t("사람 기보 밖의 구간이라 늘인 추정 레이팅이에요")}</p>
        )}
      </div>
    </div>
  );
}

// ── 고르기 ─────────────────────────────────────────────────────────────

const MODE_NOTE: Record<PlayMode, string> = {
  challenge: msg("도움 없이 둬요"),
  friendly: msg("힌트 3번 · 무르기 3번"),
  custom: msg("평가 막대 · 위협 표시 · 무르기 무제한"),
  reference: msg("도움 없이 둬요"),
};

const BLIND_LABEL: Record<PlayBlind, string> = {
  off: msg("끔"),
  "8": msg("8수"),
  "4": msg("4수"),
  "2": msg("2수"),
  "0": msg("모두 숨김"),
};

const CATEGORY_LABEL: Record<PlayCategory, string> = {
  intro: msg("입문"),
  beginner: msg("초심자"),
  intermediate: msg("중급"),
  style: msg("스타일"),
  adaptive: msg("적응형"),
  engine: msg("엔진"),
  reference: msg("기준 대국"),
};
const CATEGORY_NOTE: Record<PlayCategory, string> = {
  intro: msg("오목을 막 배우는 봇이에요. 바로 생긴 4 도 가끔 못 봐요"),
  beginner: msg("띈 3 이나 멀리 떨어진 위협을 가끔 놓치는 봇이에요. 레이팅은 대국으로 잰 값이에요"),
  intermediate: msg(
    "바로 보이는 위협은 막지만 짧은 VCF 까지만 보는 봇이에요. 레이팅은 대국으로 잰 값이에요",
  ),
  style: msg("성격이 있는 봇이에요. 레이팅은 대국으로 잰 값이에요"),
  adaptive: msg(
    "지고 있으면 세게, 이기고 있으면 느슨하게 둬요. 판이 끝나면 내 추정 레이팅에 맞춰 옮겨요",
  ),
  engine: msg("성격 없는 순수 세기 사다리예요. 레이팅은 대국으로 잰 값이에요"),
  reference: msg(
    "고정 앵커인 엔진 단계와 균형 개시로 흑백을 번갈아 둬요. 결과를 파일로 내보내 영점 교정에 보태 주세요",
  ),
};
/** 분류 단추(기준 대국은 레이팅 카드에서 연다). */
const PICK_CATEGORIES = [
  "intro",
  "beginner",
  "intermediate",
  "style",
  "adaptive",
  "engine",
] as const;

/** 목록으로 보여 주는 명단 분류. */
type ListCategory = "intro" | "beginner" | "intermediate" | "style";

const lang = () => (getLang() === "en" ? "en" : "ko");

/** 고르는 화면의 말풍선 — 봇의 첫 인사, 없으면 소개. */
function greeting(bot: BotDefinition): string | null {
  const g = bot.lines.greet?.[0] ?? bot.blurb;
  return g ? g[lang()] : null;
}

function AdaptiveList() {
  const setup = usePlayStore((s) => s.setup);
  const setSetup = usePlayStore((s) => s.setSetup);
  const chosen = chosenBot(setup);
  return (
    <ul className="botlist" data-k="bot-list">
      {ADAPTIVE.map((a) => {
        const [lo, hi] = adaptiveRange(a);
        return (
          <li key={a.id}>
            <button
              type="button"
              className="botlist__item"
              aria-pressed={a.id === chosen.id}
              data-bot={a.id}
              onClick={() => setSetup({ botId: a.id })}
            >
              <span
                className="botface"
                style={{ background: a.color, color: inkOn(a.color) }}
                aria-hidden="true"
              >
                {(getLang() === "en" ? a.name.en : a.name.ko).slice(0, 1)}
              </span>
              <span className="botlist__text">
                <span className="botlist__name">
                  {getLang() === "en" ? a.name.en : a.name.ko}{" "}
                  <span className="bothead__rating tnum">
                    {lo} ~ {hi}
                  </span>
                </span>
                <span className="botlist__blurb">{a.blurb[lang()]}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function BotList({ category }: { category: ListCategory }) {
  const setup = usePlayStore((s) => s.setup);
  const setSetup = usePlayStore((s) => s.setSetup);
  const chosen = chosenBot(setup);
  return (
    <ul className="botlist" data-k="bot-list">
      {botsIn(category).map((b) => (
        <li key={b.id}>
          <button
            type="button"
            className="botlist__item"
            aria-pressed={b.id === chosen.id}
            data-bot={b.id}
            onClick={() => setSetup({ botId: b.id })}
          >
            <BotFace bot={b} />
            <span className="botlist__text">
              <span className="botlist__name">
                {botName(b)} <span className="bothead__rating tnum">{shownRating(b)}</span>
              </span>
              {b.blurb && <span className="botlist__blurb">{b.blurb[lang()]}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function SetupSide() {
  const [view, setView] = useState<"setup" | "rating">("setup");
  const setSetup = usePlayStore((s) => s.setSetup);
  if (view === "rating")
    return (
      <MyRatingDetail
        onClose={() => setView("setup")}
        onPick={(patch) => {
          setSetup(patch);
          setView("setup");
        }}
      />
    );
  return <SetupPanels onRating={() => setView("rating")} />;
}

function SetupPanels({ onRating }: { onRating: () => void }) {
  const setup = usePlayStore((s) => s.setup);
  const setSetup = usePlayStore((s) => s.setSetup);
  const start = usePlayStore((s) => s.start);
  const busy = usePlayStore((s) => s.busy);
  const stopOther = usePlayStore((s) => s.stopOtherAndStart);
  const restoreNote = usePlayStore((s) => s.restoreNote);
  const profile = useMyRatingStore((s) => s.profile);
  const reference = setup.category === "reference";
  const engine = setup.category === "engine" || reference;
  const chosen = levelOf(reference ? clampReferenceLevel(setup.level) : setup.level);
  const bot = engine ? chosen.bot : chosenBot(setup);
  const lo = reference ? REFERENCE_LEVELS[0]! : 1;
  const hi = reference ? REFERENCE_LEVELS.at(-1)! : ENGINE_LEVELS.length;

  return (
    <>
      {restoreNote && (
        <p className="panel panel--notice panel__hint" role="status" data-k="play-restore-note">
          {t(restoreNote)}
        </p>
      )}
      {!reference && <MyRatingCard onOpen={onRating} />}
      <section className="panel" data-k="play-setup">
        <BotHeader
          bot={bot}
          bubble={engine ? t("엔진 {n}단계예요", { n: chosen.level }) : greeting(bot)}
        />
        {reference ? (
          <div className="panel__actions">
            <p className="panel__hint panel__hint--inline">
              {t("기준 대국 · 공개 레이팅 {r}", { r: profile?.rating ?? "?" })}
            </p>
            <button type="button" onClick={() => setSetup({ category: "engine" })}>
              {t("기준 대국 그만두기")}
            </button>
          </div>
        ) : (
          // 분류가 다섯이라 좁은 패널(영어)에서는 한 줄에 안 들어가요: 숨은 가로 스크롤 대신 줄을 바꿔요.
          <div className="play__wrapseg">
            <Segmented<PlayCategory>
              label={t("봇 분류")}
              value={setup.category}
              options={PICK_CATEGORIES.map((c) => ({
                value: c,
                label: t(CATEGORY_LABEL[c]),
              }))}
              onChange={(category) => setSetup({ category })}
            />
          </div>
        )}
        <p className="panel__hint">{t(CATEGORY_NOTE[setup.category])}</p>
        {setup.category === "adaptive" ? (
          <AdaptiveList />
        ) : !engine ? (
          <BotList category={setup.category as ListCategory} />
        ) : (
          <label className="levelslider">
            <span className="levelslider__label">
              {t("{n}단계", { n: chosen.level })} · <span className="tnum">{shownRating(bot)}</span>
            </span>
            <input
              type="range"
              min={lo}
              max={hi}
              step={1}
              value={chosen.level}
              aria-label={t("엔진 단계")}
              aria-valuetext={t("{n}단계, 레이팅 {r}", { n: chosen.level, r: shownRating(bot) })}
              onChange={(e) => setSetup({ level: Number(e.target.value) })}
            />
            <span className="levelslider__ends tnum" aria-hidden="true">
              <span>{shownRating(levelOf(lo).bot)}</span>
              <span>{shownRating(levelOf(hi).bot)}</span>
            </span>
          </label>
        )}
      </section>

      <section className="panel" data-k="play-options">
        <h2 className="panel__title">{t("옵션")}</h2>
        {reference ? (
          <p className="panel__hint" data-k="reference-rules">
            {t("렌주 · 균형 5수 개시 · 흑백 번갈아 · 도움 없음")}
          </p>
        ) : (
          <div className="panel__rows">
            <OptRow label={t("규칙")}>
              <Segmented<PlayRule>
                label={t("규칙")}
                value={setup.rule}
                options={[
                  { value: "renju", label: t("렌주") },
                  { value: "taraguchi10", label: t("타라구치-10") },
                ]}
                onChange={(rule) => setSetup({ rule })}
              />
            </OptRow>
            {setup.rule === "renju" ? (
              <>
                <OptRow label={t("내 색")}>
                  <Segmented<ColorChoice>
                    label={t("내 색")}
                    value={setup.color}
                    options={[
                      { value: "black", label: t("흑") },
                      { value: "white", label: t("백") },
                      { value: "random", label: t("무작위") },
                    ]}
                    onChange={(color) => setSetup({ color })}
                  />
                </OptRow>
                <OptRow label={t("개시")}>
                  <Segmented<RenjuOpening>
                    label={t("개시")}
                    value={setup.opening}
                    options={[
                      { value: "none", label: t("자유") },
                      { value: "swapFirst", label: t("첫 수 교환") },
                    ]}
                    onChange={(opening) => setSetup({ opening })}
                  />
                </OptRow>
                {setup.opening === "none" && (
                  <p className="panel__hint" data-k="t10-advice">
                    {t("자유 렌주는 흑이 유리한 규칙이에요(균형 대국은 타라구치-10 추천)")}
                  </p>
                )}
              </>
            ) : (
              <OptRow label={t("처음 흑")}>
                <Segmented<FirstChoice>
                  label={t("처음 흑을 쥘 쪽")}
                  value={setup.first}
                  options={[
                    { value: "me", label: t("나") },
                    { value: "bot", label: t("봇") },
                    { value: "random", label: t("무작위") },
                  ]}
                  onChange={(first) => setSetup({ first })}
                />
              </OptRow>
            )}
            <OptRow label={t("모드")}>
              <Segmented<PlayMode>
                label={t("모드")}
                value={setup.mode}
                options={[
                  { value: "challenge", label: t("도전") },
                  { value: "friendly", label: t("친선") },
                  { value: "custom", label: t("사용자 정의") },
                ]}
                onChange={(mode) => setSetup({ mode })}
              />
            </OptRow>
            <p className="panel__hint">{t(MODE_NOTE[setup.mode])}</p>
            <OptRow label={t("블라인드")}>
              <div className="play__wrapseg">
                <Segmented<PlayBlind>
                  label={t("블라인드")}
                  value={setup.blind}
                  options={BLIND_CHOICES.map((b) => ({ value: b, label: t(BLIND_LABEL[b]) }))}
                  onChange={(blind) => setSetup({ blind })}
                />
              </div>
            </OptRow>
            {setup.blind !== "off" && (
              <p className="panel__hint" data-k="blind-note">
                {t(
                  "최근 수만 보여요. 승패 · 금수는 진짜 판으로 정하고, 이 판은 레이팅 추정에 넣지 않아요",
                )}
              </p>
            )}
            {IS_DESKTOP && (
              <OptRow label={t("대국 시계")}>
                <ClockControl />
              </OptRow>
            )}
          </div>
        )}
        {busy && (
          <p className="panel__hint" data-k="play-busy">
            {busy === "review"
              ? t("게임 리뷰가 엔진을 쓰고 있어요. 멈추고 시작할까요?")
              : t("국면 증명이 엔진을 쓰고 있어요. 멈추고 시작할까요?")}
          </p>
        )}
        <div className="panel__actions">
          {busy ? (
            <button type="button" className="button--primary" onClick={stopOther}>
              {t("멈추고 시작")}
            </button>
          ) : (
            <button type="button" className="button--primary" data-k="play-start" onClick={start}>
              {t("플레이")}
            </button>
          )}
        </div>
      </section>
    </>
  );
}

function OptRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="srow srow--panel" data-wide>
      <div className="srow__text">
        <span className="srow__label">{label}</span>
      </div>
      <div className="srow__control">{children}</div>
    </div>
  );
}

// ── 대국 중 ─────────────────────────────────────────────────────────────

function GameSide({ game }: { game: PlayGame }) {
  const thinking = usePlayStore((s) => s.thinking);
  const reading = usePlayStore((s) => s.reading);
  const bubble = usePlayStore((s) => s.bubble);
  const ask = usePlayStore((s) => s.ask);
  const stalled = usePlayStore((s) => s.stalled);
  const busy = usePlayStore((s) => s.busy);
  const undo = usePlayStore((s) => s.undo);
  const askHint = usePlayStore((s) => s.askHint);
  const resign = usePlayStore((s) => s.resign);
  const leave = usePlayStore((s) => s.leave);
  const retry = usePlayStore((s) => s.retry);
  const stopOther = usePlayStore((s) => s.stopOtherAndStart);
  const clockOn = useClockStore((s) => IS_DESKTOP && s.settings.enabled);
  // 데스크톱의 «시간 초과 확인»처럼 알리기만 한다 — 판은 이어서 둔다(데스크톱 checkTimeout 과 같다).
  const timeUp = useClockStore((s) => clockOn && s.clock.timedOutNotified);
  const [confirm, setConfirm] = useState<"resign" | "leave" | null>(null);
  const bot = botOf(game);
  const me = game.humanBlack ? t("흑") : t("백");
  const botColor = game.humanBlack ? t("백") : t("흑");
  const left = remaining(game);
  const n = game.moves.length;
  const myTurn = !game.result && !ask && !thinking;

  const status = game.result
    ? null
    : thinking
      ? t("봇이 생각 중이에요")
      : ask
        ? null
        : t("내 차례예요 ({color})", { color: me });

  return (
    <>
      <section className="panel" data-k="play-game">
        <BotHeader bot={bot} bubble={bubble} />
        <p className="playcolors" data-k="play-colors">
          <span className="playcolors__side">
            <span
              className="stonechip"
              data-color={game.humanBlack ? "white" : "black"}
              aria-hidden="true"
            />
            {t("봇 {color}", { color: botColor })}
          </span>
          <span className="playcolors__side">
            <span
              className="stonechip"
              data-color={game.humanBlack ? "black" : "white"}
              aria-hidden="true"
            />
            {t("나 {color}", { color: me })}
          </span>
          <span className="tnum">{t("{n}수", { n })}</span>
        </p>
        {clockOn && <ClockView computer={t("봇")} human={t("나")} />}
        {timeUp && !game.result && (
          <p className="panel__hint" role="status" data-k="play-timeup">
            {t("시간이 다 됐어요. 판은 이어서 둘 수 있어요")}
          </p>
        )}
        {status && (
          <p
            className="panel__hint"
            role="status"
            data-k="play-status"
            data-thinking={thinking || undefined}
          >
            {status}
          </p>
        )}
        {stalled && (
          <div className="panel__actions">
            <p className="panel__hint panel__hint--inline">
              {busy ? t("다른 작업이 엔진을 쓰고 있어요") : t("엔진이 답하지 않았어요")}
            </p>
            <button type="button" className="button--tonal" onClick={busy ? stopOther : retry}>
              {busy ? t("멈추고 잇기") : t("다시 시도")}
            </button>
          </div>
        )}
      </section>

      {ask && <AskCard game={game} />}

      {game.result ? (
        <ResultCard game={game} />
      ) : (
        <section className="panel" data-k="play-actions">
          <div className="panel__actions">
            {left.hints > 0 && (
              <button
                type="button"
                className="button--tonal"
                disabled={!myTurn || reading || zoneFor(game) !== null}
                onClick={askHint}
              >
                {Number.isFinite(left.hints) ? t("힌트 {n}", { n: left.hints }) : t("힌트")}
              </button>
            )}
            {left.undos > 0 && (
              <button type="button" disabled={!!ask || !canUndo(game)} onClick={undo}>
                {Number.isFinite(left.undos) ? t("무르기 {n}", { n: left.undos }) : t("무르기")}
              </button>
            )}
            <button type="button" disabled={n === 0} onClick={() => setConfirm("resign")}>
              {t("기권")}
            </button>
            <button type="button" onClick={() => setConfirm("leave")}>
              {t("그만두기")}
            </button>
          </div>
          {game.adaptive ? (
            <p className="panel__hint">
              {t("적응형 봇과 둔 판은 내 렌주 레이팅 추정에 넣지 않아요")}
            </p>
          ) : game.setup.mode === "custom" ? (
            <p className="panel__hint">
              {t("사용자 정의 모드 판은 내 렌주 레이팅 추정에 넣지 않아요")}
            </p>
          ) : game.setup.mode === "friendly" ? (
            <p className="panel__hint">{t("도움을 쓴 판은 내 렌주 레이팅 추정에 넣지 않아요")}</p>
          ) : null}
        </section>
      )}
      {confirm && (
        <ConfirmBox
          className="panel panel--notice"
          danger
          text={
            confirm === "resign"
              ? t("기권할까요? 이 판은 진 것으로 남아요")
              : forfeitOnQuit(game)
                ? t("대국을 그만둘까요? 이 판은 기권으로 기록돼요")
                : t("대국을 그만둘까요? 끝내지 않은 판은 기록에 남지 않아요")
          }
          confirmLabel={confirm === "resign" ? t("기권") : t("그만두기")}
          cancelLabel={t("계속 두기")}
          onConfirm={() => {
            if (confirm === "resign") resign();
            else leave();
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </>
  );
}

function AskCard({ game }: { game: PlayGame }) {
  const ask = usePlayStore((s) => s.ask)!;
  const answerSwap = usePlayStore((s) => s.answerSwap);
  const chooseT10 = usePlayStore((s) => s.chooseT10);
  const confirmOffers = usePlayStore((s) => s.confirmOffers);
  const draft = usePlayStore((s) => s.draftOffers);
  const get = (n: number) => (n % 2 === 0 ? t("흑") : t("백"));
  if (ask.kind === "swap") {
    // 바꾸면 방금 수를 둔 색을 갖는다.
    const take = get(ask.after - 1);
    return (
      <section className="panel panel--notice" data-k="play-ask" data-ask="swap">
        <h2 className="panel__title">{t("색을 바꿀까요?")}</h2>
        <p className="panel__hint">
          {t("{n}수 뒤예요. 바꾸면 내가 {color}이 돼요", { n: ask.after, color: take })}
        </p>
        <div className="panel__actions">
          <button type="button" className="button--primary" onClick={() => answerSwap(true)}>
            {t("바꾸기")}
          </button>
          <button type="button" onClick={() => answerSwap(false)}>
            {t("그대로")}
          </button>
        </div>
      </section>
    );
  }
  if (ask.kind === "t10choice") {
    return (
      <section className="panel panel--notice" data-k="play-ask" data-ask="t10choice">
        <h2 className="panel__title">{t("4수 뒤 고르기")}</h2>
        <p className="panel__hint">
          {t("색을 바꾸거나, 5수를 가운데 9×9 안에 두거나, 5수 후보 열 개를 내요")}
        </p>
        <div className="panel__actions">
          <button type="button" onClick={() => chooseT10("swap")}>
            {t("색 바꾸기")}
          </button>
          <button type="button" className="button--primary" onClick={() => chooseT10(1)}>
            {t("5수 두기")}
          </button>
          <button type="button" onClick={() => chooseT10(2)}>
            {t("후보 열 개 내기")}
          </button>
        </div>
      </section>
    );
  }
  if (ask.kind === "t10offer") {
    return (
      <section className="panel panel--notice" data-k="play-ask" data-ask="t10offer">
        <h2 className="panel__title">{t("5수 후보 놓기")}</h2>
        <p className="panel__hint">
          {t("판 어디든 열 개를 놓아요. 서로 대칭인 자리는 안 돼요. 다시 누르면 빠져요")}
        </p>
        <p className="panel__hint tnum">{`${draft.length} / ${T10_OFFER}`}</p>
        <div className="panel__actions">
          <button
            type="button"
            className="button--primary"
            disabled={draft.length !== T10_OFFER}
            onClick={confirmOffers}
          >
            {t("후보 내기")}
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="panel panel--notice" data-k="play-ask" data-ask="t10pick">
      <h2 className="panel__title">{t("5수 고르기")}</h2>
      <p className="panel__hint">
        {t("봇이 낸 후보 {n}개 중 하나를 눌러 남겨요. 그다음 6수를 둬요", {
          n: game.t10?.offers.length ?? 0,
        })}
      </p>
    </section>
  );
}

const END_TEXT: Record<string, string> = {
  five: msg("5목 완성"),
  boardFull: msg("판이 다 찼어요"),
  resigned: msg("기권"),
  noMove: msg("둘 곳이 없어요"),
};

function ResultCard({ game }: { game: PlayGame }) {
  const rematch = usePlayStore((s) => s.rematch);
  const nextBot = usePlayStore((s) => s.nextBot);
  const leave = usePlayStore((s) => s.leave);
  const navigate = useNavigate();
  const recordFailed = usePlayStore((s) => s.recordFailed);
  const r = game.result!;
  const me = game.humanBlack ? "black" : "white";
  const head = r.winner === null ? t("비겼어요") : r.winner === me ? t("이겼어요") : t("졌어요");
  const toReview = () => {
    useGameStore.getState().loadMoves(game.moves, {
      name: t("봇 대국 {name}", { name: botName(botOf(game)) }),
      what: "봇 대국 리뷰",
    });
    navigate("/research/review");
    void import("../research/review/reviewStore").then(({ useReviewStore }) =>
      useReviewStore.getState().reviewBoard(),
    );
  };
  return (
    <section className="panel" data-k="play-result">
      <h2 className="panel__title">{head}</h2>
      <p className="panel__hint">
        {t(END_TEXT[r.end] ?? "")} · {t("{n}수", { n: game.moves.length })}
      </p>
      <ResultRatingLine />
      {recordFailed && (
        <p className="panel__hint" role="alert" data-k="play-record-failed">
          {t("이 판을 기록에 남기지 못했어요. 내 레이팅 추정에도 들지 않아요")}
        </p>
      )}
      <div className="panel__actions">
        <button type="button" className="button--primary" onClick={toReview}>
          {t("리뷰하기")}
        </button>
        <button type="button" className="button--tonal" onClick={rematch}>
          {t("다시 하기")}
        </button>
        {nextSetup(game.setup) && (
          <button type="button" onClick={nextBot}>
            {t("다음 봇")}
          </button>
        )}
        <button type="button" onClick={leave}>
          {t("다른 봇 고르기")}
        </button>
      </div>
    </section>
  );
}
