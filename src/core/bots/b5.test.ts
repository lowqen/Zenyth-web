import { describe, expect, it } from "vitest";
import colorJson from "../../../content/bots/color-advantage.json";
import {
  ADAPT,
  ADAPTIVE,
  adaptStep,
  driftOf,
  adaptiveValue,
  adaptiveDefinition,
  adaptiveIssues,
  newAdaptState,
  nearestLevel,
  nextRemembered,
  startLevel,
} from "./adaptive";
import type { EnginePort } from "./engine-port";
import { ENGINE_LEVELS, levelOf, ratingOf, shownRating } from "./levels";
import {
  CONFIRM,
  blackAdvantage,
  calibrated,
  dayOf,
  estimate,
  exclusionOf,
  recommend,
  samePrefix,
  weighGames,
  whrFit,
  type BotInfo,
  type MyGame,
} from "./my-rating";
import {
  REFERENCE_LEVELS,
  REFERENCE_OPENINGS,
  parseReferenceExport,
  referenceRound,
} from "./reference";
import { RATED_BOTS, botInfo } from "./roster";
import { EV_SCALE } from "./values";

const DAY = 86_400_000;
const SHA = "sha";
const bot = (id: string, rating: number, family = id): BotInfo => ({
  id,
  version: 1,
  rating,
  ci95: 60,
  family,
});
const BOTS = [bot("a", 1700), bot("b", 1800), bot("c", 1900), bot("d", 2000), bot("e", 2100)];
const lookup = (id: string) => BOTS.find((b) => b.id === id);

/** `color-advantage.json` 에서 그 레이팅대의 `use`. */
const useOf = (kind: "free" | "swapFirst" | "t10", rating: number): number => {
  const bands = (
    colorJson as unknown as Record<string, { bands: { from: number; to: number; use: number }[] }>
  )[kind]!.bands;
  return (bands.find((b) => rating >= b.from && rating < b.to) ?? bands.at(-1)!).use;
};

function game(over: Partial<MyGame> & { botId: string; score: number }, i = 0): MyGame {
  return {
    date: Date.UTC(2026, 5, 1) + i * DAY,
    botVersion: 1,
    engineSha: SHA,
    rule: "taraguchi10",
    opening: null,
    humanColor: i % 2 ? "white" : "black",
    mode: "challenge",
    hints: 0,
    undos: 0,
    moves: [i],
    ...over,
  };
}

describe("내 렌주 레이팅 — WHR", () => {
  it("1900 상대 반반이면 1900, 이기면 위 · 지면 아래", () => {
    const even = whrFit(
      weighGames(
        // 흑백 이점이 0 인 균형 개시(기준 대국)로: 모두 흑이라 타라구치-10 이면 P4 의 흑 이점만큼 내려간다.
        Array.from({ length: 10 }, (_, i) =>
          game({ botId: "c", score: i % 2, rule: "renju", opening: "balanced" }, 0),
        ),
        lookup,
        SHA,
      ).counted,
    );
    expect(even).toHaveLength(1);
    // 같은 봇과 거듭 둔 판은 무게가 줄어 앞의 패가 조금 더 무겁다.
    expect(Math.abs(even[0]!.rating - 1900)).toBeLessThan(20);
    const win = estimate(
      Array.from({ length: 10 }, (_, i) => game({ botId: "c", score: i < 7 ? 1 : 0 }, i)),
      lookup,
      SHA,
      Date.UTC(2026, 6, 1),
    )!;
    expect(win.rating).toBeGreaterThan(1900);
    const lose = estimate(
      Array.from({ length: 10 }, (_, i) => game({ botId: "c", score: i < 3 ? 1 : 0 }, i)),
      lookup,
      SHA,
      Date.UTC(2026, 6, 1),
    )!;
    expect(lose.rating).toBeLessThan(1900);
  });

  it("하루 한 판, 위너 과정: 날마다 값이 있고 최근 판을 따라간다", () => {
    const rows = [
      ...Array.from({ length: 30 }, (_, i) => game({ botId: "a", score: i % 2 }, i)),
      ...Array.from({ length: 30 }, (_, i) => game({ botId: "e", score: i % 2 }, 200 + i)),
    ];
    const days = whrFit(weighGames(rows, lookup, SHA).counted);
    expect(days).toHaveLength(60);
    expect(days[0]!.rating).toBeLessThan(days.at(-1)!.rating);
    expect(days.at(-1)!.rating - days[0]!.rating).toBeGreaterThan(40);
    for (const d of days) expect(d.sd).toBeGreaterThan(0);
  });

  it("오래 안 두면 오늘의 범위가 넓어진다", () => {
    const rows = Array.from({ length: 20 }, (_, i) =>
      game({ botId: BOTS[i % 5]!.id, score: i % 2 }, i),
    );
    const soon = estimate(rows, lookup, SHA, Date.UTC(2026, 5, 22))!;
    const late = estimate(rows, lookup, SHA, Date.UTC(2027, 5, 22))!;
    expect(late.parts.games).toBeGreaterThan(soon.parts.games + 20);
    expect(late.rating).toBeCloseTo(soon.rating, 6);
  });
});

