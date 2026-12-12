import { useBoardStore } from "./boardStore";
import { LEGACY_MODE_KEY, useGameStore } from "./gameStore";
import { db as defaultDb, type RapfiDb } from "../../data/db";
import { clearSlot, readAutosave, readSlot, writeAutosave } from "../../data/games";
import type { Move } from "../../core/model/move";
import { prepareLinkBackup } from "./linkBackup";

/**
 * 판 자동 저장 — 새로고침해도, 탭을 닫았다 열어도 보던 판이 그대로다.
 *
 * 판은 하나다 — `"autosave"` 자리. 예전에는 보드에 [대국] | [분석] 두 탭이 있어 분석 판을 `"analysis"`
 * 자리에 따로 남겼다. [대국] 탭을 봇 대국으로 옮긴 뒤(2026-12-12) 처음 열 때 한 번, 마지막으로 보던 탭의 판을
 * `"autosave"` 자리로 옮기고 `"analysis"` 자리와 탭 열쇠를 지운다(`migrateTabs`). 다른 탭의 판은 버린다 —
 * 대개 엔진과 두던 대국이고, 그 자리는 이제 봇 대국의 기록이 맡는다.
 *
 * 기보(수순 + 무른 수 + 이름)만 남긴다. 결과는 남기지 않는다 — 판에서 다시 보인다(`loadMoves` 의 승패 검사).
 *
 * **되살리기가 끝나기 전에는 쓰지 않는다.** 그러지 않으면 막 뜬 빈 판이 저장된 판을
 * 덮어쓴다. 되살리는 사이 사용자가 먼저 돌을 놓았으면 그 판이 이긴다 — 되살리지 않는다.
 *
 * **국면 딥링크(`?p=`)로 열었으면 되살리지 않는다** — `initial` 이 그 수순이고, 링크의
 * 국면이 곧 지금 판이 되어 자동 저장 자리를 덮는다. 링크를 연다는 것은 그 판을 보겠다는
 * 뜻이기 때문이다. 덮이기 전에 두던 판은 `linkBackup.ts` 가 따로 보관하고 되돌릴 길을 준다.
 *
 * 쓰기는 마지막 변화 뒤 `delayMs` 만큼 기다려 한 번(「끝으로」처럼 여러 수가 한꺼번에
 * 바뀌어도 한 번). 페이지가 숨겨질 때는 기다리지 않고 바로 쓴다 — 언로드 중에는 비동기
 * 완료가 보장되지 않으므로 숨겨지는 순간(`visibilitychange`)이 마지막 기회다.
 */
export interface Autosave {
  /** 되살리기를 마쳤다(되살릴 것이 없었어도). 이 뒤로 변화가 저장된다. */
  ready: Promise<void>;
  /** 기다리던 쓰기를 지금 한다. */
  flush: () => Promise<void>;
  stop: () => void;
}

export function startAutosave(
  d: RapfiDb | null = defaultDb(),
  delayMs = 400,
  initial: readonly Move[] | null = null,
): Autosave {
  if (!d) {
    if (initial) loadLink(initial);
    return { ready: Promise.resolve(), flush: async () => {}, stop: () => {} };
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let stopped = false;
  let unsubs: (() => void)[] = [];

  const write = async () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!dirty || stopped) return;
    dirty = false;
    const size = useBoardStore.getState().render.size;
    const { render, future } = useBoardStore.getState();
    try {
      await writeAutosave(d, {
        name: useGameStore.getState().gameName ?? "",
        size,
        moves: render.stones,
        future,
      });
    } catch {
      /* 저장소가 막혀도(용량 · 사생활 보호) 판은 그대로 돈다 */
    }
  };

  const schedule = () => {
    dirty = true;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void write(), delayMs);
  };

  const onHide = () => {
    if (document.visibilityState === "hidden") void write();
  };

  const ready = (async () => {
    // 예전 두 탭의 판을 하나로 — 링크의 보관(아래)이 옛 [대국] 판을 «두던 판»으로 잡지 않게 먼저.
    await migrateTabs(d);
    // 덮기 **전에** 두던 판을 보관해 둔다(링크가 없으면 지난번 보관판을 다시 띄운다).
    await prepareLinkBackup(d, initial);
    if (initial) {
      loadLink(initial);
      dirty = true; // 링크의 국면을 자동 저장 자리에 — 구독을 건 뒤 곧바로 쓴다
    } else {
      await restore();
    }
    if (stopped) return;
    unsubs = [
      useBoardStore.subscribe((s, prev) => {
        if (s.render.stones !== prev.render.stones || s.future !== prev.future) schedule();
      }),
      useGameStore.subscribe((s, prev) => {
        if (s.gameName !== prev.gameName) schedule();
      }),
    ];
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onHide);
      unsubs.push(() => document.removeEventListener("visibilitychange", onHide));
    }
    if (typeof window !== "undefined") {
      // 주소를 옮기거나 닫을 때 — visibilitychange 가 먼저 오지 않는 브라우저 · 경로를 위해 한 번 더.
      const onPageHide = () => void write();
      window.addEventListener("pagehide", onPageHide);
      unsubs.push(() => window.removeEventListener("pagehide", onPageHide));
    }
    if (dirty) schedule();
  })();

  async function restore() {
    try {
      const saved = await readAutosave(d!);
      const { render, future } = useBoardStore.getState();
      const untouched = render.stones.length === 0 && future.length === 0;
      if (stopped || !untouched || !saved || saved.size !== render.size) return;
      if (saved.moves.length + saved.future.length === 0) return;
      useGameStore.getState().loadMoves(saved.moves, {
        future: saved.future,
        name: saved.name || null,
        what: `지난 판을 이어서: ${saved.moves.length}수`,
      });
    } catch {
      /* 읽지 못하면 새 판으로 시작한다 */
    }
  }

  return {
    ready,
    flush: write,
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      unsubs.forEach((u) => u());
      unsubs = [];
    },
  };
}

/** 링크의 국면을 판에 올린다. */
function loadLink(moves: readonly Move[]) {
  useGameStore.getState().loadMoves(moves, { what: `링크로 연 국면: ${moves.length}수` });
}

/**
 * 예전 [대국] | [분석] 두 탭의 판 → 판 하나(2026-12-12). `"analysis"` 자리가 남아 있을 때만 한 번 — 마지막으로
 * 보던 탭(`LEGACY_MODE_KEY`, 없으면 [분석])의 판을 `"autosave"` 자리로 옮기고 `"analysis"` 자리와 탭 열쇠를 지운다.
 * [분석] 판이 비었으면 [대국] 판을 남긴다.
 */
export async function migrateTabs(d: RapfiDb): Promise<void> {
  let legacy: string | null = null;
  try {
    legacy = localStorage.getItem(LEGACY_MODE_KEY);
    localStorage.removeItem(LEGACY_MODE_KEY);
  } catch {
    /* 저장소가 막혔으면 [분석]으로 본다 */
  }
  try {
    const analysis = await readSlot(d, "analysis");
    if (!analysis) return;
    const game = await readAutosave(d);
    const filled = (x: typeof analysis | null) =>
      x !== null && x.moves.length + x.future.length > 0;
    const keep = legacy === "game" && filled(game) ? game : filled(analysis) ? analysis : game;
    if (keep && keep !== game)
      await writeAutosave(d, {
        name: keep.name,
        size: keep.size,
        moves: keep.moves,
        future: keep.future,
      });
    await clearSlot(d, "analysis");
  } catch {
    /* 옮기지 못하면 다음에 다시 */
  }
}
