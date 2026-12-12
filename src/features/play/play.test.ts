import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotPlacement, EnginePort } from "../../core/bots/engine-port";
import { inZone } from "../../core/bots/taraguchi";
import type { Move } from "../../core/model/move";
import { useEngineStore } from "../../engine/engine-state";
import { anyBot, botsIn } from "../../core/bots/roster";
import {
  DEFAULT_SETUP,
  chosenBot,
  nextSetup,
  remaining,
  setPlayEnginePortForTest,
  setThinkScaleForTest,
  undoFloor,
  usePlayStore,
  type PlaySetup,
} from "./playStore";
import { useMyRatingStore } from "./myRatingStore";

/**
 * 가짜 엔진 — 천원에서 가까운 빈칸을 후보로, 첫 후보의 값을 크게 준다(봇이 교환을 거의 안 한다: 바꾸면 얻는 색이
 * 불리하다고 읽는다). 정책 · 협상 코드는 진짜다.
 */
function fakePort(): EnginePort & { searches: number } {
  const port = {
    searches: 0,
    async search(stones: readonly BotPlacement[], opts: { nodes: number; nbest: number }) {
      port.searches++;
      const taken = new Set(stones.map((s) => s.move.y * 15 + s.move.x));
      const out: { move: Move; ev: number; mate: null }[] = [];
      for (let r = 0; r < 8 && out.length < opts.nbest; r++)
        for (let y = 7 - r; y <= 7 + r && out.length < opts.nbest; y++)
          for (let x = 7 - r; x <= 7 + r && out.length < opts.nbest; x++) {
            if (Math.max(Math.abs(x - 7), Math.abs(y - 7)) !== r || taken.has(y * 15 + x)) continue;
            out.push({ move: { x, y }, ev: 900 - out.length * 40, mate: null });
          }
      return { candidates: out, best: out[0]?.move ?? null };
    },
    async forbidden() {
      return [];
    },
  };
  return port;
}

const s = () => usePlayStore.getState();
/** 봇의 결정이 다 끝날 때까지(사람에게 차례 · 물음이 올 때까지). */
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

function startWith(patch: Partial<PlaySetup>) {
  s().setSetup({ ...DEFAULT_SETUP, ...patch });
  s().start();
}

let port: ReturnType<typeof fakePort>;
beforeEach(() => {
  port = fakePort();
  setPlayEnginePortForTest(() => port);
  setThinkScaleForTest(0);
  vi.spyOn(Math, "random").mockReturnValue(0.25);
  s().attach();
});
afterEach(() => {
  s().leave();
  s().detach();
  vi.restoreAllMocks();
});

describe("봇과 대국 — 렌주", () => {
  it("내가 흑: 천원에 두면 봇이 답한다. 자물쇠는 대국 동안만", async () => {
    startWith({ color: "black", level: 12 });
    expect(useEngineStore.getState().owner).toBe("bot");
    expect(s().tap({ x: 0, y: 0 })).toBeNull(); // 자유 렌주 — 영역 없음
    await settle();
    expect(s().game!.moves).toHaveLength(2);
    s().tap({ x: 0, y: 0 }); // 이미 돌이 있는 칸 — 아무 일도 없다
    expect(s().game!.moves).toHaveLength(2);
  });

  it("봇이 흑이면 빈 판에 천원부터 둔다", async () => {
    startWith({ color: "white", level: 5 });
    await settle();
    expect(s().game!.moves[0]).toEqual({ x: 7, y: 7 });
    expect(s().game!.humanBlack).toBe(false);
  });

  it("자유 렌주에서도 고른 단계 그대로 둔다(색 보정 없음, §4.5)", () => {
    for (const color of ["black", "white"] as const) {
      startWith({ color, level: 16, opening: "none" });
      expect(s().game!.botId).toBe("engine-16");
      s().leave();
    }
  });

  it("도전 모드는 힌트 · 무르기가 없고, 친선은 세 번씩", async () => {
    startWith({ color: "black", mode: "challenge" });
    s().tap({ x: 7, y: 7 });
    await settle();
    s().undo();
    expect(s().game!.moves).toHaveLength(2);
    s().leave();
    startWith({ color: "black", mode: "friendly" });
    s().tap({ x: 7, y: 7 });
    await settle();
    s().undo();
    await settle();
    expect(s().game!.moves).toHaveLength(0);
    expect(s().game!.undos).toBe(1);
    s().tap({ x: 7, y: 7 });
    await settle();
    s().askHint();
    await settle();
    expect(s().hint?.ply).toBe(2);
    expect(s().game!.hints).toBe(1);
  });

  it("첫 수 이후 교환: 내가 흑이면 첫 수를 두고 봇이 바꿀지 정한다, 봇이 흑이면 가장자리 첫 수 뒤 내가 정한다", async () => {
    startWith({ color: "black", opening: "swapFirst" });
    expect(s().tap({ x: 7, y: 7 })).toBeNull();
    await settle();
    const g = s().game!;
    expect(g.swapFirstDone).toBe(true);
    // 천원 첫 수는 바꿀 만하다(데스크톱의 정해진 판단) — 봇이 흑을 가져가고 2수는 내(백) 차례다.
    expect(g.humanBlack).toBe(false);
    expect(g.swaps).toEqual([1]);
    expect(undoFloor(g)).toBe(1);
    s().leave();

    startWith({ color: "white", opening: "swapFirst" });
    await settle();
    expect(s().game!.moves).toEqual([{ x: 7, y: 1 }]);
    expect(s().ask).toEqual({ kind: "swap", after: 1 });
    s().answerSwap(false);
    expect(s().game!.swapFirstDone).toBe(true);
    expect(s().tap({ x: 7, y: 2 })).toBeNull();
    await settle();
    expect(s().game!.moves).toHaveLength(3);
  });

  it("기권하면 끝나고 자물쇠를 놓는다", async () => {
    startWith({ color: "black" });
    s().tap({ x: 7, y: 7 });
    await settle();
    s().resign();
    expect(s().game!.result).toEqual({ winner: "white", end: "resigned" });
    expect(useEngineStore.getState().owner).toBeNull();
  });
});

