import { describe, expect, it } from "vitest";
import type { Move } from "../model/move";
import { BOOK_PLIES, bookBand, bookMove, bookOptions } from "./book";
import { NO_LAPSE, botIssues, strengthHash, type BotDefinition } from "./definition";
import type { BotPlacement, EnginePort } from "./engine-port";
import { Grid } from "./grid";
import { ENGINE_LEVELS } from "./levels";
import { lineEvent, pickLine } from "./lines";
import { chooseMove, newBotGameState, trapScore } from "./policy";
import { ROSTER, anyBot, botsIn } from "./roster";
import { seededRng } from "./rng";
import { RENJU } from "./shapes";
import type { Candidate } from "./values";

const m = (x: number, y: number): Move => ({ x, y });
const key = (p: Move) => `${p.x},${p.y}`;
/** 판 뒤집기(x) 한 번. */
const flip = (p: Move): Move => ({ x: 14 - p.x, y: p.y });

function bot(over: Partial<BotDefinition> = {}): BotDefinition {
  return {
    id: "b4-test",
    version: 1,
    name: { ko: "시험", en: "Test" },
    category: "style",
    tier: "M",
    color: "#336699",
    target: 1500,
    rating: null,
    ratingCi: null,
    skill: {
      theta: 0,
      nodes: 2000,
      nbest: 8,
      s: 0.3,
      c: 1.5,
      vcfVision: null,
      lapse: NO_LAPSE,
    },
    style: { attack: 0, defense: 0, center: 0, trap: 0, window: 0.5 },
    think: { minMs: 0, maxMs: 0 },
    lines: {},
    ...over,
  };
}

class FakeEngine implements EnginePort {
  searches = 0;
  forbiddenCalls: Move[][] = [];
  constructor(
    private answer: (stones: readonly BotPlacement[]) => Candidate[],
    private ban: (moves: readonly Move[]) => Move[] = () => [],
  ) {}
  search(stones: readonly BotPlacement[]) {
    this.searches++;
    const candidates = this.answer(stones);
    return Promise.resolve({ candidates, best: candidates[0]?.move ?? null });
  }
  forbidden(moves: readonly Move[]) {
    this.forbiddenCalls.push([...moves]);
    return Promise.resolve(this.ban(moves));
  }
}