describe("내 렌주 레이팅 — 넣는 판과 무게", () => {
  it("도움 · 사용자 정의 · 적응형 · 판본 · 엔진이 다르면 뺀다", () => {
    const b = lookup("c")!;
    expect(exclusionOf(game({ botId: "c", score: 1 }), b, SHA)).toBeNull();
    expect(exclusionOf(game({ botId: "c", score: 1, mode: "friendly" }), b, SHA)).toBeNull();
    expect(exclusionOf(game({ botId: "c", score: 1, hints: 1, mode: "friendly" }), b, SHA)).toBe(
      "help",
    );
    expect(exclusionOf(game({ botId: "c", score: 1, mode: "custom" }), b, SHA)).toBe("custom");
    // 블라인드 변형(B6): 보인 수가 0 이어도(모두 숨김) 뺀다.
    expect(exclusionOf(game({ botId: "c", score: 1, blind: 4 }), b, SHA)).toBe("blind");
    expect(exclusionOf(game({ botId: "c", score: 1, blind: 0 }), b, SHA)).toBe("blind");
    expect(exclusionOf(game({ botId: "c", score: 1, botVersion: 2 }), b, SHA)).toBe("version");
    expect(exclusionOf(game({ botId: "c", score: 1, engineSha: "x" }), b, SHA)).toBe("engine");
    expect(exclusionOf(game({ botId: "z", score: 1 }), undefined, SHA)).toBe("unknownBot");
    // 끝난 뒤 무르고 이어 둔 끝 · 뺀 RIF 개시의 옛 판.
    expect(exclusionOf(game({ botId: "c", score: 1, continued: true }), b, SHA)).toBe("continued");
    expect(exclusionOf(game({ botId: "c", score: 1, rule: "renju", opening: "rif" }), b, SHA)).toBe(
      "retired",
    );
    expect(exclusionOf(game({ botId: "saessak", score: 1 }), botInfo("saessak"), SHA)).toBe(
      "adaptive",
    );
  });

  it("같은 봇은 갈수록 덜 세고, 같은 수순 되풀이는 크게 줄인다", () => {
    const moves = Array.from({ length: 20 }, (_, k) => k);
    const rows = Array.from({ length: 9 }, (_, i) => game({ botId: "c", score: 1, moves }, i));
    const { counted } = weighGames(rows, lookup, SHA);
    expect(counted[0]!.weight).toBe(1);
    expect(counted[0]!.repeat).toBe(false);
    expect(counted[1]!.repeat).toBe(true);
    expect(counted[1]!.weight).toBeCloseTo((1 / (1 + 1 / 8)) * 0.2, 9);
    const fresh = weighGames(
      Array.from({ length: 9 }, (_, i) => game({ botId: "c", score: 1 }, i)),
      lookup,
      SHA,
    ).counted;
    expect(fresh[8]!.weight).toBeCloseTo(0.5, 9);
  });

  it("되풀이: 짧게 끝난 판은 짧은 쪽 전체(9수 이상), 여덟 대칭도 같은 수순이다", () => {
    const k = (x: number, y: number) => y * 15 + x;
    // 9수 만에 끝난 같은 함정.
    const trap = [k(7, 7), k(8, 8), k(6, 6), k(8, 6), k(8, 7), k(6, 8), k(9, 7), k(6, 7), k(10, 7)];
    const short = weighGames(
      [0, 1].map((i) => game({ botId: "c", score: 1, moves: trap }, i)),
      lookup,
      SHA,
    ).counted;
    expect(short[1]!.repeat).toBe(true);
    // 좌우로 뒤집은 같은 수순.
    const mirror = trap.map((v) => Math.floor(v / 15) * 15 + 14 - (v % 15));
    expect(samePrefix(trap, mirror)).toBe(true);
    // 8수뿐이면 우연히 같을 수 있어 보지 않는다.
    expect(samePrefix(trap.slice(0, 8), trap.slice(0, 8))).toBe(false);
    // 다른 판의 앞 9수가 같으면 되풀이(긴 판이 그 함정을 지나갔다).
    expect(samePrefix(trap, [...trap, k(0, 0), k(1, 1)])).toBe(true);
    expect(samePrefix(trap, [...trap.slice(0, 8), k(0, 0)])).toBe(false);
  });

  it("하루는 이 기기의 달력 날짜로 끊는다", () => {
    const at = new Date(2026, 11, 13, 23, 30).getTime();
    expect(dayOf(at)).toBe(dayOf(new Date(2026, 11, 13, 0, 5).getTime()));
    expect(dayOf(at) + 1).toBe(dayOf(new Date(2026, 11, 14, 0, 5).getTime()));
    expect(new Date(dayOf(at) * DAY).toISOString().slice(0, 10)).toBe("2026-12-13");
  });

  it("같은 계열의 다른 봇과 둔 판도 반만큼 줄인다", () => {
    const fam = [bot("x", 1900, "intro"), bot("y", 1900, "intro")];
    const look = (id: string) => fam.find((b) => b.id === id);
    const rows = Array.from({ length: 16 }, (_, i) => game({ botId: "x", score: 1 }, i));
    rows.push(game({ botId: "y", score: 1 }, 20));
    expect(weighGames(rows, look, SHA).counted.at(-1)!.weight).toBeCloseTo(1 / 2, 9);
  });

  it("흑백 이점: 규칙 · 개시마다 color-advantage.json 의 use, 기준 대국(균형)은 0", () => {
    const H2 = [1 * 15 + 7];
    const CENTER = [7 * 15 + 7];
    expect(blackAdvantage({ rule: "taraguchi10", opening: null, moves: CENTER }, 2200)).toBe(
      useOf("t10", 2200),
    );
    expect(blackAdvantage({ rule: "renju", opening: "balanced", moves: CENTER }, 2200)).toBe(0);
    expect(blackAdvantage({ rule: "renju", opening: "none", moves: CENTER }, 2200)).toBe(
      useOf("free", 2200),
    );
    expect(blackAdvantage({ rule: "renju", opening: "none", moves: CENTER }, 1700)).toBe(
      useOf("free", 1700),
    );
    expect(blackAdvantage({ rule: "renju", opening: "swapFirst", moves: H2 }, 1700)).toBe(
      useOf("swapFirst", 1700),
    );
    expect(blackAdvantage({ rule: "taraguchi10", opening: null, moves: CENTER }, 1700)).toBe(
      useOf("t10", 1700),
    );
    // 첫 수 이후 교환에서 사람이 안쪽에 둔 첫 수(봇이 교환한 판)는 자유 렌주 값이다.
    expect(blackAdvantage({ rule: "renju", opening: "swapFirst", moves: CENTER }, 2500)).toBe(
      useOf("free", 2500),
    );
    expect(blackAdvantage({ rule: "renju", opening: "swapFirst", moves: H2 }, 2500)).toBe(
      useOf("swapFirst", 2500),
    );
    expect(blackAdvantage({ rule: "renju", opening: "swapFirst", moves: [3 * 15 + 2] }, 2500)).toBe(
      useOf("swapFirst", 2500),
    );
    const rows = [
      game({ botId: "c", score: 1, rule: "renju", opening: "none", humanColor: "black" }),
      game({ botId: "c", score: 1, rule: "renju", opening: "none", humanColor: "white" }, 1),
    ];
    const [b, w] = weighGames(rows, lookup, SHA).counted;
    expect(b!.advantage).toBe(useOf("free", 1900));
    expect(w!.advantage).toBe(-useOf("free", 1900));
  });
});