describe("봇과 대국 — 타라구치-10", () => {
  it("영역과 교환을 지나 6수부터 보통 대국이 된다", async () => {
    startWith({ rule: "taraguchi10", first: "me", level: 18 });
    let guard = 0;
    while (s().game!.moves.length < 7 && !s().game!.result && guard++ < 40) {
      await settle();
      const a = s().ask;
      const g = s().game!;
      if (a?.kind === "swap") s().answerSwap(false);
      else if (a?.kind === "t10choice") s().chooseT10(1);
      else if (a?.kind === "t10pick") s().tap(g.t10!.offers[0]!);
      else if (a?.kind === "t10offer") throw new Error("선택 1 인데 후보를 묻는다");
      else {
        // 내 차례: 영역 안 첫 빈칸에.
        const n = g.moves.length + 1;
        let done = false;
        for (let y = 0; y < 15 && !done; y++)
          for (let x = 0; x < 15 && !done; x++) {
            if (g.moves.some((p) => p.x === x && p.y === y) || !inZone({ x, y }, n)) continue;
            expect(s().tap({ x, y })).toBeNull();
            done = true;
          }
      }
    }
    const g = s().game!;
    expect(g.moves.length).toBeGreaterThanOrEqual(6);
    for (let i = 0; i < 5; i++) expect(inZone(g.moves[i]!, i + 1)).toBe(true);
    expect(g.t10!.option).toBe(1);
  });

  it("선택 2: 내가 후보 열 개를 내면 봇이 하나를 고르고 6수를 둔다", async () => {
    startWith({ rule: "taraguchi10", first: "me", level: 18 });
    // 흑을 쥔 내가 4수 뒤에 고르게 될 때까지 두되, 교환은 모두 거절.
    let guard = 0;
    while (s().ask?.kind !== "t10choice" && guard++ < 40) {
      await settle();
      const a = s().ask;
      const g = s().game!;
      if (a?.kind === "swap") s().answerSwap(false);
      else if (a?.kind === "t10choice") break;
      else {
        const n = g.moves.length + 1;
        outer: for (let y = 0; y < 15; y++)
          for (let x = 0; x < 15; x++) {
            if (g.moves.some((p) => p.x === x && p.y === y) || !inZone({ x, y }, n)) continue;
            s().tap({ x, y });
            break outer;
          }
      }
    }
    // 씨앗이 고정이고 가짜 엔진은 «바꾸면 불리»로 읽혀 봇이 1 · 3수 뒤에 바꾸지 않는다 — 4수 뒤 고르기는 내 몫이다.
    expect(s().ask?.kind).toBe("t10choice");
    s().chooseT10(2);
    expect(s().ask?.kind).toBe("t10offer");
    const four = s().game!.moves;
    // 대칭 후보는 거절, 열 개 채우기.
    let placed = 0;
    for (let y = 0; y < 15 && placed < 10; y++)
      for (let x = 0; x < 15 && placed < 10; x++) {
        if (four.some((p) => p.x === x && p.y === y)) continue;
        const before = s().draftOffers.length;
        s().tap({ x, y });
        if (s().draftOffers.length > before) placed++;
      }
    expect(s().draftOffers).toHaveLength(10);
    s().confirmOffers();
    await settle();
    const g = s().game!;
    expect(g.moves.length).toBe(6);
    expect(g.t10!.offers.some((o) => o.x === g.moves[4]!.x && o.y === g.moves[4]!.y)).toBe(true);
  });
});