describe("오프닝 북", () => {
  it("천원 다음의 수는 대칭 넷(직접 · 간접)으로 나오고, 사람 빈도대로 직접이 많다", () => {
    const opts = bookOptions([m(7, 7)])!;
    expect(opts.length).toBeGreaterThanOrEqual(2);
    const direct = opts.find((o) => o.boards.some((b) => key(b) === "7,6"))!;
    expect(direct.boards.map(key).sort()).toEqual(["6,7", "7,6", "7,8", "8,7"]);
    const indirect = opts.find((o) => o.boards.some((b) => key(b) === "8,6"))!;
    expect(indirect.boards).toHaveLength(4);
    expect(direct.node[1][2]).toBeGreaterThan(indirect.node[1][2]!);
  });

  it("뒤집은 판에서는 뒤집은 수가 나온다", () => {
    const line = [m(7, 7), m(7, 6), m(5, 5)];
    const a = bookOptions(line)!;
    const b = bookOptions(line.map(flip))!;
    expect(b.map((o) => o.node[0])).toEqual(a.map((o) => o.node[0]));
    a.forEach((o, i) =>
      expect(b[i]!.boards.map(key).sort()).toEqual(o.boards.map(flip).map(key).sort()),
    );
  });

  it("깊이 · 나무 밖 · 막힌 칸에서는 북을 쓰지 않는다", () => {
    const book = { from: "renjunet" as const, depth: 2 };
    const rng = seededRng(1);
    expect(bookMove({ book, rating: 1500, moves: [m(7, 7)], rng })).not.toBeNull();
    expect(bookMove({ book, rating: 1500, moves: [m(7, 7), m(7, 6)], rng })).toBeNull();
    expect(bookOptions([m(0, 0)])).toBeNull();
    const all = bookMove({
      book: { ...book, depth: BOOK_PLIES },
      rating: 1500,
      moves: [m(7, 7)],
      rng,
      blocked: () => true,
    });
    expect(all).toBeNull();
  });

  it("같은 씨앗이면 같은 수, 지수가 낮으면 드문 수가 늘어난다", () => {
    const pick = (temperature: number, seed: number) =>
      bookMove({
        book: { from: "renjunet", depth: 10, temperature },
        rating: 2200,
        moves: [m(7, 7), m(7, 6)],
        rng: seededRng(seed),
      })!.games;
    expect(pick(1, 3)).toBe(pick(1, 3));
    const mean = (t: number) => {
      let s = 0;
      for (let k = 0; k < 300; k++) s += pick(t, k);
      return s / 300;
    };
    expect(mean(-1)).toBeLessThan(mean(1) / 2);
    expect([bookBand(1700), bookBand(1800), bookBand(2399), bookBand(2600)]).toEqual([0, 1, 2, 3]);
  });

  it("북이 있는 봇은 북의 수를 두고(초반은 엔진에 한 번 확인), 위협을 맞으면 북을 떠난다", async () => {
    const e = new FakeEngine(() => [{ move: m(3, 3), ev: 0, mate: null }]);
    const b = bot({ book: { from: "renjunet", depth: 6 } });
    const d = await chooseMove({
      moves: [m(7, 7)],
      bot: b,
      rng: seededRng(4),
      engine: e,
      state: newBotGameState(),
    });
    expect(d.reason).toBe("book");
    // 초반 가드: 지금 판과 북 수 뒤를 한 번씩 읽는다(값이 같아 북 수를 그대로 둔다).
    expect(e.searches).toBe(2);
    // 백이 열린 3 을 만든 뒤(흑 차례)에는 북을 쓰지 않는다.
    const threat = [m(7, 7), m(5, 5), m(9, 9), m(6, 5), m(13, 13), m(7, 5)];
    const d2 = await chooseMove({
      moves: threat,
      bot: b,
      rng: seededRng(4),
      engine: e,
      state: newBotGameState(),
    });
    expect(d2.reason).not.toBe("book");
  });

  it("엔진 단계에는 북 · 함정이 없다(잰 레이팅이 그대로다)", () => {
    for (const l of ENGINE_LEVELS) {
      expect(l.bot.book).toBeUndefined();
      expect(l.bot.style.trap).toBe(0);
    }
  });
});

describe("금수 함정", () => {
  it("백의 4 를 막을 자리가 흑의 금수면 점수가 크다", () => {
    // 백 넷(가로 3..6, y 9)이 7 과 2 를 5 자리로 둔다. 4 를 만드는 수는 (6, 9).
    const moves = [m(7, 7), m(3, 9), m(0, 0), m(4, 9), m(0, 2), m(5, 9), m(0, 4)];
    const g = Grid.fromMoves(moves);
    expect(trapScore(g, m(6, 9), [m(7, 9)], RENJU)).toBeGreaterThanOrEqual(1);
    expect(trapScore(g, m(6, 9), [], RENJU)).toBe(0);
    expect(trapScore(g, m(6, 9), [m(14, 14)], RENJU)).toBe(0);
  });

  it("함정 봇은 백일 때만 손실이 작은 후보의 금수를 묻는다", async () => {
    const cands: Candidate[] = [
      { move: m(9, 9), ev: 100, mate: null },
      { move: m(9, 7), ev: 90, mate: null }, // 초반 가드 안(흑 돌에 붙음)
      { move: m(1, 13), ev: -400, mate: null },
    ];
    const b = bot({ style: { attack: 0, defense: 0, center: 0, trap: 1.5, window: 0.5 } });
    const moves = [m(7, 7), m(7, 6), m(8, 8)];
    const e = new FakeEngine(() => cands);
    await chooseMove({ moves, bot: b, rng: seededRng(2), engine: e, state: newBotGameState() });
    expect(e.forbiddenCalls.map((c) => key(c.at(-1)!)).sort()).toEqual(["9,7", "9,9"]);
    const e2 = new FakeEngine(() => cands);
    await chooseMove({
      moves: [...moves, m(9, 9)],
      bot: b,
      rng: seededRng(2),
      engine: e2,
      state: newBotGameState(),
    });
    // 흑 차례에는 자기 금수 한 번만.
    expect(e2.forbiddenCalls).toHaveLength(1);
  });
});

