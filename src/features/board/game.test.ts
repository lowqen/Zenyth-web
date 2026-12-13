import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGameStore } from "./gameStore";
import { useBoardStore } from "./boardStore";
import { useEngineStore } from "../../engine/engine-state";
import { move } from "../../core/model/move";
import type { EngineCommand, EngineStatus } from "../../engine/engine-types";

/**
 * 보드(분석) 판의 상태 — 엔진 없이 돌린다. 엔진 스토어의 `send` 를 기록기로 갈아 끼우고, 어떤 명령이 나갔는가와
 * 판 · 상태가 어떻게 되었는가만 본다. 예전 [대국] 탭의 협상 · 엔진 차례 시험은 그 탭과 함께 걷었다(2026-12-12) —
 * 봇 대국의 시험은 `features/play/play.test.ts`.
 */

const sent: EngineCommand[] = [];

const g = () => useGameStore.getState();
const stones = () => useBoardStore.getState().render.stones;
const kinds = () => sent.map((c) => c.kind);

function fresh(opts: { status?: EngineStatus; showForbidden?: boolean } = {}) {
  useEngineStore.setState({
    // 기본은 idle 이다 — 그래야 금수 조회가 나가지 않는다.
    status: opts.status ?? "idle",
    owner: null,
    send: (...cmds: EngineCommand[]) => {
      sent.push(...cmds);
    },
  });
  useGameStore.setState({ showForbidden: opts.showForbidden ?? false });
  g().newGame();
  sent.length = 0;
}

beforeEach(() => {
  sent.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("판", () => {
  it("누르면 그대로 놓인다 — 흑백이 번갈아", () => {
    fresh();
    expect(g().tap(move(7, 7)).kind).toBe("placed");
    expect(g().tap(move(8, 8)).kind).toBe("placed");
    expect(g().tap(move(7, 7)).kind).toBe("ignored");
    expect(stones()).toEqual([move(7, 7), move(8, 8)]);
  });

  it("5목이면 끝나고, 끝난 판은 무르기 전까지 받지 않는다", () => {
    fresh();
    const line = [move(3, 7), move(4, 7), move(5, 7), move(6, 7), move(7, 7)];
    const filler = [move(0, 14), move(2, 14), move(4, 14), move(6, 14)];
    for (let i = 0; i < line.length; i++) {
      g().tap(line[i]!);
      if (i < filler.length) g().tap(filler[i]!);
    }
    expect(g().result?.end).toBe("five");
    expect(g().tap(move(10, 10)).kind).toBe("rejected");
    g().undoMove();
    expect(g().result).toBeNull();
    expect(stones()).toHaveLength(8);
  });

  it("새 판은 판과 물음을 함께 비운다", () => {
    fresh();
    g().tap(move(7, 7));
    useGameStore.setState({ prompt: { kind: "forbidden", cell: move(0, 0) } });
    g().newGame();
    expect(stones()).toHaveLength(0);
    expect(g().prompt).toBeNull();
    expect(g().result).toBeNull();
    expect(kinds()).toContain("restart");
  });
});

describe("금수", () => {
  it("엔진이 놀고 있고 흑 차례일 때만 묻는다", () => {
    fresh({ status: "ready", showForbidden: true });
    useGameStore.setState({ showForbidden: false });
    g().toggleForbidden(); // 다시 켠다
    expect(kinds()).toEqual(["yxboard", "yxshowforbid"]);

    // 백 차례면 물을 이유가 없다.
    g().tap(move(7, 7));
    sent.length = 0;
    g().refreshForbidden();
    expect(kinds()).toHaveLength(0);
  });

  it("엔진을 다른 작업(봇 대국)이 쥐고 있으면 묻지 않는다", () => {
    fresh({ status: "ready", showForbidden: true });
    useEngineStore.setState({ owner: "bot" });
    g().refreshForbidden();
    expect(kinds()).toHaveLength(0);
    useEngineStore.setState({ owner: null });
  });

  it("금수 자리는 거절하고 이유를 알린다", () => {
    fresh({ showForbidden: true });
    useBoardStore.getState().setForbidden([move(4, 4)]);
    const r = g().tap(move(4, 4));
    expect(r.kind).toBe("rejected");
    expect(g().prompt).toEqual({ kind: "forbidden", cell: move(4, 4) });
    expect(stones()).toHaveLength(0);
  });
});

describe("이동 바 — 처음·뒤로·앞으로·끝", () => {
  const future = () => useBoardStore.getState().future;
  const three = [move(7, 7), move(8, 7), move(7, 8)];
  const playThree = () => three.forEach((m) => g().tap(m));

  it("무른 수는 앞으로 가기로 그 순서 그대로 돌아온다", () => {
    fresh();
    playThree();
    g().undoMove();
    g().undoMove();
    expect(stones()).toEqual(three.slice(0, 1));
    expect(future()).toEqual(three.slice(1));
    g().redoMove();
    expect(stones()).toEqual(three.slice(0, 2));
    g().redoAll();
    expect(stones()).toEqual(three);
    expect(future()).toHaveLength(0);
  });

  it("처음으로는 빈 판까지, 끝으로는 마지막 수까지 간다", () => {
    fresh();
    playThree();
    g().undoAll();
    expect(stones()).toHaveLength(0);
    expect(future()).toEqual(three);
    g().redoAll();
    expect(stones()).toEqual(three);
  });

  it("무른 수와 다른 수를 두면 앞으로 갈 수들이 버려진다", () => {
    fresh();
    playThree();
    g().undoMove();
    g().tap(move(0, 0));
    expect(future()).toHaveLength(0);
    g().redoMove();
    expect(stones()).toEqual([...three.slice(0, 2), move(0, 0)]);
  });

  it("무른 수와 같은 수를 손으로 두면 나머지 앞으로 갈 수는 남는다", () => {
    fresh();
    playThree();
    g().undoAll();
    g().tap(three[0]!);
    expect(future()).toEqual(three.slice(1));
  });

  it("물음이 떠 있으면 앞으로 가지 않는다", () => {
    fresh();
    playThree();
    g().undoMove();
    useGameStore.setState({ prompt: { kind: "forbidden", cell: move(0, 0) } });
    g().redoMove();
    g().redoAll();
    expect(stones()).toHaveLength(2);
  });

  it("새 판은 앞으로 갈 수도 비운다", () => {
    fresh();
    playThree();
    g().undoAll();
    g().newGame();
    expect(future()).toHaveLength(0);
  });

  it("끝으로는 판이 끝나는 수에서 멈추고 결과를 다시 세운다", () => {
    fresh();
    const line = [move(3, 7), move(4, 7), move(5, 7), move(6, 7), move(7, 7)];
    const filler = [move(0, 14), move(2, 14), move(4, 14), move(6, 14)];
    for (let i = 0; i < line.length; i++) {
      g().tap(line[i]!);
      if (i < filler.length) g().tap(filler[i]!);
    }
    g().undoAll();
    expect(g().result).toBeNull();
    g().redoAll();
    expect(stones()).toHaveLength(9);
    expect(g().result?.end).toBe("five");
  });
});
