import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startAutosave, type Autosave } from "./autosave";
import { LEGACY_MODE_KEY } from "./gameStore";
import { useBoardStore } from "./boardStore";
import { useGameStore } from "./gameStore";
import { RapfiDb } from "../../data/db";
import { readAutosave, readSlot, writeAutosave, writeSlot } from "../../data/games";
import { keepBoardBefore, useLinkBackup } from "./linkBackup";
import { useEngineStore } from "../../engine/engine-state";
import { move } from "../../core/model/move";

/**
 * 판 자동 저장 — 스토어와 `fake-indexeddb` 사이. 엔진은 idle 로 두어 아무 명령도
 * 나가지 않게 한다(금수 조회가 엔진이 준비됐을 때만 나가는 것을 이용한다).
 */

let d: RapfiDb;
let a: Autosave | null = null;
const board = () => useBoardStore.getState();
const game = () => useGameStore.getState();

beforeEach(() => {
  d = new RapfiDb(`autosave-${Math.random()}`);
  useLinkBackup.setState({ backup: null, from: "link" });
  useEngineStore.setState({ status: "idle", send: () => {} });
  board().clear();
  useGameStore.setState({ result: null, prompt: null, gameName: null });
});

afterEach(async () => {
  a?.stop();
  a = null;
  await d.delete();
});

describe("되살리기", () => {
  it("저장된 판을 무른 수와 이름까지 되살린다", async () => {
    await writeAutosave(d, {
      name: "final",
      size: 15,
      moves: [move(7, 7), move(8, 6)],
      future: [move(6, 8)],
    });
    a = startAutosave(d, 0);
    await a.ready;
    expect(board().render.stones).toEqual([move(7, 7), move(8, 6)]);
    expect(board().future).toEqual([move(6, 8)]);
    expect(board().render.lastMove).toEqual(move(8, 6));
    expect(game().gameName).toBe("final");
  });

  it("끝난 판이면 결과도 판에서 다시 본다", async () => {
    // 흑 다섯(H8..L8)과 백 넷
    const moves = [7, 8, 9, 10, 11].flatMap((x, i) =>
      i < 4 ? [move(x, 7), move(x, 9)] : [move(x, 7)],
    );
    await writeAutosave(d, { name: "", size: 15, moves, future: [] });
    a = startAutosave(d, 0);
    await a.ready;
    expect(game().result?.winner).toBe("black");
  });

  it("그사이 사용자가 먼저 두었으면 되살리지 않는다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(1, 1)], future: [] });
    board().place(move(7, 7));
    a = startAutosave(d, 0);
    await a.ready;
    expect(board().render.stones).toEqual([move(7, 7)]);
  });

  it("저장된 것이 없으면 빈 판 그대로다", async () => {
    a = startAutosave(d, 0);
    await a.ready;
    expect(board().render.stones).toEqual([]);
  });
});

describe("예전 두 탭의 판 옮기기(2026-12-12)", () => {
  // 시험은 노드에서 돈다 — localStorage 를 작은 Map 으로 세운다.
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const legacy = (mode: string | null) => {
    if (mode === null) localStorage.removeItem(LEGACY_MODE_KEY);
    else localStorage.setItem(LEGACY_MODE_KEY, mode);
  };
  const writeAnalysis = (moves = [move(7, 7), move(8, 8), move(9, 9)]) =>
    writeSlot(d, "analysis", { name: "an", size: 15, moves, future: [], base: [move(7, 7)] });

  it("[분석] 탭에 있었으면 분석 판이 남고, 분석 자리와 탭 열쇠는 지워진다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(1, 1)], future: [] });
    await writeAnalysis();
    legacy("analysis");
    a = startAutosave(d, 0);
    await a.ready;
    expect(board().render.stones).toHaveLength(3);
    expect(game().gameName).toBe("an");
    expect(await readSlot(d, "analysis")).toBeNull();
    expect((await readAutosave(d))?.moves).toHaveLength(3);
    expect(localStorage.getItem(LEGACY_MODE_KEY)).toBeNull();
  });

  it("[대국] 탭에 있었으면 그 판이 남는다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(1, 1)], future: [] });
    await writeAnalysis();
    legacy("game");
    a = startAutosave(d, 0);
    await a.ready;
    expect(board().render.stones).toEqual([move(1, 1)]);
    expect(await readSlot(d, "analysis")).toBeNull();
  });

  it("분석 판이 비었으면 대국 판을 남긴다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(1, 1)], future: [] });
    await writeAnalysis([]);
    legacy(null);
    a = startAutosave(d, 0);
    await a.ready;
    expect(board().render.stones).toEqual([move(1, 1)]);
  });

  it("링크로 열어도 먼저 옮긴다 — «두던 판»은 남긴 판이다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(1, 1)], future: [] });
    await writeAnalysis();
    legacy("analysis");
    a = startAutosave(d, 0, [move(7, 7)]);
    await a.ready;
    expect(board().render.stones).toEqual([move(7, 7)]);
    expect(useLinkBackup.getState().backup?.moves).toHaveLength(3);
  });
});

