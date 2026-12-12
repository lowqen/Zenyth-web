import { describe, expect, it } from "vitest";
import openingsJson from "../../../content/bots/human-openings.json";
import statsJson from "../../../content/bots/human-stats.json";
import freeJson from "../../../content/bots/free-renju.json";
import { openingAreaOk } from "../model/referee";
import type { Move } from "../model/move";
import { BLACK, WHITE } from "./grid";
import {
  ENGINE_LEVELS,
  feltRating,
  freeRenjuAdvantage,
  freeRenjuPick,
  levelOf,
  ratingOf,
} from "./levels";
import { OPENING26_FREQ, T10_HUMAN, botRifOpening, humanBand } from "./opening-bot";
import { seededRng } from "./rng";
import { inZone, newT10, offerAllowed, pendingStep, zoneCells } from "./taraguchi";

const m = (x: number, y: number): Move => ({ x, y });

describe("엔진 25단계", () => {
  it("레이팅이 단계마다 오른다(B2 결과 그대로)", () => {
    expect(ENGINE_LEVELS).toHaveLength(25);
    const r = ENGINE_LEVELS.map((l) => ratingOf(l.bot));
    for (let i = 1; i < r.length; i++) expect(r[i]).toBeGreaterThan(r[i - 1]!);
    expect(levelOf(0).level).toBe(1);
    expect(levelOf(99).level).toBe(25);
  });
});

describe("자유 렌주 색 보정(§4.5)", () => {
  const bands = (freeJson as { bands: { from: number; to: number; advantage: number }[] }).bands;
  it("흑 이점은 대의 가운데에서 잰 값이다", () => {
    for (const b of bands.slice(0, -1))
      expect(freeRenjuAdvantage((b.from + b.to) / 2)).toBeCloseTo(b.advantage, 5);
  });
  it("봇이 흑이면 낮은 단계, 백이면 높은 단계로 체감을 맞춘다", () => {
    const l16 = levelOf(16); // 2015, A ≈ +250 대
    const asBlack = freeRenjuPick(l16, BLACK);
    const asWhite = freeRenjuPick(l16, WHITE);
    expect(asBlack.level.level).toBeLessThan(16);
    expect(asWhite.level.level).toBeGreaterThan(16);
    expect(asBlack.fits && asWhite.fits).toBe(true);
    expect(Math.abs(asBlack.felt - ratingOf(l16.bot))).toBeLessThanOrEqual(50);
  });
  it("꼭대기는 백으로 보정이 안 된다(타라구치-10 권함)", () => {
    const top = levelOf(25);
    expect(freeRenjuPick(top, WHITE).fits).toBe(false);
    expect(feltRating(top.bot, BLACK)).toBeGreaterThan(ratingOf(top.bot));
  });
});

describe("사람 통계 사본", () => {
  it("타라구치-10 값이 human-stats.json 과 같다", () => {
    const j = (statsJson as unknown as { taraguchi10: Record<string, unknown> }).taraguchi10 as {
      swapAfterMove: { byDecider: { swapRate: number }[] }[];
      swapAfter5ByEval: { byDecider: { slope: number }[] };
      tenOffers: { tenRate: number }[];
    };
    expect(T10_HUMAN.swapRate).toEqual(
      j.swapAfterMove.map((x) => x.byDecider.map((d) => d.swapRate)),
    );
    expect(T10_HUMAN.slope).toEqual(j.swapAfter5ByEval.byDecider.map((d) => d.slope));
    expect(T10_HUMAN.tenRate).toEqual(j.tenOffers.map((d) => d.tenRate));
  });
  it("26주형 빈도가 human-openings.json 과 같다", () => {
    expect(OPENING26_FREQ).toEqual((openingsJson as { openings26: unknown }).openings26);
  });
  it("레이팅대는 1800 · 2100 · 2400 에서 나뉜다", () => {
    expect([1000, 1800, 2099, 2100, 2400, 2900].map(humanBand)).toEqual([0, 1, 1, 2, 3, 3]);
  });
});

describe("RIF 개시(봇)", () => {
  it("26주형 중 하나를 영역 안에 놓는다", () => {
    const bot = levelOf(12).bot;
    for (let s = 0; s < 40; s++) {
      const three = botRifOpening(bot, seededRng(s));
      expect(three).toHaveLength(3);
      expect(openingAreaOk(three, 15)).toBe(true);
    }
  });
});

describe("타라구치-10 절차(§7.1)", () => {
  it("영역: 1수 천원, 2 · 3 · 4 · 5수는 3 · 5 · 7 · 9 칸 정사각형", () => {
    expect(inZone(m(7, 7), 1)).toBe(true);
    expect(inZone(m(7, 8), 1)).toBe(false);
    expect(inZone(m(8, 8), 2)).toBe(true);
    expect(inZone(m(9, 7), 2)).toBe(false);
    expect(inZone(m(10, 4), 4)).toBe(true);
    expect(inZone(m(11, 7), 4)).toBe(false);
    expect(inZone(m(11, 3), 5)).toBe(true);
    expect(inZone(m(0, 0), 6)).toBe(true);
    expect(zoneCells([m(7, 7)], 2)).toHaveLength(8);
  });

  it("교환 · 고르기 순서", () => {
    let s = newT10();
    expect(pendingStep(0, s)).toBeNull();
    expect(pendingStep(1, s)).toEqual({ kind: "swap", after: 1 });
    s = { ...s, decided: 1 };
    expect(pendingStep(1, s)).toBeNull();
    s = { ...s, decided: 3 };
    expect(pendingStep(4, s)).toEqual({ kind: "choice" });
    // 선택 1: 5수 뒤 교환 한 번.
    const one = { ...s, decided: 4, option: 1 as const };
    expect(pendingStep(4, one)).toBeNull();
    expect(pendingStep(5, one)).toEqual({ kind: "swap", after: 5 });
    expect(pendingStep(5, { ...one, decided: 5 })).toBeNull();
    // 선택 2: 후보 내기 → 고르기 → 교환 없음.
    const two = { ...s, decided: 4, option: 2 as const };
    expect(pendingStep(4, two)).toEqual({ kind: "offer" });
    const offered = { ...two, offers: Array.from({ length: 10 }, (_, i) => m(i, 0)) };
    expect(pendingStep(4, offered)).toEqual({ kind: "pick" });
    expect(pendingStep(5, offered)).toBeNull();
  });

  it("서로 대칭인 후보는 하나만", () => {
    // 세로줄 x = 7 위의 네 돌 — 좌우 대칭이다.
    const four = [m(7, 7), m(7, 6), m(7, 8), m(7, 5)];
    expect(offerAllowed(four, [m(5, 7)], m(9, 7))).toBe(false);
    expect(offerAllowed(four, [m(5, 7)], m(9, 8))).toBe(true);
    expect(offerAllowed(four, [], m(7, 7))).toBe(false);
  });
});
