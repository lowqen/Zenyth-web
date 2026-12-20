import { create } from "zustand";
import { LEVELS_ENGINE_SHA } from "../../core/bots/levels";
import { estimate, weighGames, type CountedGame, type Estimate } from "../../core/bots/my-rating";
import {
  arenaNameOf,
  validProfile,
  type ReferenceExport,
  type ReferenceProfile,
} from "../../core/bots/reference";
import { botInfo } from "../../core/bots/roster";
import { db, type BotGameRow } from "../../data/db";
import { readJsonPref, writeJsonPref } from "../../data/prefs";

/**
 * 내 렌주 레이팅 추정(docs/봇-대국-설계.md §7.2)의 화면 쪽 상태. 원자료는 IndexedDB `botGames` 이고, 숫자는 늘 그
 * 판들로 처음부터 다시 계산한다(봇을 다시 재거나 척도가 바뀌어도 판을 둘 때의 숫자에 묶이지 않는다). 기준 대국(§4.6)의
 * 공개 레이팅과 다음 판 번호는 이 브라우저의 localStorage 에 둔다.
 */

const REF_KEY = "zenyth.reference.v1";

export interface MyRatingState {
  rows: BotGameRow[];
  loaded: boolean;
  estimate: Estimate | null;
  counted: CountedGame[];
  /** 기준 대국 참가자의 공개 레이팅. */
  profile: ReferenceProfile | null;
  /** 다음 기준 대국의 번호(개시 · 색 차례). */
  round: number;
  refresh: () => Promise<void>;
  setProfile: (p: ReferenceProfile | null) => void;
  /** 기준 대국 한 판이 끝났다 — 다음 판은 색을 바꾸고, 두 판마다 다음 개시. */
  nextRound: () => void;
}

interface Saved {
  profile: ReferenceProfile | null;
  round: number;
}

function loadRef(): Saved {
  try {
    const x = (readJsonPref(REF_KEY) ?? null) as Partial<Saved> | null;
    return {
      profile: validProfile(x?.profile ?? null) ? x!.profile! : null,
      round: Number.isInteger(x?.round) && x!.round! >= 0 ? x!.round! : 0,
    };
  } catch {
    return { profile: null, round: 0 };
  }
}

function saveRef(s: Saved) {
  writeJsonPref(REF_KEY, s);
}

/** 판들로 추정을 다시 계산한다. */
export function computeRating(rows: readonly BotGameRow[], now = Date.now()) {
  return {
    estimate: estimate(rows, botInfo, LEVELS_ENGINE_SHA, now),
    counted: weighGames(rows, botInfo, LEVELS_ENGINE_SHA).counted,
  };
}

export const useMyRatingStore = create<MyRatingState>((set, get) => {
  const ref = typeof localStorage === "undefined" ? { profile: null, round: 0 } : loadRef();
  return {
    rows: [],
    loaded: false,
    estimate: null,
    counted: [],
    profile: ref.profile,
    round: ref.round,
    refresh: async () => {
      const d = db();
      let rows: BotGameRow[];
      try {
        rows = d ? await d.botGames.orderBy("date").toArray() : [];
      } catch {
        rows = [];
      }
      set({ rows, loaded: true, ...computeRating(rows) });
    },
    setProfile: (profile) => {
      set({ profile });
      saveRef({ profile, round: get().round });
    },
    nextRound: () => {
      const round = get().round + 1;
      set({ round });
      saveRef({ profile: get().profile, round });
    },
  };
});

// ── 내보내기 · 가져오기 ───────────────────────────────────────────────────

export interface BotGamesExport {
  kind: "zenyth-bot-games";
  version: 1;
  exportedAt: string;
  games: Omit<BotGameRow, "id">[];
}

const rowKey = (r: Pick<BotGameRow, "date" | "botId" | "moves">) =>
  `${r.date}|${r.botId}|${r.moves.join(",")}`;

/** 내 봇 대국 기록 전부(기기 옮기기 · 백업). */
export function exportGames(rows: readonly BotGameRow[]): string {
  const out: BotGamesExport = {
    kind: "zenyth-bot-games",
    version: 1,
    exportedAt: new Date().toISOString(),
    games: rows.map((r) => {
      const { id, ...rest } = r;
      void id;
      return rest;
    }),
  };
  return JSON.stringify(out);
}

const isCount = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
const oneOf = (v: unknown, xs: readonly unknown[]) => xs.includes(v);
const isKeys = (v: unknown) =>
  Array.isArray(v) &&
  v.every((k) => Number.isInteger(k) && k >= 0 && k < 225) &&
  new Set(v).size === v.length;

