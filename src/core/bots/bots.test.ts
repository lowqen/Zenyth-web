import { describe, expect, it } from "vitest";
import { PASS, type Move } from "../model/move";
import { NO_LAPSE, botIssues, parseBot, type BotDefinition } from "./definition";
import { blindPlacements, placementsFor, type BotPlacement, type EnginePort } from "./engine-port";
import { BLACK, Grid, WHITE } from "./grid";
import { heuristicCandidates } from "./heuristic";
import { chooseMove, newBotGameState } from "./policy";
import { seededRng } from "./rng";
import { classifyThreat, lapseProbability } from "./salience";
import { reganWeights } from "./select";
import { fivePoints, threatsAt } from "./shapes";
import { attackerMoves, parseEval, type Candidate } from "./values";
import { valuesWithVision } from "./vision";

const m = (x: number, y: number): Move => ({ x, y });

function bot(
  over: Partial<BotDefinition> = {},
  skill: Partial<BotDefinition["skill"]> = {},
): BotDefinition {
  return {
    id: "test-bot",
    version: 1,
    name: { ko: "시험", en: "Test" },
    category: "intermediate",
    tier: "M",
    color: "#3366aa",
    target: 1400,
    rating: null,
    ratingCi: null,
    skill: {
      theta: 0,
      nodes: 2000,
      nbest: 8,
      s: 0.3,
      c: 1.2,
      vcfVision: null,
      lapse: NO_LAPSE,
      ...skill,
    },
    style: { attack: 0, defense: 0, center: 0, trap: 0, window: 0.3 },
    think: { minMs: 500, maxMs: 4000 },
    lines: { greet: ["안녕하세요"] },
    ...over,
  };
}

/** 엔진 흉내 — 받은 판을 적어 두고 정해 둔 후보를 돌려준다. */
class FakeEngine implements EnginePort {
  calls: BotPlacement[][] = [];
  constructor(
    private answer: (stones: readonly BotPlacement[]) => Candidate[],
    private ban: Move[] = [],
  ) {}
  search(stones: readonly BotPlacement[]) {
    this.calls.push([...stones]);
    const candidates = this.answer(stones);
    return Promise.resolve({ candidates, best: candidates[0]?.move ?? null });
  }
  forbidden() {
    return Promise.resolve(this.ban);
  }
}

describe("모양", () => {
  it("열린 3 · 띈 3 · 4 · 5 를 가른다", () => {
    const g = Grid.fromMoves([m(5, 7), m(0, 0), m(6, 7), m(0, 2), m(7, 7)]);
    const t = threatsAt(g, m(7, 7));
    expect(t.map((x) => [x.kind, x.split])).toEqual([["three", false]]);
    const split = Grid.fromMoves([m(5, 7), m(0, 0), m(6, 7), m(0, 2), m(8, 7)]);
    expect(threatsAt(split, m(8, 7)).map((x) => [x.kind, x.split])).toEqual([["three", true]]);
    const four = Grid.fromMoves([m(5, 7), m(0, 0), m(6, 7), m(0, 2), m(7, 7), m(0, 4), m(8, 7)]);
    expect(threatsAt(four, m(8, 7))[0]!.kind).toBe("openFour");
    expect(fivePoints(four, BLACK)).toEqual([m(4, 7), m(9, 7)]);
  });

  it("흑의 장목은 5 가 아니고 백의 장목은 5 다", () => {
    // 흑: 3,4,5 · 7,8 → 6 에 두면 여섯
    const b = Grid.fromMoves([
      m(3, 7),
      m(0, 0),
      m(4, 7),
      m(0, 2),
      m(5, 7),
      m(0, 4),
      m(7, 7),
      m(0, 6),
      m(8, 7),
    ]);
    expect(fivePoints(b, BLACK).some((p) => p.x === 6 && p.y === 7)).toBe(false);
    const w = new Grid();
    for (const x of [3, 4, 5, 7, 8]) w.set(x, 7, WHITE);
    expect(fivePoints(w, WHITE).some((p) => p.x === 6 && p.y === 7)).toBe(true);
  });
});

