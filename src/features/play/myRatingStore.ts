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
    const x = JSON.parse(localStorage.getItem(REF_KEY) ?? "null") as Partial<Saved> | null;
    return {
      profile: validProfile(x?.profile ?? null) ? x!.profile! : null,
      round: Number.isInteger(x?.round) && x!.round! >= 0 ? x!.round! : 0,
    };
  } catch {
    return { profile: null, round: 0 };
  }
}

function saveRef(s: Saved) {
  try {
    localStorage.setItem(REF_KEY, JSON.stringify(s));
  } catch {
    /* 저장이 안 돼도 이번 세션은 돈다 */
  }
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

const isRow = (x: unknown): x is Omit<BotGameRow, "id"> => {
  const r = x as Partial<BotGameRow> | null;
  return (
    !!r &&
    Number.isFinite(r.date) &&
    typeof r.botId === "string" &&
    Number.isFinite(r.botVersion) &&
    typeof r.engineSha === "string" &&
    (r.rule === "renju" || r.rule === "taraguchi10") &&
    (r.humanColor === "black" || r.humanColor === "white") &&
    Number.isFinite(r.score) &&
    typeof r.mode === "string" &&
    Number.isFinite(r.hints) &&
    Number.isFinite(r.undos) &&
    Array.isArray(r.moves)
  );
};

/** 내보낸 파일을 읽어 없는 판만 더한다. 더한 수와 건너뛴 수. */
export async function importGames(text: string): Promise<{ added: number; skipped: number }> {
  const x = JSON.parse(text) as Partial<BotGamesExport> | null;
  if (!x || x.kind !== "zenyth-bot-games" || !Array.isArray(x.games))
    throw new Error("not a bot games file");
  const d = db();
  if (!d) throw new Error("no storage");
  const have = new Set((await d.botGames.toArray()).map(rowKey));
  let added = 0;
  let skipped = 0;
  for (const g of x.games) {
    if (!isRow(g) || have.has(rowKey(g))) {
      skipped++;
      continue;
    }
    have.add(rowKey(g));
    await d.botGames.add({ ...g });
    added++;
  }
  await useMyRatingStore.getState().refresh();
  return { added, skipped };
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
