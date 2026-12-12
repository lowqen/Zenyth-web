import { describe, expect, it } from "vitest";
import fiveJson from "../../../content/bots/five-table.json";
import { fromLabel, type Move } from "../model/move";
import { keyOf } from "../model/pos-key";
import { NO_LAPSE, type BotDefinition } from "./definition";
import type { BotPlacement, EnginePort } from "./engine-port";
import { balancedMoves, fiveGrade, fourGrade, tableBalance, tableMoves } from "./five-table";
import { levelOf } from "./levels";
import { CLEAR_GAIN, GRADE_EV, botPick, botWantsSwap, botZoneMove } from "./opening-bot";
import { parseLine } from "./opening-data";
import {
  OPENING_GUARD,
  chooseMove,
  newBotGameState,
  openingGuardOn,
  openingNear,
  secondMoveGuardOn,
} from "./policy";
import { anyBot } from "./roster";
import { seededRng } from "./rng";
import { inZone } from "./taraguchi";
import type { Candidate } from "./values";

/**
 * 초반 착수 버그(2026-12): 자유 렌주 2 · 4 · 6수가 돌과 동떨어지거나 크게 잃는 수였다. 원인 둘 —
 *  1. 5수 표의 4수 색인이 흑 돌 아무거나 뺀 국면까지 부모로 넣어, 엉뚱한 4수가 «동등»으로 잡혔다.
 *  2. 북 밖 엔진 봇의 Regan 잡음이 빈 판 가까이의 먼 후보까지 골랐다.
 * 그리고 타라구치-10 의 개시 · 5수 선택 보완(§7.1).
 */
const m = (x: number, y: number): Move => ({ x, y });
const L = (s: string) => s.split(" ").map((t) => fromLabel(t)!);
const has = (list: readonly Move[], p: Move) => list.some((q) => q.x === p.x && q.y === p.y);

class FakeEngine implements EnginePort {
  searches = 0;
  constructor(
    private answer: (
      stones: readonly BotPlacement[],
      opts: { nodes: number; nbest: number },
    ) => Candidate[],
  ) {}
  search(stones: readonly BotPlacement[], opts: { nodes: number; nbest: number }) {
    this.searches++;
    const candidates = this.answer(stones, opts);
    return Promise.resolve({ candidates, best: candidates[0]?.move ?? null });
  }
  forbidden() {
    return Promise.resolve([] as Move[]);
  }
}

function bot(over: Partial<BotDefinition> = {}, skill: Partial<BotDefinition["skill"]> = {}) {
  const b: BotDefinition = {
    id: "opening-test",
    version: 1,
    name: { ko: "시험", en: "Test" },
    category: "engine",
    tier: "M",
    color: "#336699",
    target: 1300,
    rating: null,
    ratingCi: null,
    skill: {
      theta: 0,
      nodes: 2000,
      nbest: 16,
      s: 9.5,
      c: 1.5,
      vcfVision: null,
      lapse: NO_LAPSE,
      ...skill,
    },
    style: { attack: 0, defense: 0, center: 0, trap: 0, window: 0.5 },
    think: { minMs: 0, maxMs: 0 },
    lines: {},
    ...over,
  };
  return b;
}

describe("5수 표의 4수 색인", () => {
  it("4수 국면은 줄의 앞 네 수뿐이다", () => {
    for (const [line] of fiveJson.rows as [string, number][]) {
      const five = parseLine(line);
      expect(fourGrade(five.slice(0, 4))).not.toBeNull();
    }
    // 첫 돌(천원)을 뺀 국면은 표가 다루지 않는다.
    const five = parseLine((fiveJson.rows as [string, number][])[0]![0]);
    expect(fourGrade([five[2]!, five[1]!, five[4]!, five[3]!])).toBeNull();
  });

  it("버그 국면(h8 i8 g10)에서 동떨어진 i11 을 «동등»으로 내지 않는다", () => {
    expect(balancedMoves(L("h8 i8 g10"))).toEqual([]);
  });

  it("진짜 동등 4수는 남는다(h8 i9 j10 → h10 · i10)", () => {
    const eq = balancedMoves(L("h8 i9 j10"));
    expect(eq.length).toBeGreaterThan(0);
    for (const p of eq) expect(fourGrade([...L("h8 i9 j10"), p])).toBe(0);
    const keys = eq.map((p) => keyOf([...L("h8 i9 j10"), p]));
    expect(keys).toContain(keyOf(L("h8 i9 j10 h10")));
  });
});

