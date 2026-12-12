import { beforeEach, describe, expect, it } from "vitest";
import { BOT_BUSY, REVIEW_BUSY, busyText, useGameStore } from "./gameStore";
import { useBoardStore } from "./boardStore";
import { useEngineStore } from "../../engine/engine-state";
import type { EngineCommand } from "../../engine/engine-types";
import { move } from "../../core/model/move";

/**
 * 리뷰 · 증명 · 봇 대국이 엔진을 쥐고 있을 때(`owner`) 보드가 엔진을 건드리지 않는가 — 분석 정지가 그 탐색을
 * 끊으면 리뷰가 엉뚱한 값을 적고 봇이 덜 읽은 수를 둔다.
 */

const sent: EngineCommand[] = [];
let stops = 0;

beforeEach(() => {
  sent.length = 0;
  stops = 0;
  useEngineStore.setState({
    owner: "review",
    status: "searching",
    analyzing: false,
    send: (...c) => {
      sent.push(...c);
    },
    stop: () => {
      stops++;
    },
  });
  useBoardStore.getState().clear();
  useGameStore.setState({ result: null, prompt: null });
});

describe("다른 작업이 엔진을 쥔 동안의 보드", () => {
  it("분석 정지는 리뷰의 탐색을 멈추지 않고 까닭을 돌려준다", () => {
    expect(useGameStore.getState().stopAnalysis({ playBest: true })).toEqual({
      kind: "rejected",
      reason: REVIEW_BUSY,
    });
    expect(stops).toBe(0);
  });

  it("봇 대국이 쥐고 있으면 그렇게 말한다", () => {
    useEngineStore.setState({ owner: "bot" });
    expect(busyText()).toBe(BOT_BUSY);
    expect(useGameStore.getState().stopAnalysis({ playBest: false })).toEqual({
      kind: "rejected",
      reason: BOT_BUSY,
    });
  });

  it("판에 두는 것은 엔진 없이도 된다 — 엔진에 아무것도 보내지 않는다", () => {
    expect(useGameStore.getState().tap(move(7, 7)).kind).toBe("placed");
    expect(sent.filter((c) => c.kind === "yxshowforbid")).toHaveLength(0);
  });
});
