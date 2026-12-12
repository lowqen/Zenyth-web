import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import fiveJson from "../../../content/bots/five-table.json";
import josekiJson from "../../../content/bots/joseki-book.json";
import offersJson from "../../../content/bots/t10-offers.json";
import { fromLabel, type Move } from "../model/move";
import { keyOf, tf } from "../model/pos-key";
import { bookMove, josekiNext } from "./book";
import { NO_LAPSE, botIssues, type BotDefinition } from "./definition";
import type { BotPlacement, EnginePort } from "./engine-port";
import { balancedMoves, fifthOptions, fiveGrade, fourGrade } from "./five-table";
import { fiveRowsFrom, josekiLinesFrom, parseLine } from "./opening-data";
import { GRADE_EV, OFFER_S, offerPool, pickOffers } from "./opening-bot";
import { chooseMove, newBotGameState } from "./policy";
import { ROSTER } from "./roster";
import { seededRng } from "./rng";
import { T10_OFFER, offerAllowed } from "./taraguchi";
import type { Candidate } from "./values";
import { LOSS_PLY_EV, SHORT_LOSS, guardLosses, valuesWithVision } from "./vision";

/** B4 마감(docs/봇-대국-설계.md §8 «B4 마감»): 패배 가드 · 5수 표 · 정석 북 · 타라구치 10개 제시. */

const m = (x: number, y: number): Move => ({ x, y });
const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");