describe("표의 동등 줄기", () => {
  it("줄 위의 국면은 닿을 수 있는 가장 작은 |등급|, 표 밖은 null", () => {
    expect(tableBalance(L("h8 i9 j10 h10"))).toBe(0);
    expect(tableBalance(L("h8 a1"))).toBeNull();
    for (const [line, grade] of (fiveJson.rows as [string, number][]).slice(0, 50))
      expect(tableBalance(parseLine(line))).toBe(Math.abs(grade));
  });

  it("다음 수는 줄 위에 남는 수 중 가장 동등한 것들이다", () => {
    const t = tableMoves(L("h8 i9 j10"));
    expect(t.balance).toBe(0);
    for (const p of t.moves) expect(tableBalance([...L("h8 i9 j10"), p])).toBe(0);
    expect(tableMoves(L("h8")).moves.length).toBeGreaterThan(0);
  });
});

describe("초반 가드(자유 렌주 북 밖 1 ~ 8수)", () => {
  // 흑 h8, 백 차례. 가장 좋은 수는 동떨어진 칸이 아니고, 먼 칸 · 크게 잃는 칸이 섞인 후보.
  const one = [m(7, 7)];
  const cands: Candidate[] = [
    { move: m(8, 6), ev: -100, mate: null }, // 붙인 수(최선)
    { move: m(6, 6), ev: -220, mate: null }, // 붙인 수(손실 0.6)
    { move: m(4, 10), ev: -120, mate: null }, // 먼 수(거리 3)
    { move: m(9, 9), ev: -400, mate: null }, // 한 칸 띈 수지만 손실 1.5
    { move: m(1, 1), ev: -110, mate: null }, // 아주 먼 수
  ];

  it("Regan 잡음이 큰 단계도 2수를 흑 첫 돌에 붙인다(거리 2 · 먼 수는 안 된다)", async () => {
    const e = new FakeEngine(() => cands);
    for (let seed = 1; seed <= 200; seed++) {
      const d = await chooseMove({
        moves: one,
        bot: bot(),
        rng: seededRng(seed),
        engine: e,
        state: newBotGameState(),
      });
      expect(has([m(8, 6), m(6, 6)], d.move), JSON.stringify(d.move)).toBe(true);
    }
  });

  it("봇 값으로는 같아 보여도 두고 읽어 크게 지는 수는 고르지 않는다", async () => {
    // 4수 국면(h8 i9 h7 · 백 차례). 봇의 multipv 는 네 수를 거의 같게 보지만, 두고 읽으면 j7 · g8 은 1.2 · 1.5 로짓 진다
    // (2026-12-13 실측: h8 i9 h7 h6 i7 뒤의 j7 이 바로 이 꼴이었다).
    const three = L("h8 i9 h7");
    const own: Candidate[] = [
      { move: fromLabel("j7")!, ev: 0, mate: null },
      { move: fromLabel("g9")!, ev: -5, mate: null },
      { move: fromLabel("g8")!, ev: -10, mate: null },
      { move: fromLabel("i8")!, ev: -15, mate: null },
    ];
    const after: Record<string, number> = { j7: -240, g9: 0, g8: -300, i8: -40 }; // 백 쪽
    const e = new FakeEngine((stones) => {
      if (stones.length === 3) return own;
      const last = stones[3]!.move;
      const k = own.find((c) => c.move.x === last.x && c.move.y === last.y)!;
      const label = ["j7", "g9", "g8", "i8"][own.indexOf(k)]!;
      return [{ move: m(0, 0), ev: -after[label]!, mate: null }]; // 흑 쪽 응수 값
    });
    const seen = new Set<string>();
    for (let seed = 1; seed <= 100; seed++) {
      const d = await chooseMove({
        moves: three,
        bot: bot(),
        rng: seededRng(seed),
        engine: e,
        state: newBotGameState(),
      });
      seen.add(`${d.move.x},${d.move.y}`);
      expect(has(L("g9 i8"), d.move), JSON.stringify(d.move)).toBe(true);
      expect(d.value).not.toBeNull();
    }
    expect(seen.size).toBe(2); // 준최선(i8, 0.2 로짓)도 남는다
  });

  it("봇 탐색이 얕아 진짜 최선이 후보에서 빠져도 엔진 1순위를 읽어 넣는다", async () => {
    // h8 i9 h7 h9 g9 뒤(WASM 실측): 봇 후보 상위에 i7 이 없어 g7(0.6 로짓 손실)이 «최선»으로 통과했다.
    const five = L("h8 i9 h7 h9 g9");
    const own: Candidate[] = ["g7", "g8", "j8", "g10"].map((t, k) => ({
      move: fromLabel(t)!,
      ev: -k,
      mate: null,
    }));
    const after: Record<string, number> = { i7: 0, g7: -120, g8: -145, j8: -300, g10: -330 };
    const e = new FakeEngine((stones, opts) => {
      if (stones.length === 5)
        return opts.nbest === 1 && opts.nodes === OPENING_GUARD.nodes
          ? [{ move: fromLabel("i7")!, ev: 0, mate: null }]
          : own;
      const p = stones[5]!.move;
      const label = Object.keys(after).find((t) => {
        const q = fromLabel(t)!;
        return q.x === p.x && q.y === p.y;
      })!;
      return [{ move: m(0, 0), ev: -after[label]!, mate: null }];
    });
    for (let seed = 1; seed <= 50; seed++) {
      const d = await chooseMove({
        moves: five,
        bot: bot(),
        rng: seededRng(seed),
        engine: e,
        state: newBotGameState(),
      });
      expect(d.move).toEqual(fromLabel("i7"));
    }
  });

  it("문턱을 통과한 수는 더 깊게 한 번 더 읽어, 나쁜 쪽 값으로 다시 견준다", async () => {
    // h8 i9 h7 h9 g9 뒤(WASM 실측): g7 은 1.2만 노드에서 최선 i7 과 0.07 로짓 차이로 통과했지만 1.4 ~ 2.4만 노드에서는
    // 0.9 로짓을 잃는다.
    const five = L("h8 i9 h7 h9 g9");
    const own: Candidate[] = ["i7", "g7", "j8"].map((t, k) => ({
      move: fromLabel(t)!,
      ev: -k,
      mate: null,
    }));
    const shallow: Record<string, number> = { i7: -193, g7: -200, j8: -213 };
    const deep: Record<string, number> = { i7: -193, g7: -283, j8: -213 };
    const e = new FakeEngine((stones, opts) => {
      if (stones.length === 5) return opts.nbest === 1 ? [own[0]!] : own;
      const p = stones[5]!.move;
      const label = Object.keys(shallow).find((t) => {
        const q = fromLabel(t)!;
        return q.x === p.x && q.y === p.y;
      })!;
      const v = (opts.nodes === OPENING_GUARD.confirmNodes ? deep : shallow)[label]!;
      return [{ move: m(0, 0), ev: -v, mate: null }];
    });
    const seen = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const d = await chooseMove({
        moves: five,
        bot: bot(),
        rng: seededRng(seed),
        engine: e,
        state: newBotGameState(),
      });
      seen.add(`${d.move.x},${d.move.y}`);
      expect(has(L("i7 j8"), d.move), JSON.stringify(d.move)).toBe(true);
    }
    expect(seen.has(`${fromLabel("g7")!.x},${fromLabel("g7")!.y}`)).toBe(false);
  });

  it("백의 초반 수는 흑 돌에 붙이고, 거리 안 엔진 후보가 없으면 붙인 빈칸을 읽는다", async () => {
    expect(openingNear(L("h8"), fromLabel("g9")!)).toBe(true);
    expect(openingNear(L("h8"), fromLabel("f8")!)).toBe(false);
    expect(openingNear(L("h8 i9 h7"), fromLabel("j10")!)).toBe(false); // 백 돌에만 붙음
    expect(openingNear(L("h8 i9"), fromLabel("f8")!)).toBe(true); // 흑은 2칸까지
    const far: Candidate[] = [
      { move: m(4, 10), ev: 0, mate: null },
      { move: m(1, 1), ev: -10, mate: null },
    ];
    const e = new FakeEngine((stones) =>
      stones.length === 1 ? far : [{ move: m(0, 0), ev: 0, mate: null }],
    );
    const d = await chooseMove({
      moves: [m(7, 7)],
      bot: bot(),
      rng: seededRng(3),
      engine: e,
      state: newBotGameState(),
    });
    expect(openingNear([m(7, 7)], d.move)).toBe(true);
  });

  it("입문(L)도 2수는 흑 첫 돌에 붙인다", async () => {
    const e = new FakeEngine(() => []);
    for (const b of [bot({ tier: "L" }, { nodes: 1, nbest: 1, s: 0.6, c: 1 }), levelOf(1).bot]) {
      for (let seed = 1; seed <= 100; seed++) {
        for (const first of [m(7, 7), m(3, 3), m(12, 7)]) {
          const d = await chooseMove({
            moves: [first],
            bot: b,
            rng: seededRng(seed),
            engine: e,
            state: newBotGameState(),
          });
          expect(Math.max(Math.abs(d.move.x - first.x), Math.abs(d.move.y - first.y))).toBe(1);
        }
      }
    }
  });

  it("8수부터, 입문(L), 드문 수를 즐기는 북 봇(미로)은 가드 밖이다 — 2수의 붙임은 입문도 지킨다", () => {
    expect(openingGuardOn(bot(), 7)).toBe(true);
    expect(openingGuardOn(bot(), OPENING_GUARD.plies)).toBe(false);
    expect(openingGuardOn(bot({ tier: "L" }), 1)).toBe(false);
    expect(openingGuardOn(anyBot("miro")!, 1)).toBe(false);
    expect(openingGuardOn(anyBot("yeou")!, 1)).toBe(true);
    for (let lv = 8; lv <= 25; lv++) expect(openingGuardOn(levelOf(lv).bot, 1)).toBe(true);
    for (let lv = 1; lv <= 25; lv++) expect(secondMoveGuardOn(levelOf(lv).bot, 1)).toBe(true);
    expect(secondMoveGuardOn(bot({ tier: "L" }), 3)).toBe(false);
    expect(secondMoveGuardOn(anyBot("kongi")!, 1)).toBe(true);
    expect(secondMoveGuardOn(anyBot("miro")!, 1)).toBe(false);
  });

  it("초반 북 수가 엔진으로 크게 지면 버리고 엔진 선택으로 간다", async () => {
    // 어떤 북 수를 두든 상대가 메이트를 찾는다.
    const e = new FakeEngine((stones) =>
      stones.length === 1
        ? [{ move: m(8, 6), ev: 0, mate: null }]
        : [{ move: m(3, 3), ev: null, mate: 5 }],
    );
    const b = bot({ book: { from: "renjunet", depth: 6 } }, { s: 0.2 });
    const d = await chooseMove({
      moves: one,
      bot: b,
      rng: seededRng(4),
      engine: e,
      state: newBotGameState(),
    });
    expect(d.reason).toBe("select");
    expect(d.move).toEqual(m(8, 6));
  });
});

