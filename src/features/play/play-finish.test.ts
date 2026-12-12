import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotPlacement, EnginePort } from "../../core/bots/engine-port";
import type { Move } from "../../core/model/move";
import { db } from "../../data/db";
import { EngineUnavailableError } from "../../engine/bot-port";
import {
  DEFAULT_SETUP,
  canUndo,
  forfeitOnQuit,
  restoreGame,
  setAskTimeoutForTest,
  setPlayEnginePortForTest,
  setThinkScaleForTest,
  usePlayStore,
  type PlaySetup,
} from "./playStore";

/**
 * 봇 대국 마무리 2단계(docs/봇-대국-설계.md «마무리 2단계») — 무르기 되돌림 · 끝난 판 무르기 · 걷은 판 기권 · 엔진 멈춤 ·
 * 저장된 판 복원 · 다른 탭. 가짜 엔진은 play.test.ts 와 같다(천원에서 가까운 빈칸, 첫 후보가 크게 좋다).
 */
interface Fake extends EnginePort {
  searches: number;
  /** 다음 탐색을 이렇게 한다(없으면 정상). */
  mode: "ok" | "gone" | "hang";
  forbidGone: boolean;
}
function fakePort(): Fake {
  const port: Fake = {
    searches: 0,
    mode: "ok",
    forbidGone: false,
    async search(stones: readonly BotPlacement[], opts: { nodes: number; nbest: number }) {
      port.searches++;
      if (port.mode === "gone") throw new EngineUnavailableError();
      if (port.mode === "hang") return new Promise(() => {});
      const taken = new Set(stones.map((s) => s.move.y * 15 + s.move.x));
      const out: { move: Move; ev: number; mate: null }[] = [];
      for (let r = 0; r < 8 && out.length < opts.nbest; r++)
        for (let y = 7 - r; y <= 7 + r && out.length < opts.nbest; y++)
          for (let x = 7 - r; x <= 7 + r && out.length < opts.nbest; x++) {
            if (Math.max(Math.abs(x - 7), Math.abs(y - 7)) !== r || taken.has(y * 15 + x)) continue;
            out.push({ move: { x, y }, ev: 900 - out.length * 40 - stones.length * 7, mate: null });
          }
      return { candidates: out, best: out[0]?.move ?? null };
    },
    async forbidden() {
      if (port.forbidGone) throw new EngineUnavailableError();
      return [];
    },
  };
  return port;
}