describe("내 렌주 레이팅 — 확정 · 추천", () => {
  it("판이 적거나 봇이 한 가지면 추정 중", () => {
    const one = estimate(
      Array.from({ length: 40 }, (_, i) => game({ botId: "c", score: i % 2 }, i)),
      lookup,
      SHA,
      Date.UTC(2026, 9, 1),
    )!;
    expect(one.confirmed).toBe(false);
    expect(one.distinctBots).toBe(1);
    expect(one.needMore).toBeGreaterThanOrEqual(CONFIRM.distinctBots - 1);
  });

  it("다섯 봇과 흑백 고르게 많이 두면 숫자가 나온다", () => {
    // 2026-12-18 확정은 내 몫(판수 · 봇)만 봐요(척도 몫은 판으로 줄지 않아요). 하루 한 판씩 60판이면 돼요.
    const t0 = Date.UTC(2026, 9, 1);
    const rows = Array.from({ length: 60 }, (_, i) => ({
      ...game({ botId: BOTS[i % 5]!.id, score: (i * 7) % 3 === 0 ? 0 : i % 2 }, i),
      date: t0 + i * DAY,
    }));
    const e = estimate(rows, lookup, SHA, t0 + 60 * DAY)!;
    expect(e.confirmed).toBe(true);
    expect(e.needMore).toBe(0);
    expect(e.own95).toBeLessThanOrEqual(e.ownLimit);
    expect(e.ownLimit).toBeGreaterThanOrEqual(CONFIRM.ownMin);
    expect(e.ownLimit).toBeLessThanOrEqual(CONFIRM.ownMax);
    expect(e.ci95).toBeGreaterThan(e.parts.scale);
  });

  it("추천은 반반에 가깝고 덜 둔 봇부터", () => {
    const r = recommend(1900, BOTS, [], 2);
    expect(r[0]!.id).toBe("c");
    const counted = weighGames(
      Array.from({ length: 20 }, (_, i) => game({ botId: "c", score: 1 }, i)),
      lookup,
      SHA,
    ).counted;
    expect(recommend(1900, BOTS, counted, 1)[0]!.id).not.toBe("c");
  });

  it("앱의 봇 값: 엔진 단계 · 명단은 레이팅이 있고, 적응형은 빠진다", () => {
    expect(RATED_BOTS).toHaveLength(ENGINE_LEVELS.length + 31);
    for (const b of RATED_BOTS) {
      expect(b.rating).toBeGreaterThan(0);
      expect(b.ci95).toBeGreaterThan(0);
    }
    expect(botInfo("engine-14")?.family).toBe("engine:14");
    expect(botInfo("kongi")?.family).toBe("intro");
    for (const a of ADAPTIVE) expect(botInfo(a.id)?.adaptive).toBe(true);
  });

  it("교정이 없으면 표시 레이팅은 그대로다", () => {
    expect(calibrated(1834)).toBe(1834);
    for (const l of ENGINE_LEVELS) expect(shownRating(l.bot)).toBe(ratingOf(l.bot));
  });
});