describe("타라구치-10 개시 · 5수 선택", () => {
  const engineOf = (cands: Candidate[]) => new FakeEngine(() => cands);

  it("2 · 3 · 4수는 표의 동등 줄기 위의 수를 먼저 둔다(엔진에 묻지 않는다)", async () => {
    const e = engineOf([{ move: m(6, 6), ev: 0, mate: null }]);
    for (const line of ["h8", "h8 i9", "h8 i9 j10"]) {
      const moves = L(line);
      const best = tableMoves(moves).balance;
      for (let seed = 1; seed <= 5; seed++) {
        const p = await botZoneMove({ bot: bot(), engine: e, moves, rng: seededRng(seed) });
        expect(inZone(p, moves.length + 1)).toBe(true);
        expect(tableBalance([...moves, p])).toBe(best);
      }
    }
    expect(e.searches).toBe(0);
  });

  it("상대가 표에서 벗어나면 영역 안에서 |값|이 0 에 가장 가까운 수를 둔다", async () => {
    const off = [m(7, 7), m(6, 6), m(5, 9), m(10, 4)]; // 백이 표 밖 4수를 두었다(흑 5수 차례)
    expect(tableMoves(off).moves).toEqual([]);
    const cands: Candidate[] = [
      { move: m(8, 8), ev: 400, mate: null },
      { move: m(9, 6), ev: -40, mate: null },
      { move: m(7, 9), ev: 150, mate: null },
    ];
    for (let seed = 1; seed <= 20; seed++) {
      const p = await botZoneMove({
        bot: bot(),
        engine: engineOf(cands),
        moves: off,
        rng: seededRng(seed),
      });
      expect(p).toEqual(m(9, 6));
    }
    // 입문은 약한 잡음 — 그래도 동등한 수를 가장 자주 둔다.
    const seen = new Map<string, number>();
    for (let seed = 1; seed <= 200; seed++) {
      const p = await botZoneMove({
        bot: bot({ tier: "L" }, { s: 2, c: 1 }),
        engine: engineOf(cands),
        moves: off,
        rng: seededRng(seed),
      });
      seen.set(`${p.x},${p.y}`, (seen.get(`${p.x},${p.y}`) ?? 0) + 1);
    }
    expect(seen.get("9,6")!).toBeGreaterThan(Math.max(seen.get("8,8") ?? 0, seen.get("7,9") ?? 0));
  });

  it("5수 뒤 유불리가 크게 벌어지면 낮은 봇도 유리한 색을 고른다(교환)", async () => {
    const plus = (fiveJson.rows as [string, number][]).find(([, g]) => g === 5)![0];
    const minus = (fiveJson.rows as [string, number][]).find(([, g]) => g <= -4)![0];
    const low = bot({ target: 1000 });
    let swapPlus = 0;
    let swapMinus = 0;
    const e = engineOf([]);
    for (let seed = 1; seed <= 200; seed++) {
      if (await botWantsSwap({ bot: low, engine: e, moves: parseLine(plus), rng: seededRng(seed) }))
        swapPlus++;
      if (
        await botWantsSwap({ bot: low, engine: e, moves: parseLine(minus), rng: seededRng(seed) })
      )
        swapMinus++;
    }
    expect(e.searches).toBe(0); // 표 값을 먼저
    expect(swapPlus).toBeGreaterThan(185);
    expect(swapMinus).toBeLessThan(15);
    // 표 밖이면 엔진 값으로 — 문턱을 넘으면 같다.
    const off = [m(7, 7), m(6, 6), m(5, 9), m(9, 9), m(8, 4)];
    expect(fiveGrade(off)).toBeNull();
    const lost = engineOf([{ move: m(3, 3), ev: -(CLEAR_GAIN + 0.2) * 200, mate: null }]);
    let n = 0;
    for (let seed = 1; seed <= 200; seed++)
      if (await botWantsSwap({ bot: low, engine: lost, moves: off, rng: seededRng(seed) })) n++;
    expect(n).toBeGreaterThan(185);
  });

  it("10개 중 고르기: 백이 크게 유리한 후보는 꼭 고르고, 크게 나쁜 후보는 고르지 않는다", async () => {
    const four = [m(7, 7), m(6, 6), m(5, 9), m(9, 9)];
    const offers = [m(8, 4), m(4, 8), m(10, 10), m(3, 3)];
    // 엔진 값(백 쪽): 8,4 는 백 대승, 3,3 은 백 대패, 나머지 비슷.
    const val = new Map([
      ["8,4", 2000],
      ["4,8", 40],
      ["10,10", 0],
      ["3,3", -900],
    ]);
    const e = new FakeEngine((stones) => {
      const p = stones[stones.length - 1]!.move;
      return [{ move: m(0, 0), ev: val.get(`${p.x},${p.y}`)!, mate: null }];
    });
    for (let seed = 1; seed <= 50; seed++)
      expect(
        await botPick({ bot: bot({ target: 900 }), engine: e, four, offers, rng: seededRng(seed) }),
      ).toEqual(m(8, 4));
    val.set("8,4", 60);
    for (let seed = 1; seed <= 200; seed++) {
      const p = await botPick({
        bot: bot({ target: 900 }),
        engine: e,
        four,
        offers,
        rng: seededRng(seed),
      });
      expect(p).not.toEqual(m(3, 3));
    }
  });

  it("표 등급은 흑 쪽 값으로 읽힌다", () => {
    expect(GRADE_EV[5]).toBe(0);
    expect(GRADE_EV[10]! / 200).toBeGreaterThan(CLEAR_GAIN);
  });
});