const s = () => usePlayStore.getState();
async function settle() {
  for (let i = 0; i < 400; i++) {
    await new Promise((r) => setTimeout(r, 0));
    if (!s().thinking && !s().reading) {
      await new Promise((r) => setTimeout(r, 0));
      if (!s().thinking && !s().reading) return;
    }
  }
  throw new Error("settle timeout");
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function startWith(patch: Partial<PlaySetup>) {
  s().setSetup({ ...DEFAULT_SETUP, ...patch });
  s().start();
}
/** 내 차례에 아직 빈 칸 중 판 가장자리 쪽 첫 칸에 둔다(봇의 천원 근처 수와 겹치지 않게). */
function playAny() {
  const g = s().game!;
  for (let y = 0; y < 15; y++)
    for (let x = 0; x < 15; x++)
      if (!g.moves.some((m) => m.x === x && m.y === y)) {
        expect(s().tap({ x, y })).toBeNull();
        return;
      }
}
const rows = async () => (await db()!.botGames.toArray()).sort((a, b) => a.id! - b.id!);

let port: Fake;
beforeEach(async () => {
  await db()!.botGames.clear();
  port = fakePort();
  setPlayEnginePortForTest(() => port);
  setThinkScaleForTest(0);
  setAskTimeoutForTest(90_000);
  vi.spyOn(Math, "random").mockReturnValue(0.25);
  s().attach();
});
afterEach(async () => {
  s().leave();
  s().detach();
  await wait(5);
  vi.restoreAllMocks();
});

describe("무르기", () => {
  it("걷은 봇 수만큼 봇 상태(급변 기준값 · 말풍선 값)를 되돌린다", async () => {
    startWith({ color: "black", mode: "custom" });
    s().tap({ x: 7, y: 7 });
    await settle();
    const after1 = s().game!;
    expect(after1.undoStack).toHaveLength(1);
    playAny();
    await settle();
    const after2 = s().game!;
    expect(after2.moves).toHaveLength(4);
    expect(after2.undoStack).toHaveLength(2);
    expect(after2.botState.lastValue).not.toBe(after1.botState.lastValue);
    s().undo();
    await settle();
    const back = s().game!;
    expect(back.moves).toHaveLength(2);
    expect(back.botState).toEqual(after1.botState);
    expect(back.talk).toEqual(after1.talk);
    expect(back.undoStack).toHaveLength(1);
    // 한 번 더 무르면 첫 봇 수 앞(빈 상태)으로.
    s().undo();
    await settle();
    expect(s().game!.moves).toHaveLength(0);
    expect(s().game!.botState.lastValue).toBeNull();
    expect(s().game!.undoStack).toHaveLength(0);
  });

  it("걷을 내 수가 없으면 무를 수 없다(내가 백이고 봇의 천원뿐)", async () => {
    startWith({ color: "white", mode: "friendly" });
    await settle();
    const g = s().game!;
    expect(g.moves).toHaveLength(1);
    expect(canUndo(g)).toBe(false);
    s().undo();
    expect(s().game!.undos).toBe(0);
    expect(s().game!.moves).toHaveLength(1);
  });

  it("끝난 판을 무르고 다시 끝내면 첫 기록은 그대로, 이어진 끝을 한 줄 더한다", async () => {
    startWith({ color: "black", mode: "friendly" });
    s().tap({ x: 7, y: 7 });
    await settle();
    s().resign();
    await wait(30);
    expect(await rows()).toHaveLength(1);
    s().undo();
    await settle();
    expect(s().game!.result).toBeNull();
    s().tap({ x: 7, y: 7 });
    await settle();
    s().resign();
    await wait(30);
    const r = await rows();
    expect(r).toHaveLength(2);
    expect(r[0]!.gameId).toBe(r[1]!.gameId);
    expect(r[0]!.continued).toBeUndefined();
    expect(r[0]!.undos).toBe(0);
    expect(r[1]!.continued).toBe(true);
  });
});

describe("걷은 판(§7.2)", () => {
  it("도전 모드에서 협상 뒤 내 수가 둘 이상이면 그만두기가 기권으로 남는다", async () => {
    startWith({ color: "black", mode: "challenge" });
    s().tap({ x: 7, y: 7 });
    await settle();
    expect(forfeitOnQuit(s().game!)).toBe(false);
    playAny();
    await settle();
    expect(forfeitOnQuit(s().game!)).toBe(true);
    const id = s().game!.gameId;
    s().leave();
    await wait(30);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ gameId: id, end: "abandoned", score: 0, humanColor: "black" });
  });

  it("내 수가 하나뿐 · 친선 · 화면만 떠나면 기록하지 않는다", async () => {
    startWith({ color: "black", mode: "challenge" });
    s().tap({ x: 7, y: 7 });
    await settle();
    s().leave();
    startWith({ color: "black", mode: "friendly" });
    s().tap({ x: 7, y: 7 });
    await settle();
    playAny();
    await settle();
    expect(forfeitOnQuit(s().game!)).toBe(false);
    s().leave();
    // 화면을 떠났다 돌아오면(새로고침 · 다른 메뉴) 판은 그대로 남는다.
    startWith({ color: "black", mode: "challenge" });
    s().tap({ x: 7, y: 7 });
    await settle();
    playAny();
    await settle();
    const before = s().game!;
    s().detach();
    s().attach();
    await settle();
    expect(s().game!.gameId).toBe(before.gameId);
    expect(s().game!.moves).toEqual(before.moves);
    await wait(30);
    expect(await rows()).toHaveLength(0);
  });

  it("끝나지 않은 판을 새 판이 덮어도 기권으로 남는다", async () => {
    startWith({ color: "black", mode: "challenge" });
    s().tap({ x: 7, y: 7 });
    await settle();
    playAny();
    await settle();
    s().rematch();
    await wait(30);
    expect((await rows()).map((r) => r.end)).toEqual(["abandoned"]);
  });
});