describe("명단(입문 · 스타일)", () => {
  const DASH = /[—–]| - /;
  it("정의가 맞고, id 가 겹치지 않으며 엔진 단계와도 다르다", () => {
    expect(ROSTER.length).toBeGreaterThanOrEqual(11);
    for (const b of ROSTER) expect(botIssues(b)).toEqual([]);
    const ids = [...ROSTER.map((b) => b.id), ...ENGINE_LEVELS.map((l) => l.bot.id)];
    expect(new Set(ids).size).toBe(ids.length);
    expect(botsIn("intro")).toHaveLength(5);
    expect(botsIn("style").length).toBeGreaterThanOrEqual(6);
    expect(anyBot("kongi")?.name.ko).toBe("콩이");
    expect(anyBot("engine-10")?.category).toBe("engine");
  });

  it("입문은 L 이고 바로 생긴 4 도 가끔 놓친다", () => {
    for (const b of botsIn("intro")) {
      expect(b.tier).toBe("L");
      expect(b.skill.lapse.rates.four).toBeGreaterThan(0);
    }
  });

  it("말은 상황마다 한국어 · 영어가 있고 대시를 쓰지 않는다", () => {
    for (const b of ROSTER) {
      for (const ev of ["greet", "goodMove", "blunder", "threat", "win", "lose", "draw"] as const)
        expect(b.lines[ev]?.length ?? 0, `${b.id}.${ev}`).toBeGreaterThan(0);
      const all = [...Object.values(b.lines).flat(), ...(b.blurb ? [b.blurb] : [])];
      for (const l of all) {
        expect(DASH.test(l.ko) || DASH.test(l.en), `${b.id}: ${l.ko}`).toBe(false);
        expect(/[가-힣]/.test(l.en), `${b.id}: ${l.en}`).toBe(false);
      }
    }
  });

  it("세기 해시는 이름 · 말 · 생각 시간에 무관하고 세기 칸에는 민감하다", () => {
    const b = ROSTER[0]!;
    const h = strengthHash(b);
    expect(
      strengthHash({ ...b, name: { ko: "x", en: "x" }, lines: {}, think: { minMs: 1, maxMs: 2 } }),
    ).toBe(h);
    expect(strengthHash({ ...b, skill: { ...b.skill, s: b.skill.s + 0.01 } })).not.toBe(h);
    expect(strengthHash({ ...b, book: { from: "renjunet", depth: 3 } })).not.toBe(h);
  });
});

describe("말풍선", () => {
  const four = [{ kind: "four" as const, dir: 0, diagonal: false, split: false, points: [] }];
  const m4 = bot({ tier: "M" });
  const l4 = bot({ tier: "L" });
  it("값이 크게 오르면 상대의 실수, 크게 내리면 상대의 좋은 수, 봇의 4 면 위협", () => {
    const base = { reason: "select" as const, humanThreats: [], botThreats: [] };
    expect(lineEvent({ ...base, bot: m4, value: 300, prevValue: 0 })).toBe("blunder");
    expect(lineEvent({ ...base, bot: m4, value: -250, prevValue: 0 })).toBe("goodMove");
    expect(lineEvent({ ...base, bot: m4, value: 50, prevValue: 0 })).toBeNull();
    expect(lineEvent({ ...base, bot: m4, value: 50, prevValue: 0, botThreats: four })).toBe(
      "threat",
    );
    // 메이트 값끼리는 자른 뒤 견준다: 이기던 판에서 조금 덜 이기는 건 급변이 아니다.
    expect(lineEvent({ ...base, bot: m4, value: 19_000, prevValue: 19_960 })).toBeNull();
    expect(lineEvent({ ...base, bot: m4, value: 300, prevValue: 0, reason: "book" })).toBeNull();
  });
  it("L 봇은 값 대신 상대의 4 · 열린 3 을 좋은 수로 본다", () => {
    const base = { reason: "select" as const, value: 900, prevValue: 0, botThreats: [] };
    expect(lineEvent({ ...base, bot: l4, humanThreats: four })).toBe("goodMove");
    expect(lineEvent({ ...base, bot: l4, humanThreats: [] })).toBeNull();
  });
  it("정의에 말이 없으면 null(기본 문구를 쓴다)", () => {
    expect(pickLine(l4, "win", "ko", seededRng(1))).toBeNull();
    const k = ROSTER[0]!;
    expect(k.lines.win!.map((l) => l.en)).toContain(pickLine(k, "win", "en", seededRng(1)));
  });
});