describe("국면 딥링크", () => {
  it("링크의 국면이 저장된 판을 이기고 자동 저장 자리를 덮는다", async () => {
    await writeAutosave(d, { name: "old", size: 15, moves: [move(1, 1)], future: [] });
    a = startAutosave(d, 10_000, [move(7, 7), move(8, 6)]);
    await a.ready;
    expect(board().render.stones).toEqual([move(7, 7), move(8, 6)]);
    expect(game().gameName).toBeNull();
    await a.flush();
    expect(await readAutosave(d)).toEqual({
      name: "",
      size: 15,
      moves: [move(7, 7), move(8, 6)],
      future: [],
    });
  });

  it("덮이기 전에 두던 판을 보관하고, 돌아가면 그 판이 다시 올라온다", async () => {
    const old = { name: "mine", size: 15, moves: [move(1, 1), move(2, 2)], future: [move(3, 3)] };
    await writeAutosave(d, old);
    a = startAutosave(d, 10_000, [move(7, 7)]);
    await a.ready;
    expect(useLinkBackup.getState().backup).toEqual(old);
    expect(await readSlot(d, "beforeLink")).toEqual(old);
    await useLinkBackup.getState().restore();
    expect(board().render.stones).toEqual(old.moves);
    expect(board().future).toEqual(old.future);
    expect(game().gameName).toBe("mine");
    expect(useLinkBackup.getState().backup).toBeNull();
    expect(await readSlot(d, "beforeLink")).toBeNull();
  });

  it("버리면 보관판이 사라진다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(1, 1)], future: [] });
    a = startAutosave(d, 10_000, [move(7, 7)]);
    await a.ready;
    await useLinkBackup.getState().discard();
    expect(useLinkBackup.getState().backup).toBeNull();
    expect(await readSlot(d, "beforeLink")).toBeNull();
    expect(board().render.stones).toEqual([move(7, 7)]);
  });

  it("두던 판이 비었거나 링크와 같으면 보관하지 않는다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(7, 7)], future: [] });
    a = startAutosave(d, 10_000, [move(7, 7)]);
    await a.ready;
    expect(useLinkBackup.getState().backup).toBeNull();
  });

  it("고르지 않고 떠난 보관판은 다음에 다시 묻는다", async () => {
    const kept = { name: "", size: 15, moves: [move(4, 4)], future: [] };
    await writeSlot(d, "beforeLink", kept);
    a = startAutosave(d, 10_000);
    await a.ready;
    expect(useLinkBackup.getState().backup).toEqual(kept);
  });

  it("빈 링크는 빈 판이다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(1, 1)], future: [] });
    a = startAutosave(d, 0, []);
    await a.ready;
    expect(board().render.stones).toEqual([]);
  });
});