/**
 * 가져올 줄 하나를 엄격하게 본다 — 추정이 읽는 칸이 모두 맞는 값이어야 한다(점수 0 · 0.5 · 1, 수순은 겹치지 않는
 * 0 ~ 224, 개시 · 끝 · 모드는 아는 값). 틀린 줄이 추정에 섞이면 숫자가 조용히 틀린다.
 */
export function isBotGameRow(x: unknown): x is Omit<BotGameRow, "id"> {
  const r = x as Partial<BotGameRow> | null;
  if (!r || typeof r !== "object") return false;
  const renju = r.rule === "renju";
  return (
    Number.isFinite(r.date) &&
    (r.date as number) > 0 &&
    typeof r.botId === "string" &&
    r.botId.length > 0 &&
    Number.isInteger(r.botVersion) &&
    typeof r.engineSha === "string" &&
    (renju || r.rule === "taraguchi10") &&
    (renju ? oneOf(r.opening, ["none", "rif", "swapFirst", "balanced"]) : r.opening === null) &&
    oneOf(r.humanColor, ["black", "white"]) &&
    oneOf(r.score, [0, 0.5, 1]) &&
    oneOf(r.end, ["five", "boardFull", "resigned", "noMove", "abandoned"]) &&
    oneOf(r.mode, ["challenge", "friendly", "custom", "reference"]) &&
    isCount(r.hints) &&
    isCount(r.undos) &&
    Array.isArray(r.swaps) &&
    r.swaps.every(isCount) &&
    isKeys(r.moves) &&
    (r.chosenBotId === undefined || typeof r.chosenBotId === "string") &&
    (r.gameId === undefined || typeof r.gameId === "string") &&
    (r.continued === undefined || typeof r.continued === "boolean") &&
    (r.blind === undefined || isCount(r.blind)) &&
    (r.mode !== "reference" ||
      (!!r.reference &&
        Number.isFinite(r.reference.rating) &&
        typeof r.reference.opening === "string")) &&
    (r.adaptiveLevels === undefined ||
      (Array.isArray(r.adaptiveLevels) && r.adaptiveLevels.every(Number.isInteger)))
  );
}

/** 파일이 봇 대국 기록이 아니다(가져오기 화면이 그대로 알린다). */
export class NotBotGamesError extends Error {
  constructor() {
    super("not a bot games file");
    this.name = "NotBotGamesError";
  }
}

/**
 * 내보낸 파일을 읽어 없는 판만 더한다. 더한 수와 건너뛴 수(이미 있거나 모양이 틀린 줄). 한 트랜잭션이라 중간에
 * 실패하면 하나도 넣지 않는다.
 */
export async function importGames(text: string): Promise<{ added: number; skipped: number }> {
  let x: Partial<BotGamesExport> | null;
  try {
    x = JSON.parse(text) as Partial<BotGamesExport> | null;
  } catch {
    throw new NotBotGamesError();
  }
  if (!x || x.kind !== "zenyth-bot-games" || !Array.isArray(x.games)) throw new NotBotGamesError();
  const d = db();
  if (!d) throw new Error("no storage");
  const games = x.games;
  const r = await d.transaction("rw", d.botGames, async () => {
    const have = new Set((await d.botGames.toArray()).map(rowKey));
    const add: Omit<BotGameRow, "id">[] = [];
    let skipped = 0;
    for (const g of games) {
      if (!isBotGameRow(g) || have.has(rowKey(g))) {
        skipped++;
        continue;
      }
      have.add(rowKey(g));
      const { id, ...row } = g as BotGameRow;
      void id;
      add.push(row);
    }
    if (add.length) await d.botGames.bulkAdd(add);
    return { added: add.length, skipped };
  });
  await useMyRatingStore.getState().refresh();
  return r;
}

/** 기준 대국 판만 모은 파일(§4.6) — 이름 없이 공개 레이팅 숫자만. */
export function exportReference(rows: readonly BotGameRow[], profile: ReferenceProfile): string {
  const out: ReferenceExport = {
    kind: "zenyth-reference",
    version: 1,
    exportedAt: new Date().toISOString(),
    participant: profile,
    games: rows
      .filter((r) => r.mode === "reference" && r.reference)
      .map((r) => ({
        date: r.date,
        botId: r.botId,
        botVersion: r.botVersion,
        arenaBot: arenaNameOf(r.botId),
        engineSha: r.engineSha,
        opening: r.reference!.opening,
        humanColor: r.humanColor,
        score: r.score,
        moves: r.moves,
      })),
  };
  return JSON.stringify(out);
}

/** 파일 내려받기(브라우저). */
export function download(name: string, body: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