describe("적응형 봇", () => {
  it("정의: 다섯, 범위가 단계 안, 문구에 대시 없음 · 영어에 한글 없음", () => {
    expect(ADAPTIVE).toHaveLength(5);
    for (const a of ADAPTIVE) {
      expect(adaptiveIssues(a)).toEqual([]);
      const lines = [a.blurb, ...Object.values(a.lines).flat()];
      for (const l of lines) {
        expect(l.ko + l.en).not.toMatch(/[-—–]/);
        expect(l.en).not.toMatch(/[가-힣]/);
      }
    }
  });

  it("엔진 단계: 크게 이기면 느슨하게, 지면 세게, 틈과 범위를 지킨다", () => {
    const b = ADAPTIVE.find((x) => x.id === "meari")!;
    let st = newAdaptState(14);
    const step = (ply: number, logit: number) =>
      (st = adaptStep(b, st, { ply, value: logit * EV_SCALE }));
    step(10, -2);
    expect(st.level).toBe(15);
    step(11, -2); // 틈 2 수 안
    expect(st.level).toBe(15);
    step(12, -2);
    step(14, -2);
    step(16, -2);
    expect(st.level).toBe(14 + ADAPT.maxDrift);
    step(18, 3);
    expect(st.level).toBe(16);
    step(20, 0.5);
    expect(st.level).toBe(16);
    expect(st.path).toHaveLength(7);
  });

  it("엔진 단계: 범위 끝에서 시작하면 위아래 모두 그만큼만 옮긴다", () => {
    const b = ADAPTIVE.find((x) => x.id === "meari")!;
    expect(driftOf(b, 17)).toBe(0);
    expect(driftOf(b, 16)).toBe(1);
    expect(driftOf(b, 14)).toBe(ADAPT.maxDrift);
    let st = newAdaptState(17);
    st = adaptStep(b, st, { ply: 10, value: 3 * EV_SCALE });
    expect(st.level).toBe(17);
    st = newAdaptState(16);
    st = adaptStep(b, st, { ply: 10, value: 3 * EV_SCALE });
    st = adaptStep(b, st, { ply: 12, value: 3 * EV_SCALE });
    expect(st.level).toBe(15);
    const def = adaptiveDefinition(b, st.level);
    expect(def.skill).toEqual(levelOf(st.level).bot.skill);
    expect(def.id).toBe("meari");
    expect(def.category).toBe("adaptive");
  });

  it("모의 시험 규칙: 문턱을 낮추면 일찍, overshoot 만큼 범위 밖까지(엔진 단계 안) 옮긴다", () => {
    const b = ADAPTIVE.find((x) => x.id === "meari")!;
    const rules = { ...ADAPT, swing: 0.5, overshoot: 1 };
    expect(ADAPT.overshoot).toBe(0);
    expect(driftOf(b, 17, rules)).toBe(1);
    let st = newAdaptState(17);
    st = adaptStep(b, st, { ply: 10, value: -0.7 * EV_SCALE }, rules);
    expect(st.level).toBe(18);
    st = adaptStep(b, st, { ply: 12, value: -3 * EV_SCALE }, rules);
    expect(st.level).toBe(18);
    st = newAdaptState(17);
    st = adaptStep(b, st, { ply: 10, value: -0.7 * EV_SCALE });
    expect(st.level).toBe(17);
    const top = ADAPTIVE.find((x) => x.id === "geoul")!;
    expect(driftOf(top, 25, rules)).toBe(0);
  });

  it("모양 점수 단계: 둔 뒤 국면을 엔진에 짧게 물어 판세를 읽는다(지고 있으면 세게)", async () => {
    const b = ADAPTIVE[0]!;
    const asked: { nodes: number; nbest: number }[] = [];
    const engine: EnginePort = {
      async search(_stones, opts) {
        asked.push(opts);
        // 상대 응수 +400: 봇 쪽 −2 로짓.
        return { candidates: [{ move: { x: 0, y: 0 }, ev: 400, mate: null }], best: null };
      },
      forbidden: async () => [],
    };
    const v = await adaptiveValue(3, { value: 9999, reason: "select" }, [{ x: 7, y: 7 }], engine);
    expect(v).toBe(-400);
    expect(asked).toEqual([{ nodes: ADAPT.evalNodes, nbest: 1 }]);
    expect(await adaptiveValue(16, { value: 123, reason: "select" }, [], engine)).toBe(123);
    let st = newAdaptState(3);
    st = adaptStep(b, st, { ply: 8, value: v });
    expect(st.level).toBe(4);
  });

  it("시작 단계: 추정 근처, 없으면 지난 판, 그것도 없으면 가운데", () => {
    const b = ADAPTIVE.find((x) => x.id === "meari")!;
    expect(startLevel(b, 1810, null)).toBe(nearestLevel(b, 1810));
    expect(ratingOf(levelOf(startLevel(b, 1810, null)).bot)).toBeCloseTo(1815, -2);
    expect(startLevel(b, 9999, null)).toBe(b.levels[1]);
    expect(startLevel(b, null, 3)).toBe(b.levels[0]);
    expect(startLevel(b, null, null)).toBe(14);
    const at = (start: number, level: number) => ({ start, level });
    expect(nextRemembered(b, at(14, 14), 1)).toBe(15);
    expect(nextRemembered(b, at(14, 14), 0)).toBe(13);
    expect(nextRemembered(b, at(b.levels[1], b.levels[1]), 1)).toBe(b.levels[1]);
    // 시작 14 에서 판 안에서 11 까지 내려갔다가 봇이 이긴 판.
    const end = { ...ADAPT, carry: "end" as const };
    expect(nextRemembered(b, at(14, 11), 0, end)).toBe(Math.max(b.levels[0], 10));
    expect(nextRemembered(b, at(14, 11), 0, { ...ADAPT, carry: "start" })).toBe(13);
    expect(nextRemembered(b, at(14, 11), 0, { ...ADAPT, carry: "step1" })).toBe(13);
    // 판 안에서 두 단계 올라갔는데 내가 졌다: step1 은 (2 − 1) 쪽으로 하나 위, start 는 하나 아래.
    expect(nextRemembered(b, at(14, 16), 0, { ...ADAPT, carry: "step1" })).toBe(15);
    expect(nextRemembered(b, at(14, 15), 0, { ...ADAPT, carry: "step1" })).toBe(14);
    expect(nextRemembered(b, at(14, 16), 0, { ...ADAPT, carry: "start" })).toBe(13);
  });
});