function bot(over: Partial<BotDefinition> = {}, skill: Partial<BotDefinition["skill"]> = {}) {
  const b: BotDefinition = {
    id: "close-test",
    version: 1,
    name: { ko: "시험", en: "Test" },
    category: "engine",
    tier: "M",
    color: "#336699",
    target: 2000,
    rating: null,
    ratingCi: null,
    skill: {
      theta: 0,
      nodes: 2000,
      nbest: 8,
      s: 1,
      c: 1.5,
      vcfVision: 11,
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

class FakeEngine implements EnginePort {
  searches = 0;
  constructor(private answer: (stones: readonly BotPlacement[]) => Candidate[]) {}
  search(stones: readonly BotPlacement[]) {
    this.searches++;
    const candidates = this.answer(stones);
    return Promise.resolve({ candidates, best: candidates[0]?.move ?? null });
  }
  forbidden() {
    return Promise.resolve([] as Move[]);
  }
}

/** 위협 없는 중반 국면(여섯 수, 흩어진 돌). */
/** 중반(8수, 초반 가드 밖). */
const MID = [m(7, 7), m(8, 6), m(5, 9), m(10, 3), m(3, 11), m(12, 1), m(14, 14), m(14, 0)];
const loss = (x: number, mate: number): Candidate => ({ move: m(x, 13), ev: null, mate });
const plain = (x: number, ev: number): Candidate => ({ move: m(x, 13), ev, mate: null });

async function picks(b: BotDefinition, cands: Candidate[], n = 200): Promise<Map<number, number>> {
  const engine = new FakeEngine(() => cands);
  const out = new Map<number, number>();
  for (let seed = 1; seed <= n; seed++) {
    const d = await chooseMove({
      moves: MID,
      bot: b,
      rng: seededRng(seed),
      engine,
      state: newBotGameState(),
    });
    out.set(d.move.x, (out.get(d.move.x) ?? 0) + 1);
  }
  return out;
}

describe("패배 가드", () => {
  it("모든 후보가 지면 오래 버티는 수가 한 수당 로짓 2 씩 좋다", () => {
    const c = [loss(0, -18), loss(1, -12), loss(2, -4)];
    const g = guardLosses(c, valuesWithVision(c, 11), 11);
    expect(g.banned).toEqual([false, false, false]);
    expect(g.values[0]! - g.values[2]!).toBe(14 * LOSS_PLY_EV);
  });

  it("안전한 수가 있으면 본 패배는 고르지 않고, 3수 안의 패배는 시야가 짧아도 본다", () => {
    const c = [plain(0, -300), loss(1, -4), loss(2, -40)];
    expect(guardLosses(c, valuesWithVision(c, 1), 1).banned).toEqual([false, true, false]);
    expect(SHORT_LOSS).toBe(3);
    // 시야 1 이면 `-M4`(공격 2수)는 가드가 없을 때 «안 보이는» 패배다.
    expect(valuesWithVision(c, 1)[1]).toBeGreaterThan(-1000);
  });

  it("진 판(-M18 · -M12 · -M4)에서 가드가 있으면 늘 가장 오래 버틴다 — 없으면 자살 4 가 나온다", async () => {
    const c = [loss(0, -18), loss(1, -12), loss(2, -4)];
    const on = await picks(bot({}, { lossGuard: true }), c);
    expect(on.get(0)).toBe(200);
    const off = await picks(bot(), c);
    expect(off.get(2) ?? 0).toBeGreaterThan(20);
  });

  it("시야가 짧은 봇(1500 대)도 안전한 수를 두고 짧은 패배를 고르지 않는다", async () => {
    const c = [plain(0, -60), plain(1, -150), loss(2, -6), loss(3, -8)];
    const on = await picks(bot({}, { lossGuard: true, vcfVision: 3, s: 2.5 }), c);
    // -M6(공격 3수)은 고르지 않는다. -M8(공격 4수)은 시야 3 밖이라 여전히 «모르는» 수 — 긴 수순에는 걸린다.
    expect(on.get(2) ?? 0).toBe(0);
    expect(on.get(3) ?? 0).toBeGreaterThan(0);
  });

  it("명단에서는 사람 1500 이상의 봇만 켠다", () => {
    for (const b of ROSTER) expect(b.skill.lossGuard === true, b.id).toBe(b.target >= 1500);
    expect(botIssues(bot({}, { lossGuard: "yes" as unknown as boolean }))).toContain(
      "skill.lossGuard: 참 · 거짓이에요",
    );
  });
});

describe("5수 유불리 표", () => {
  it("원본(opening_evals.txt)과 같다", () => {
    expect(fiveRowsFrom(read("../opening/data/opening_evals.txt"))).toEqual(fiveJson.rows);
  });

  it("대칭으로 돌려도 같은 등급이고, 4수 등급은 실린 5수 중 흑에게 가장 좋은 것이다", () => {
    const [line, grade] = fiveJson.rows[0] as [string, number];
    const five = parseLine(line);
    expect(fiveGrade(five)).toBe(grade);
    expect(fiveGrade(five.map((p) => tf(5, 15, p)))).toBe(grade);
    const four = five.slice(0, 4);
    const opts = fifthOptions(four);
    expect(opts.length).toBeGreaterThan(1);
    expect(fourGrade(four)).toBe(Math.max(...opts.map((o) => o.grade)));
  });

  it("봇이 5수를 둘 차례면 표에서 정확히 동등(0)인 수를 둔다 — 입문 봇은 쓰지 않는다", async () => {
    const four = ["h8", "h9", "f10", "f9"].map((t) => fromLabel(t)!);
    const eq = balancedMoves(four);
    expect(eq.length).toBeGreaterThan(0);
    for (const p of eq) expect(fiveGrade([...four, p])).toBe(0);
    const engine = new FakeEngine(() => [plain(0, 50)]);
    for (let seed = 1; seed <= 10; seed++) {
      const d = await chooseMove({
        moves: four,
        bot: bot(),
        rng: seededRng(seed),
        engine,
        state: newBotGameState(),
      });
      expect(d.reason).toBe("book");
      expect(fiveGrade([...four, d.move])).toBe(0);
    }
    expect(engine.searches).toBe(0);
    const l = await chooseMove({
      moves: four,
      bot: bot({ tier: "L" }),
      rng: seededRng(1),
      engine,
      state: newBotGameState(),
    });
    expect(l.reason).not.toBe("book");
  });

  it("4수(백)는 흑의 가장 좋은 5수가 동등인 자리를 고른다", () => {
    const three = ["h8", "h9", "f10"].map((t) => fromLabel(t)!);
    for (const p of balancedMoves(three)) expect(fourGrade([...three, p])).toBe(0);
  });
});

describe("공식 정석 북", () => {
  it("배포 커리큘럼과 같다", () => {
    expect(josekiLinesFrom(JSON.parse(read("../../../public/joseki/curriculum.json")))).toEqual(
      josekiJson.lines,
    );
  });

  it("대칭으로 돌린 수순에서도 다음 정석 수를 판 위로 되돌린다", () => {
    const line = josekiJson.lines.find((l) => l.length >= 5)!.map((k) => m(k % 15, (k / 15) | 0));
    for (const t of [0, 3, 5]) {
      const moves = line.slice(0, 4).map((p) => tf(t, 15, p));
      const next = josekiNext(moves);
      expect(next.some((p) => keyOf([...moves, p]) === keyOf(line.slice(0, 5)))).toBe(true);
    }
  });

  it("`joseki` 가 1 이면 정석 수를 두고, 없으면 사람 기보 나무 그대로다(난수도 쓰지 않는다)", () => {
    const line = josekiJson.lines.find((l) => l.length >= 5)!.map((k) => m(k % 15, (k / 15) | 0));
    const moves = line.slice(0, 3);
    const on = bookMove({
      book: { from: "renjunet", depth: 10, joseki: 1 },
      rating: 2000,
      moves,
      rng: seededRng(3),
    });
    expect(on?.joseki).toBe(true);
    expect(josekiNext(moves).some((p) => p.x === on!.move.x && p.y === on!.move.y)).toBe(true);
    const a = bookMove({
      book: { from: "renjunet", depth: 10 },
      rating: 2000,
      moves,
      rng: seededRng(3),
    });
    const b = bookMove({
      book: { from: "renjunet", depth: 10, joseki: 0 },
      rating: 2000,
      moves,
      rng: seededRng(3),
    });
    expect(a).toEqual(b);
  });
});

describe("타라구치-10 후보 10개", () => {
  const four = ["h8", "h9", "f10", "f9"].map((t) => fromLabel(t)!);

  it("바탕은 5수 표를 먼저(등급 순) 쓰고, 엔진 · 모양 점수로 채운다", async () => {
    const engine = new FakeEngine(() => [plain(0, 999)].map((c) => ({ ...c, move: m(2, 2) })));
    const pool = await offerPool(engine, four);
    const table = pool.filter((p) => p.table);
    expect(table.length).toBeGreaterThan(0);
    expect(pool.findIndex((p) => !p.table)).toBe(table.length);
    for (let i = 1; i < table.length; i++)
      expect(table[i - 1]!.value).toBeGreaterThanOrEqual(table[i]!.value);
    expect(table[0]!.value).toBe(GRADE_EV[5 + Math.max(...fifthOptions(four).map((o) => o.grade))]);
    expect(pool.length).toBeGreaterThanOrEqual(T10_OFFER);
  });

  it("10개는 서로 대칭이 아니고, s 는 사람의 10개에 맞춘 값이다", async () => {
    const pool = await offerPool(new FakeEngine(() => []), four);
    const out = pickOffers(pool, OFFER_S[2]!, seededRng(9));
    expect(out).toHaveLength(T10_OFFER);
    for (let i = 0; i < out.length; i++)
      expect(offerAllowed(four, out.slice(0, i), out[i]!)).toBe(true);
    const bands = (offersJson as unknown as { bands: { s: number }[] }).bands;
    expect(OFFER_S).toEqual(bands.map((b) => b.s));
    for (const s of OFFER_S) expect(s).toBeGreaterThan(0);
  });
});