describe("엔진 멈춤", () => {
  it("엔진이 없으면 멈춤을 보이고, 다시 시도로 잇는다", async () => {
    startWith({ color: "black" });
    port.mode = "gone";
    s().tap({ x: 7, y: 7 });
    await settle();
    expect(s().stalled).toBe(true);
    expect(s().thinking).toBe(false);
    port.mode = "ok";
    s().retry();
    await settle();
    expect(s().stalled).toBe(false);
    expect(s().game!.moves).toHaveLength(2);
  });

  it("답이 오지 않으면 시간 한도 뒤 멈춤 — 막힌 질의 뒤에 줄 서지 않는다", async () => {
    setAskTimeoutForTest(40);
    startWith({ color: "black" });
    port.mode = "hang";
    s().tap({ x: 7, y: 7 });
    await wait(80);
    expect(s().stalled).toBe(true);
    expect(s().thinking).toBe(false);
    port.mode = "ok";
    s().retry();
    await settle();
    expect(s().game!.moves).toHaveLength(2);
  });

  it("금수를 못 받으면 두지 못하게 막고 멈춤을 보인다(빈 목록을 «금수 없음»으로 읽지 않는다)", async () => {
    startWith({ color: "black" });
    s().tap({ x: 7, y: 7 });
    await settle();
    playAny();
    await settle();
    playAny();
    await settle();
    expect(s().game!.moves).toHaveLength(6);
    expect(s().forbiddenPly).toBe(6);
    // 새로고침처럼: 화면을 떠났다 오는 사이 받아 둔 금수를 잃고, 엔진이 아직 없다.
    s().detach();
    usePlayStore.setState({ forbidden: [], forbiddenPly: null });
    port.forbidGone = true;
    s().attach();
    await settle();
    expect(s().stalled).toBe(true);
    expect(s().tap({ x: 14, y: 14 })).toMatch(/금수/);
    port.forbidGone = false;
    s().retry();
    await settle();
    expect(s().forbiddenPly).toBe(6);
    expect(s().tap({ x: 14, y: 14 })).toBeNull();
  });
});

describe("저장된 판 · 다른 탭", () => {
  const base = () => {
    startWith({ color: "black", mode: "challenge" });
    return JSON.parse(JSON.stringify(s().game)) as Record<string, unknown>;
  };

  it("옛 판에 없던 칸을 채우고, 틀린 판 · RIF · 사라진 봇은 까닭과 함께 걷는다", () => {
    const g = base();
    s().leave();
    expect(restoreGame(null)).toEqual({ game: null, note: null });
    const old = { ...g };
    delete old.gameId;
    delete old.botVersion;
    delete old.undoStack;
    const r = restoreGame(old);
    expect(r.note).toBeNull();
    expect(r.game!.gameId).toBe(`${g.startedAt as number}-${g.seed as number}`);
    expect(r.game!.botVersion).toBe(g.botVersion);
    expect(r.game!.undoStack).toEqual([]);
    const setup = g.setup as Record<string, unknown>;
    expect(restoreGame({ ...g, setup: { ...setup, opening: "rif" } }).note).toMatch(/RIF/);
    expect(restoreGame({ ...g, botId: "nobody" }).note).toMatch(/봇/);
    expect(restoreGame({ ...g, setup: { ...setup, mode: "blitz" } }).game).toBeNull();
    expect(
      restoreGame({
        ...g,
        moves: [
          { x: 7, y: 7 },
          { x: 7, y: 7 },
        ],
      }).game,
    ).toBeNull();
    expect(restoreGame({ ...g, moves: [{ x: 15, y: 0 }] }).game).toBeNull();
  });

  it("다른 탭이 바꾼 판으로 바꾸고 이어 둔다", async () => {
    startWith({ color: "black", mode: "challenge" });
    s().tap({ x: 7, y: 7 });
    await settle();
    const other = JSON.stringify({ setup: s().setup, game: s().game });
    s().leave();
    expect(s().game).toBeNull();
    s().adoptSaved(other);
    await settle();
    expect(s().game!.moves).toHaveLength(2);
    s().tap({ x: 0, y: 0 });
    await settle();
    expect(s().game!.moves).toHaveLength(4);
    // 다른 탭이 같은 판을 같은 끝으로 마쳤으면 두 번 넣지 않는다.
    const before = JSON.stringify({ setup: s().setup, game: s().game });
    s().resign();
    await wait(30);
    s().adoptSaved(before);
    await settle();
    s().resign();
    await wait(30);
    expect(await rows()).toHaveLength(1);
    // 깨진 글은 무시한다.
    s().adoptSaved("{");
    expect(s().game!.result?.end).toBe("resigned");
  });
});
