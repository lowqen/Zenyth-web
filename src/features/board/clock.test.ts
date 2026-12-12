import { beforeEach, describe, expect, it } from "vitest";
import {
  addIncrement,
  engineTimeLeftMs,
  formatClock,
  freshClock,
  leftLabel,
  leftMatchMs,
  leftTurnMs,
  playerTimedOut,
  startClock,
  tickClock,
  usedLabel,
} from "../../core/model/clock";
import { limitsOf, tickClockNow, useClockStore, CLOCK_DEFAULTS } from "./clockStore";

/**
 * 대국 시계(데스크톱 Z4) — 앱 `GameClock.kt` 와 같은 계산(데스크톱 main.c:11713 / 11875), 그리고 시계 스토어의
 * 손잡이(봇 대국이 사람 착수 → 봇 차례 → 봇 착수로 넘긴다, `features/play/playStore`).
 */

const LIMITS = { limited: true, turnLimitMs: 10_000, matchLimitMs: 60_000, incrementMs: 2_000 };

describe("시계 계산", () => {
  it("차례를 넘기면 다른 쪽의 덜 끝난 차례가 대국 합계로 접힌다", () => {
    let c = freshClock(LIMITS, "human");
    c = tickClock(c, 4_000);
    c = startClock(c, "computer");
    expect(c).toMatchObject({ humanMatchMs: 4_000, humanTurnMs: 0, running: "computer" });
    c = tickClock(c, 3_000);
    c = startClock(c, "human");
    expect(c).toMatchObject({ computerMatchMs: 3_000, computerTurnMs: 0 });
  });

  it("남은 시간 = 대국 한도 − 쓴 시간 + 번 증분, 차례 남은 시간은 둘 중 작은 것", () => {
    let c = freshClock(LIMITS, "human");
    c = tickClock(c, 55_000);
    expect(leftMatchMs(c, "human")).toBe(5_000);
    expect(leftTurnMs(c, "human")).toBe(0); // 차례 한도 10초를 넘겼다
    c = addIncrement(c, "human");
    expect(leftMatchMs(c, "human")).toBe(7_000);
    expect(playerTimedOut(c)).toBe(true);
  });

  it("엔진의 time_left 는 끝낸 차례만 뺀다(진행 중인 차례는 빼지 않는다, main.c:2742)", () => {
    let c = startClock(freshClock(LIMITS), "computer");
    c = tickClock(c, 5_000);
    expect(engineTimeLeftMs(c)).toBe(60_000);
    c = addIncrement(startClock(c, "human"), "computer");
    expect(engineTimeLeftMs(c)).toBe(57_000);
  });

  it("라벨 — hh:mm:ss, 제한이 없으면 99:59:59", () => {
    expect(formatClock(3_725_000)).toBe("01:02:05");
    expect(formatClock(400 * 3_600_000)).toBe("99:59:59");
    const c = tickClock(freshClock(LIMITS, "human"), 1_500);
    expect(leftLabel(c, "human")).toBe("00:00:08 / 00:00:58");
    expect(usedLabel(c, "human")).toBe("00:00:01 / 00:00:01");
    expect(leftLabel(freshClock({ ...LIMITS, limited: false }), "human")).toBe(
      "99:59:59 / 99:59:59",
    );
  });

  it("차례 한도는 엔진 착수 시간, 무제한이면 대국 한도", () => {
    const s = { ...CLOCK_DEFAULTS, enabled: true, matchSec: 300, incrementSec: 5 };
    expect(limitsOf(s, 3_000)).toEqual({
      limited: true,
      matchLimitMs: 300_000,
      turnLimitMs: 3_000,
      incrementMs: 5_000,
    });
    expect(limitsOf(s, 0).turnLimitMs).toBe(300_000);
  });
});

describe("시계 스토어 — 봇 대국이 넘긴다", () => {
  const c = () => useClockStore.getState().clock;
  const st = () => useClockStore.getState();

  beforeEach(() => {
    st().setSettings({ enabled: true, matchSec: 60, incrementSec: 2, checkTimeout: true });
    st().setMoveTime(5_000);
    st().reset();
    st().setActive(true);
  });

  it("사람이 두면 증분을 벌고 상대 차례로, 상대가 두면 상대가 벌고 사람 차례로", () => {
    st().start("human");
    tickClockNow(3_000);
    st().credit("human");
    st().start("computer");
    expect(c()).toMatchObject({
      running: "computer",
      humanMatchMs: 3_000,
      humanIncrementMs: 2_000,
    });
    tickClockNow(4_000);
    st().credit("computer");
    st().start("human");
    expect(c()).toMatchObject({
      running: "human",
      computerMatchMs: 4_000,
      computerIncrementMs: 2_000,
    });
  });

  it("사람의 시간이 다 되면 한 번 표시한다", () => {
    st().start("human");
    tickClockNow(5_001); // 차례 한도 5초
    expect(c().timedOutNotified).toBe(true);
  });

  it("대국 화면 밖이거나 승부가 난 뒤(active 꺼짐)에는 흐르지 않는다", () => {
    st().start("human");
    st().setActive(false);
    tickClockNow(3_000);
    expect(c().humanTurnMs).toBe(0);
  });
});