describe("값 · 시야 · 선택", () => {
  it("엔진 평가 글자를 읽는다 — M 은 수(plies)", () => {
    expect(parseEval("+M7")).toEqual({ ev: null, mate: 7 });
    expect(parseEval("-M2")).toEqual({ ev: null, mate: -2 });
    expect(parseEval("-45")).toEqual({ ev: -45, mate: null });
    expect(attackerMoves(7)).toBe(4);
    expect(attackerMoves(-2)).toBe(1);
  });

  it("시야 밖 승리는 승리로 치지 않되 일반 수보다 조금 낫다", () => {
    const c: Candidate[] = [
      { move: m(1, 1), ev: 100, mate: null },
      { move: m(2, 2), ev: null, mate: 15 },
      { move: m(3, 3), ev: null, mate: 3 },
    ];
    const v = valuesWithVision(c, 3);
    expect(v[2]!).toBeGreaterThan(10_000); // 2수 안 승리는 본다
    expect(v[1]!).toBeGreaterThan(100);
    expect(v[1]!).toBeLessThan(300);
  });

  it("시야 밖 긴 패배 수순은 위험한 줄 모른다", () => {
    const c: Candidate[] = [
      { move: m(1, 1), ev: 100, mate: null },
      { move: m(2, 2), ev: null, mate: -21 },
      { move: m(3, 3), ev: null, mate: -3 },
    ];
    const v = valuesWithVision(c, 4);
    expect(v[1]!).toBeGreaterThan(0);
    expect(v[2]!).toBeLessThan(-10_000);
  });

  it("Regan 무게 — 최선이 1, 손실이 클수록 작다", () => {
    const w = reganWeights([300, 200, -300], 0.3, 1.5);
    expect(w[0]).toBe(1);
    expect(w[1]!).toBeLessThan(1);
    expect(w[2]!).toBeLessThan(w[1]!);
  });

  it("못 볼 확률 — 대각선 · 두 줄이면 커진다", () => {
    const lapse = {
      ...NO_LAPSE,
      rates: { ...NO_LAPSE.rates, openThree: 0.2 },
      scale: 1,
      diagonalFactor: 1.5,
      multiFactor: 2,
      perGame: 1,
    };
    const g = Grid.fromMoves([m(5, 7), m(0, 0), m(6, 7), m(0, 2), m(7, 7)]);
    const info = classifyThreat(threatsAt(g, m(7, 7)), null, 400)!;
    expect(info.cls).toBe("openThree");
    expect(lapseProbability(info, lapse)).toBeCloseTo(0.2);
    expect(lapseProbability({ ...info, diagonal: true, lines: 2 }, lapse)).toBeCloseTo(0.6);
  });
});

describe("못 본 판", () => {
  it("상대의 마지막 수 자리에 상대 PASS — 봇 차례가 그대로다", () => {
    const moves = [m(7, 7), m(8, 8), m(6, 6)]; // 백 차례
    expect(placementsFor(moves)).toEqual([
      { move: m(7, 7), own: false },
      { move: m(8, 8), own: true },
      { move: m(6, 6), own: false },
    ]);
    const blind = blindPlacements(moves);
    expect(blind[2]).toEqual({ move: PASS, own: false });
    // 마지막 줄이 상대 것 = 엔진이 봇 차례로 읽는다
    expect(blind[blind.length - 1]!.own).toBe(false);
  });
});

