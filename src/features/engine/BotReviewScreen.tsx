import { useEffect, useMemo, useRef, useState } from "react";
import { BoardCanvas } from "../../core/board/BoardCanvas";
import type { BoardRender } from "../../core/board/board-renderer";
import { awkwardMoves, type AwkwardKind } from "../../core/bots/awkward";
import type { BotDefinition } from "../../core/bots/definition";
import { Grid, colorToMove } from "../../core/bots/grid";
import { ENGINE_LEVELS, ratingOf } from "../../core/bots/levels";
import {
  NoMoveError,
  chooseMove,
  newBotGameState,
  type BotGameState,
} from "../../core/bots/policy";
import { anyBot, ROSTER } from "../../core/bots/roster";
import { seededRng } from "../../core/bots/rng";
import { threatsAt } from "../../core/bots/shapes";
import { tf } from "../../core/model/pos-key";
import { COUNT, representative } from "../../core/opening/opening26";
import { fromKey, label, moveKey, type Move } from "../../core/model/move";
import { storeEnginePort } from "../../engine/bot-port";
import { useEngineStore } from "../../engine/engine-state";
import { msg, t } from "../../i18n/i18n";
import { useBoardStore } from "../board/boardStore";

/**
 * 사람 눈 검수(`/dev/bot-review`, docs/봇-대국-설계.md §8 B4). 메뉴에 없다. 두 봇을 골라 이 기기의 엔진으로 한 판 두게
 * 하고(앱 · 아레나와 같은 정책), 수마다 봇이 왜 그 수를 뒀는지(북 · 선택 · 지각 실수 · 막기)와 자동 검출 표시
 * (`core/bots/awkward.ts`)를 보며 어색한 수에 표시와 메모를 단다. 아레나 판 파일(`games-*.jsonl`)을 불러와 다시
 * 볼 수도 있다. 표시는 이 브라우저에 남고 JSON 으로 내보낸다.
 */

interface Step {
  move: Move;
  reason?: string;
  lapse?: string | null;
  value?: number | null;
  /** 무게가 큰 후보 셋(좌표 · 값 · 무게 비율). */
  top?: string;
}
interface ReviewGame {
  key: string;
  black: string;
  white: string;
  opening: number;
  steps: Step[];
  score: number | null;
}
interface Mark {
  ply: number;
  note: string;
}

const STORE_KEY = "zenyth.botReview.v1";
const loadMarks = (): Record<string, Mark[]> => {
  try {
    return (JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, Mark[]>) ?? {};
  } catch {
    return {};
  }
};

const ALL: BotDefinition[] = [...ROSTER, ...ENGINE_LEVELS.map((l) => l.bot)].sort(
  (a, b) => ratingOf(a) - ratingOf(b),
);
const nameOf = (id: string) => {
  const b = anyBot(id);
  return b ? `${b.name.ko} ${ratingOf(b)}` : id;
};

const KIND_TEXT: Record<AwkwardKind, string> = {
  far: msg("멀리 떨어진 수"),
  missedFive: msg("5 를 놓침"),
  ignoredFour: msg("4 를 안 막음"),
  ignoredThree: msg("열린 3 을 안 막음"),
};
const REASON_TEXT: Record<string, string> = {
  win: msg("5 완성"),
  block: msg("4 막기"),
  lost: msg("진 판"),
  select: msg("선택"),
  lapse: msg("지각 실수"),
  book: msg("북"),
};

/** 개시: 0 이면 천원 한 수, 1.. 이면 26주형(씨앗으로 대칭). */
function openingMoves(opening: number, seed: number): Move[] {
  if (opening <= 0) return [{ x: 7, y: 7 }];
  return representative((opening - 1) % COUNT).map((m) => tf(seed % 8, 15, m));
}