describe("라이브러리에서 DB 열기", () => {
  /** 라이브러리의 `open` 과 같은 순서 — 보관 → 판 갈아 끼우기. */
  const openDb = async (target: ReturnType<typeof move>[]) => {
    await keepBoardBefore(target);
    game().loadMoves(target, { name: "DB" });
  };

  it("두던 판을 보관하고 DB 의 시작 국면으로 간다 — 돌아가면 두던 판", async () => {
    a = startAutosave(d, 10_000);
    await a.ready;
    game().loadMoves([move(1, 1), move(2, 2)], { future: [move(3, 3)], name: "mine" });
    await openDb([move(7, 7)]);
    expect(board().render.stones).toEqual([move(7, 7)]);
    const kept = { name: "mine", size: 15, moves: [move(1, 1), move(2, 2)], future: [move(3, 3)] };
    expect(useLinkBackup.getState()).toMatchObject({ backup: kept, from: "library" });
    expect(await readSlot(d, "beforeLink")).toEqual({ ...kept, from: "library" });
    await useLinkBackup.getState().restore();
    expect(board().render.stones).toEqual(kept.moves);
    expect(board().future).toEqual(kept.future);
    expect(await readSlot(d, "beforeLink")).toBeNull();
  });

  it("올린 국면을 손대지 않고 다른 DB 를 열면 먼저 보관한 판이 남는다", async () => {
    a = startAutosave(d, 10_000);
    await a.ready;
    game().loadMoves([move(1, 1)]);
    await openDb([move(7, 7)]);
    await openDb([move(7, 7), move(8, 8)]);
    expect(useLinkBackup.getState().backup?.moves).toEqual([move(1, 1)]);
    // 손댄 뒤에 열면 그 판을 보관한다.
    game().tap(move(9, 9));
    await openDb([]);
    expect(useLinkBackup.getState().backup?.moves).toEqual([move(7, 7), move(8, 8), move(9, 9)]);
  });

  it("빈 판이거나 같은 국면이면 보관하지 않는다", async () => {
    a = startAutosave(d, 10_000);
    await a.ready;
    await openDb([move(7, 7)]);
    expect(useLinkBackup.getState().backup).toBeNull();
    useLinkBackup.setState({ backup: null });
    await keepBoardBefore([move(7, 7)]);
    expect(useLinkBackup.getState().backup).toBeNull();
  });

  it("보관판을 남긴 채 새로고침하면 «DB 를 열기 전» 으로 다시 묻는다", async () => {
    const kept = { name: "", size: 15, moves: [move(4, 4)], future: [], from: "library" as const };
    await writeSlot(d, "beforeLink", kept);
    a = startAutosave(d, 10_000);
    await a.ready;
    expect(useLinkBackup.getState()).toMatchObject({ backup: kept, from: "library" });
  });
});

describe("저장", () => {
  it("되살리기 전의 빈 판으로 저장된 판을 덮어쓰지 않는다", async () => {
    await writeAutosave(d, { name: "", size: 15, moves: [move(1, 1)], future: [] });
    a = startAutosave(d, 0);
    await a.flush(); // 되살리기 전 — 쓸 것이 없다
    await a.ready;
    expect((await readAutosave(d))?.moves).toEqual([move(1, 1)]);
  });

  it("두고 무른 판이 그대로 남는다", async () => {
    a = startAutosave(d, 10_000);
    await a.ready;
    board().place(move(7, 7));
    board().place(move(8, 8));
    board().undo();
    await a.flush();
    expect(await readAutosave(d)).toEqual({
      name: "",
      size: 15,
      moves: [move(7, 7)],
      future: [move(8, 8)],
    });
  });

  it("새 판은 빈 판과 빈 이름으로 저장된다", async () => {
    a = startAutosave(d, 10_000);
    await a.ready;
    game().loadMoves([move(7, 7)], { name: "opened" });
    await a.flush();
    expect((await readAutosave(d))?.name).toBe("opened");
    game().newGame();
    await a.flush();
    expect(await readAutosave(d)).toEqual({ name: "", size: 15, moves: [], future: [] });
  });

  it("멈춘 뒤에는 쓰지 않는다", async () => {
    a = startAutosave(d, 10_000);
    await a.ready;
    a.stop();
    board().place(move(7, 7));
    await a.flush();
    expect(await readAutosave(d)).toBeNull();
  });
});