describe("기준 대국", () => {
  it("단계는 사람 기보 범위, 개시는 균형 5수, 같은 개시를 흑백 바꿔 한 번씩", () => {
    expect(REFERENCE_LEVELS.length).toBeGreaterThanOrEqual(10);
    for (const n of REFERENCE_LEVELS) expect(ratingOf(levelOf(n).bot)).toBeGreaterThan(1350);
    for (const o of REFERENCE_OPENINGS) expect([4, 5]).toContain(o.moves.length);
    const [a, b, c] = [0, 1, 2].map(referenceRound);
    expect(a!.opening.name).toBe(b!.opening.name);
    expect(a!.humanBlack).not.toBe(b!.humanBlack);
    expect(c!.opening.name).not.toBe(a!.opening.name);
  });

  it("파일은 이름 없이 공개 레이팅만, 모양이 틀리면 읽지 않는다", () => {
    const file = {
      kind: "zenyth-reference",
      version: 1,
      exportedAt: "2026-12-12",
      participant: { rating: 2100, uncertainty: 50, lastOfficial: "2026-10-01" },
      games: [
        {
          date: 1,
          botId: "engine-17",
          botVersion: 2,
          arenaBot: "2055g",
          engineSha: SHA,
          opening: "x",
          humanColor: "black",
          score: 1,
          moves: [],
        },
      ],
    };
    expect(parseReferenceExport(file).participant.rating).toBe(2100);
    expect(() => parseReferenceExport({ ...file, kind: "other" })).toThrow();
    expect(() =>
      parseReferenceExport({
        ...file,
        participant: { rating: 20, uncertainty: null, lastOfficial: null },
      }),
    ).toThrow();
  });
});