export function BotReviewScreen() {
  const [black, setBlack] = useState("engine-10");
  const [white, setWhite] = useState("kongi");
  const [opening, setOpening] = useState(0);
  const [seed, setSeed] = useState(1);
  const [game, setGame] = useState<ReviewGame | null>(null);
  const [loaded, setLoaded] = useState<ReviewGame[]>([]);
  const [cursor, setCursor] = useState(0);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);
  const [marks, setMarks] = useState<Record<string, Mark[]>>(loadMarks);
  const stop = useRef(false);
  const base = useBoardStore((s) => s.render);
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );

  const play = async () => {
    const b = anyBot(black);
    const w = anyBot(white);
    if (!b || !w) return;
    setFailed(false);
    setRunning(true);
    stop.current = false;
    const open = openingMoves(opening, seed);
    const g: ReviewGame = {
      key: `${black}|${white}|${opening}|${seed}`,
      black,
      white,
      opening: open.length,
      steps: open.map((move) => ({ move })),
      score: null,
    };
    setGame(g);
    setCursor(open.length);
    try {
      const s = useEngineStore.getState();
      const engine = storeEnginePort({ botSearch: s.botSearch, botForbidden: s.botForbidden });
      const rngs = [seededRng(seed * 2 + 1), seededRng(seed * 2 + 2)];
      const states: BotGameState[] = [newBotGameState(), newBotGameState()];
      const moves = [...open];
      const grid = Grid.fromMoves(moves);
      let score = 0.5;
      while (moves.length < 225 && !stop.current) {
        const k = moves.length % 2;
        let d;
        try {
          d = await chooseMove({ moves, bot: k ? w : b, rng: rngs[k]!, engine, state: states[k]! });
        } catch (e) {
          if (e instanceof NoMoveError) break;
          throw e;
        }
        states[k] = d.state;
        const total = d.considered.reduce((s2, c) => s2 + c.weight, 0) || 1;
        const top = [...d.considered]
          .sort((x, y) => y.weight - x.weight)
          .slice(0, 3)
          .map(
            (c) =>
              `${label(c.move)} ${Math.round(c.value)} (${Math.round((100 * c.weight) / total)}%)`,
          )
          .join(", ");
        grid.set(d.move.x, d.move.y, colorToMove(moves.length));
        moves.push(d.move);
        g.steps = [
          ...g.steps,
          { move: d.move, reason: d.reason, lapse: d.lapse, value: d.value, top },
        ];
        setGame({ ...g });
        setCursor(moves.length);
        if (threatsAt(grid, d.move).some((x) => x.kind === "five")) {
          score = k === 0 ? 1 : 0;
          break;
        }
      }
      g.score = stop.current ? null : score;
      setGame({ ...g });
    } catch {
      setFailed(true);
    } finally {
      setRunning(false);
    }
  };

  /** 아레나 판 파일(`games-*.jsonl`, 한 줄에 한 판). */
  const loadFile = async (f: File) => {
    const rows: ReviewGame[] = [];
    for (const l of (await f.text()).split("\n")) {
      if (!l.trim()) continue;
      try {
        const x = JSON.parse(l) as {
          id: number;
          black: string;
          white: string;
          opening: number[];
          moves: number[];
          score: number;
        };
        rows.push({
          key: `arena|${x.id}|${x.black}|${x.white}`,
          black: x.black,
          white: x.white,
          opening: x.opening.length,
          steps: x.moves.map((k) => ({ move: fromKey(k) })),
          score: x.score,
        });
      } catch {
        /* 판이 아닌 줄 */
      }
    }
    setLoaded(rows);
    if (rows[0]) {
      setGame(rows[0]);
      setCursor(rows[0].steps.length);
    }
  };

  const auto = useMemo(() => {
    const m = new Map<number, AwkwardKind[]>();
    if (!game) return m;
    for (const a of awkwardMoves(
      game.steps.map((s) => s.move),
      game.opening,
    ))
      m.set(a.ply, [...(m.get(a.ply) ?? []), a.kind]);
    return m;
  }, [game]);

  const mine = game ? (marks[game.key] ?? []) : [];
  const setMine = (next: Mark[]) => {
    if (!game) return;
    const all = { ...marks, [game.key]: next };
    setMarks(all);
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  };
  const toggle = (ply: number) =>
    setMine(
      mine.some((x) => x.ply === ply)
        ? mine.filter((x) => x.ply !== ply)
        : [...mine, { ply, note: "" }].sort((a, b) => a.ply - b.ply),
    );

  const exportFile = () => {
    const body = JSON.stringify(
      {
        games: Object.entries(marks)
          .filter(([, v]) => v.length > 0)
          .map(([key, v]) => ({ key, marks: v })),
        current: game && {
          key: game.key,
          black: game.black,
          white: game.white,
          score: game.score,
          moves: game.steps.map((s) => moveKey(s.move)),
          steps: game.steps,
          auto: [...auto].map(([ply, kinds]) => ({ ply, kinds })),
        },
      },
      null,
      1,
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    a.download = "bot-review.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const stones = game ? game.steps.slice(0, cursor).map((s) => s.move) : [];
  const render: BoardRender = {
    ...base,
    stones,
    lastMove: stones.at(-1) ?? null,
    forbidden: [],
    ghosts: [],
    bestMark: null,
    tags: new Map(),
    candidates: new Map(),
    loseCells: new Set(),
    blocked: new Set(),
    marks: new Map(),
    waypoints: new Set(),
    zone: null,
  };

  const botSelect = (value: string, set: (v: string) => void, aria: string) => (
    <select value={value} aria-label={aria} onChange={(e) => set(e.target.value)}>
      {ALL.map((b) => (
        <option key={b.id} value={b.id}>
          {nameOf(b.id)}
        </option>
      ))}
    </select>
  );

  return (
    <div className="playscreen" data-k="bot-review">
      <div className="playscreen__board">
        <div className="boardrow">
          <BoardCanvas render={render} onTap={() => {}} keyboard={false} />
        </div>
        <div className="panel__actions">
          <button type="button" onClick={() => setCursor(game?.opening ?? 0)}>
            {t("처음")}
          </button>
          <button type="button" onClick={() => setCursor((c) => Math.max(0, c - 1))}>
            {t("앞 수")}
          </button>
          <button
            type="button"
            onClick={() => setCursor((c) => Math.min(game?.steps.length ?? 0, c + 1))}
          >
            {t("다음 수")}
          </button>
          <button type="button" onClick={() => setCursor(game?.steps.length ?? 0)}>
            {t("끝")}
          </button>
        </div>
      </div>
      <aside className="playscreen__side">
        <section className="panel">
          <h2 className="panel__title">{t("봇 검수")}</h2>
          <p className="panel__hint">
            {t(
              "두 봇이 이 기기의 엔진으로 한 판 둬요. 어색한 수를 눌러 표시하고 메모를 달아 내보내 주세요",
            )}
          </p>
          <div className="panel__rows">
            <label>
              {t("흑")} {botSelect(black, setBlack, t("흑 봇"))}
            </label>
            <label>
              {t("백")} {botSelect(white, setWhite, t("백 봇"))}
            </label>
            <label>
              {t("개시")}{" "}
              <select value={opening} onChange={(e) => setOpening(Number(e.target.value))}>
                <option value={0}>{t("천원 한 수")}</option>
                {Array.from({ length: COUNT }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i < 13 ? `D${i + 1}` : `I${i - 12}`}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("씨앗")}{" "}
              <input
                type="number"
                min={1}
                value={seed}
                onChange={(e) => setSeed(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>
          </div>
          <div className="panel__actions">
            <button
              type="button"
              className="button--primary"
              disabled={running}
              onClick={() => void play()}
            >
              {running ? t("두는 중") : t("두기")}
            </button>
            {running && (
              <button type="button" onClick={() => (stop.current = true)}>
                {t("멈추기")}
              </button>
            )}
            <label className="button--tonal">
              {t("아레나 판 불러오기")}
              <input
                type="file"
                accept=".jsonl,.json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void loadFile(f);
                }}
              />
            </label>
            <button type="button" onClick={exportFile} disabled={Object.keys(marks).length === 0}>
              {t("내보내기")}
            </button>
          </div>
          {failed && <p className="panel__hint">{t("엔진을 쓸 수 없어 멈췄어요")}</p>}
          {loaded.length > 0 && (
            <select
              aria-label={t("불러온 판")}
              value={game?.key ?? ""}
              onChange={(e) => {
                const g = loaded.find((x) => x.key === e.target.value);
                if (g) {
                  setGame(g);
                  setCursor(g.steps.length);
                }
              }}
            >
              {loaded.map((g) => (
                <option key={g.key} value={g.key}>
                  {`${g.key.split("|")[1]} ${nameOf(g.black)} / ${nameOf(g.white)} (${g.score})`}
                </option>
              ))}
            </select>
          )}
        </section>
        {game && (
          <section className="panel" data-k="bot-review-moves">
            <h2 className="panel__title">
              {`${nameOf(game.black)} / ${nameOf(game.white)}`}
              {game.score !== null &&
                ` · ${game.score === 1 ? t("흑 승") : game.score === 0 ? t("백 승") : t("비김")}`}
            </h2>
            <ol className="reviewlist">
              {game.steps.map((s, i) =>
                i < game.opening ? null : (
                  <li key={i} data-cur={i === cursor - 1 || undefined}>
                    <button type="button" onClick={() => setCursor(i + 1)}>
                      {`${i + 1}. ${i % 2 ? "○" : "●"} ${label(s.move)}`}
                    </button>
                    {s.reason && <span> {t(REASON_TEXT[s.reason] ?? s.reason)}</span>}
                    {s.value !== undefined && s.value !== null && (
                      <span className="tnum"> {Math.round(s.value)}</span>
                    )}
                    {(auto.get(i) ?? []).map((k) => (
                      <strong key={k}> {t(KIND_TEXT[k])}</strong>
                    ))}
                    {s.top && <small> {s.top}</small>}
                    <label>
                      <input
                        type="checkbox"
                        checked={mine.some((x) => x.ply === i)}
                        onChange={() => toggle(i)}
                      />
                      {t("어색해요")}
                    </label>
                    {mine.some((x) => x.ply === i) && (
                      <input
                        type="text"
                        aria-label={t("메모")}
                        value={mine.find((x) => x.ply === i)!.note}
                        onChange={(e) =>
                          setMine(
                            mine.map((x) => (x.ply === i ? { ...x, note: e.target.value } : x)),
                          )
                        }
                      />
                    )}
                  </li>
                ),
              )}
            </ol>
          </section>
        )}
      </aside>
    </div>
  );
}