describe("봇과 대국 — 입문 · 스타일 (B4)", () => {
  it("목록에서 고른 봇이 두고, 인사 · 끝 말이 그 봇의 말이며, 기록에 고른 봇이 남는다", async () => {
    startWith({ category: "style", botId: "seongbyeok", color: "black", rule: "renju" });
    const g = s().game!;
    expect(g.botId).toBe("seongbyeok"); // 목록 봇은 자유 렌주에서도 단계를 옮기지 않는다
    const greet = anyBot("seongbyeok")!.lines.greet!.map((l) => l.ko);
    expect(greet).toContain(s().bubble);
    s().tap({ x: 7, y: 7 });
    await settle();
    expect(s().game!.moves).toHaveLength(2);
    s().resign();
    const lose = anyBot("seongbyeok")!.lines.win!.map((l) => l.ko);
    expect(lose).toContain(s().bubble); // 내가 기권하면 봇이 이긴 말
  });

  it("다음 봇은 같은 분류에서 레이팅이 바로 위인 봇이고, 끝이면 없다", () => {
    const intro = botsIn("intro");
    const first: PlaySetup = { ...DEFAULT_SETUP, category: "intro", botId: intro[0]!.id };
    expect(nextSetup(first)!.botId).toBe(intro[1]!.id);
    expect(nextSetup({ ...first, botId: intro.at(-1)!.id })).toBeNull();
    expect(nextSetup({ ...DEFAULT_SETUP, level: 25 })).toBeNull();
    expect(nextSetup({ ...DEFAULT_SETUP, level: 3 })!.level).toBe(4);
    // 없는 봇을 고르면 그 분류의 첫 봇.
    expect(chosenBot({ ...first, botId: "nobody" }).id).toBe(intro[0]!.id);
  });
});

describe("봇과 대국 — 적응형 · 기준 대국 (B5)", () => {
  it("적응형 봇: 엔진 단계를 빌려 두고, 봇 수마다 단계를 적는다", async () => {
    startWith({ category: "adaptive", botId: "meari", color: "black", rule: "renju" });
    const g = s().game!;
    expect(g.botId).toBe("meari");
    expect(g.adaptive).toBeDefined();
    const lv = g.adaptive!.level;
    expect(lv).toBeGreaterThanOrEqual(11);
    expect(lv).toBeLessThanOrEqual(17);
    s().tap({ x: 7, y: 7 });
    await settle();
    expect(s().game!.moves).toHaveLength(2);
    expect(s().game!.adaptive!.path).toEqual([lv]);
    expect(nextSetup({ ...DEFAULT_SETUP, category: "adaptive", botId: "meari" })!.botId).toBe(
      "geurimja",
    );
  });

  it("기준 대국: 공개 레이팅이 없으면 엔진 대국, 있으면 균형 개시 · 도움 없음 · 흑백 번갈아", async () => {
    useMyRatingStore.getState().setProfile(null);
    startWith({ category: "reference", level: 14 });
    expect(s().game!.setup.category).toBe("engine");
    expect(s().game!.moves).toHaveLength(0);
    s().leave();

    useMyRatingStore.getState().setProfile({ rating: 1850, uncertainty: 40, lastOfficial: null });
    const round = useMyRatingStore.getState().round;
    startWith({ category: "reference", level: 14, mode: "friendly", opening: "swapFirst" });
    const g = s().game!;
    expect(g.setup.mode).toBe("reference");
    expect(g.setup.opening).toBe("balanced");
    expect(g.reference!.profile.rating).toBe(1850);
    expect(g.moves.length).toBeGreaterThanOrEqual(4);
    expect(g.humanBlack).toBe(round % 2 === 0);
    expect(undoFloor(g)).toBe(5);
    expect(remaining(g)).toEqual({ hints: 0, undos: 0 });
    await settle();
    s().resign();
    await new Promise((r) => setTimeout(r, 20));
    expect(useMyRatingStore.getState().round).toBe(round + 1);
    useMyRatingStore.getState().setProfile(null);
  });
});