describe("봇의 한 수", () => {
  it("바로 5 가 되면 엔진을 부르지 않고 둔다", async () => {
    const moves = [m(3, 7), m(3, 9), m(4, 7), m(4, 9), m(5, 7), m(5, 9), m(6, 7), m(10, 10)];
    const eng = new FakeEngine(() => [{ move: m(0, 0), ev: 500, mate: null }]);
    const d = await chooseMove({
      moves,
      bot: bot(),
      rng: seededRng(1),
      engine: eng,
      state: newBotGameState(),
    });
    expect(d.reason).toBe("win");
    expect([m(2, 7), m(7, 7)]).toContainEqual(d.move);
    expect(eng.calls.length).toBe(0);
  });

  it("상대의 4 는 막는다(입문이 아니면)", async () => {
    // 백이 둘 차례, 흑 3,4,5,6 · 7 은 막힘
    const moves = [m(3, 7), m(0, 0), m(4, 7), m(0, 2), m(5, 7), m(7, 7), m(6, 7)];
    const eng = new FakeEngine(() => [{ move: m(10, 10), ev: 500, mate: null }]);
    const d = await chooseMove({
      moves,
      bot: bot(),
      rng: seededRng(1),
      engine: eng,
      state: newBotGameState(),
    });
    expect(d.reason).toBe("block");
    expect(d.move).toEqual(m(2, 7));
  });

  it("막을 자리가 흑의 금수면 다른 수를 고른다", async () => {
    // 10수 → 흑 차례. 백 3~6 열린 4 의 두 막을 자리를 엔진이 금수라고 한다(가짜)
    const moves = [
      m(14, 14),
      m(3, 7),
      m(14, 12),
      m(4, 7),
      m(14, 10),
      m(5, 7),
      m(0, 0),
      m(6, 7),
      m(13, 0),
      m(2, 3),
    ];
    const eng = new FakeEngine(
      () => [{ move: m(10, 10), ev: -500, mate: null }],
      [m(2, 7), m(7, 7)],
    );
    const d = await chooseMove({
      moves,
      bot: bot(),
      rng: seededRng(1),
      engine: eng,
      state: newBotGameState(),
    });
    expect(d.move).toEqual(m(10, 10));
  });

  it("같은 씨앗 · 같은 엔진 응답이면 같은 수", async () => {
    const moves = [m(7, 7), m(8, 8)];
    const answer = () => [
      { move: m(6, 6), ev: 120, mate: null },
      { move: m(6, 8), ev: 110, mate: null },
      { move: m(8, 6), ev: 90, mate: null },
      { move: m(9, 9), ev: -50, mate: null },
    ];
    const run = async (seed: number) =>
      (
        await chooseMove({
          moves,
          bot: bot({}, { s: 2 }),
          rng: seededRng(seed),
          engine: new FakeEngine(answer),
          state: newBotGameState(),
        })
      ).move;
    for (const seed of [1, 2, 3, 99]) expect(await run(seed)).toEqual(await run(seed));
    const seen = new Set<string>();
    for (let s = 0; s < 40; s++) seen.add(JSON.stringify(await run(s)));
    expect(seen.size).toBeGreaterThan(1); // 무작위가 실제로 작동한다
  });

  it("지각 실수 — 열린 3 을 맞으면 못 본 판(PASS)을 엔진에 묻고 판당 한도를 지킨다", async () => {
    const lapse = { ...NO_LAPSE, rates: { ...NO_LAPSE.rates, openThree: 1 }, scale: 1, perGame: 1 };
    const b = bot({}, { lapse });
    // 흑 5,6,7 열린 3, 백 차례
    const moves = [m(5, 7), m(0, 0), m(6, 7), m(0, 2), m(7, 7)];
    const eng = new FakeEngine((stones) =>
      stones.some((s) => s.move.x === -1)
        ? [{ move: m(12, 12), ev: 50, mate: null }]
        : [{ move: m(4, 7), ev: 0, mate: null }],
    );
    const d = await chooseMove({
      moves,
      bot: b,
      rng: seededRng(5),
      engine: eng,
      state: newBotGameState(),
    });
    expect(d.reason).toBe("lapse");
    expect(d.lapse).toBe("openThree");
    expect(d.move).toEqual(m(12, 12));
    expect(eng.calls[1]![4]).toEqual({ move: PASS, own: false });
    expect(d.state.lapsesUsed).toBe(1);
    const again = await chooseMove({
      moves,
      bot: b,
      rng: seededRng(5),
      engine: eng,
      state: d.state,
    });
    expect(again.reason).toBe("select");
    expect(again.move).toEqual(m(4, 7));
  });

  it("봇의 4 를 막은 수에는 지각 실수가 없다", async () => {
    const lapse = {
      ...NO_LAPSE,
      rates: { four: 1, openThree: 1, splitThree: 1, indirect: 1 },
      scale: 1,
      perGame: 5,
    };
    // 백 1~4(가로, 0 은 흑이 막음) → 흑이 (5,3) 으로 막으면서 세로 열린 3(5,3 · 5,4 · 5,5)
    const moves = [
      m(5, 4),
      m(1, 3),
      m(5, 5),
      m(2, 3),
      m(0, 3),
      m(3, 3),
      m(14, 0),
      m(4, 3),
      m(5, 3),
    ];
    const eng = new FakeEngine(() => [{ move: m(9, 9), ev: 0, mate: null }]);
    const d = await chooseMove({
      moves,
      bot: bot({}, { lapse }),
      rng: seededRng(1),
      engine: eng,
      state: newBotGameState(),
    });
    expect(d.reason).not.toBe("lapse");
    expect(eng.calls.every((c) => c.every((s) => s.move.x !== -1))).toBe(true);
  });

  it("L 구간은 엔진에 수를 묻지 않는다", async () => {
    const eng = new FakeEngine(() => {
      throw new Error("불렀다");
    });
    const d = await chooseMove({
      moves: [m(7, 7)],
      bot: bot({ tier: "L" }),
      rng: seededRng(3),
      engine: eng,
      state: newBotGameState(),
    });
    expect(Math.abs(d.move.x - 7) <= 2 && Math.abs(d.move.y - 7) <= 2).toBe(true);
    expect(d.thinkMs).toBeGreaterThanOrEqual(500);
    expect(d.thinkMs).toBeLessThanOrEqual(4000);
  });

  it("휴리스틱은 상대의 열린 3 을 막는 자리를 높이 친다", () => {
    const g = Grid.fromMoves([m(5, 7), m(0, 0), m(6, 7), m(0, 2), m(7, 7)]);
    const top = heuristicCandidates(g, WHITE, { limit: 2 }).map((c) => c.move);
    expect(top).toContainEqual(m(4, 7));
  });
});

describe("정의", () => {
  it("올바른 정의는 통과하고 틀린 곳은 이름으로 알린다", () => {
    expect(botIssues(bot())).toEqual([]);
    expect(() => parseBot(bot())).not.toThrow();
    const bad = { ...bot(), tier: "X", skill: { ...bot().skill, s: -1 } };
    const issues = botIssues(bad);
    expect(issues.some((s) => s.startsWith("tier"))).toBe(true);
    expect(issues.some((s) => s.startsWith("skill.s"))).toBe(true);
  });
});
