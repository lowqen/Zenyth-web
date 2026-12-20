import { describe, expect, it } from "vitest";
import type { EnginePort } from "../../src/core/bots/engine-port";
import { seededRng } from "../../src/core/bots/rng";
import { heuristicCandidates } from "../../src/core/bots/heuristic";
import { Grid, colorToMove } from "../../src/core/bots/grid";
import { PASS, fromKey, isPass } from "../../src/core/model/move";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strengthHash } from "../../src/core/bots/definition";
import { ROSTER } from "../../src/core/bots/roster";
import { N_CAP, anchor, arenaBot, maxBot, pathSkill, rosterName, shapeAnchor } from "./anchors";
import { PLAN_FILE } from "./device-plan";
import { fitElo, type Pairing } from "./elo";
import { gameSeeds, playGame } from "./game";
import { LEVELS, toDisplay } from "./levels";
import { moveLoss } from "./loss";
import {
  ANCHOR_TABLE,
  anchorIssues,
  assertFreshAnchors,
  currentDef,
  isStale,
  pairOf,
  plan,
  rosterRefs,
} from "./plans";
import { WASM_FILE, sha } from "./pool";

describe("Bradley-Terry", () => {
  it("정한 레이팅 차이와 흑 이점을 되찾는다", () => {
    const R: Record<string, number> = { a: 0, b: 120, c: 300 };
    const rng = seededRng(5);
    const games: Pairing[] = [];
    let pair = 0;
    for (const [x, y] of [
      ["a", "b"],
      ["b", "c"],
      ["a", "c"],
    ] as const)
      for (let k = 0; k < 2000; k++, pair++)
        for (const [black, white] of [
          [x, y],
          [y, x],
        ] as const) {
          const p = 1 / (1 + 10 ** (-(R[black]! - R[white]! + 60) / 400));
          games.push({ black, white, score: rng.next() < p ? 1 : 0, pair });
        }
    const f = fitElo(games, "a");
    for (const [x, y] of [
      ["b", "a"],
      ["c", "b"],
      ["c", "a"],
    ] as const) {
      const d = f.diff(x, y);
      expect(d.se).toBeLessThan(10);
      expect(Math.abs(d.elo - (R[x]! - R[y]!))).toBeLessThan(3.5 * d.se);
    }
    expect(Math.abs(f.blackAdvantage - 60)).toBeLessThan(3.5 * f.blackAdvantageSe);
  });

  it("전승이어도 끝나고, 쌍이 늘 1승 1패면 차이가 0 이다", () => {
    const win = Array.from({ length: 20 }, (_, k) => ({
      black: k % 2 ? "x" : "y",
      white: k % 2 ? "y" : "x",
      score: k % 2,
      pair: k >> 1,
    }));
    expect(fitElo(win, "y").rating.get("x")!).toBeGreaterThan(400);
    const even = win.map((g) => ({ ...g, score: 1 }));
    expect(fitElo(even, "y").rating.get("x")!).toBeCloseTo(0, 3);
  });
});

describe("앵커 · 대진표", () => {
  it("레이팅이 오르면 노드는 상한까지 늘고, 확인 한도는 선형으로 이어진다(2026-12-14 맞춤 길)", () => {
    const bots = [1400, 1450, 1500, 1640, 1990, 2000, 2100, 2300, 2650, 2800].map(
      (r) => anchor(r).skill,
    );
    for (let i = 1; i < bots.length; i++) {
      const [a, b] = [bots[i - 1]!, bots[i]!];
      expect(b.nodes).toBeGreaterThanOrEqual(a.nodes);
    }
    expect([pathSkill(1500).nodes, pathSkill(2100).nodes]).toEqual([1585, N_CAP]);
    // 맞춘 길: M 은 초반 한도가 넓고(사람처럼 초반에도 손실) H 는 초반 손실 한도 없이 거리 조건만.
    expect(pathSkill(1700).openGuard).toEqual({ maxLoss: 3, keep: 0.5 });
    expect(pathSkill(2200).openGuard).toEqual({ maxLoss: 20, keep: 1 });
    // 한쪽만 확인이 있는 구간은 그 한도로, «그래도 둠»만 선형(예전 기하 보간의 13단계 9.4 로짓 같은 일이 없다).
    expect(pathSkill(1975).midGuard).toEqual({ maxLoss: 1.5, keep: 0 });
    for (let r = 1400; r <= 2800; r += 10) {
      const g = pathSkill(r).midGuard;
      expect(g, String(r)).toBeDefined();
      expect(g!.maxLoss, String(r)).toBeLessThanOrEqual(1.5);
    }
    expect(maxBot().skill.midGuard).toBeUndefined();
    expect(maxBot().skill.openGuard).toBeUndefined();
  });
});

describe("한 판", () => {
  /** 모양 점수로 답하는 가짜 엔진. */
  const fake: EnginePort = {
    search(stones, { nbest }) {
      const moves = stones.map((s) => s.move);
      const grid = new Grid();
      moves.forEach((m, i) => {
        if (!isPass(m)) grid.set(m.x, m.y, colorToMove(i));
      });
      const c = heuristicCandidates(grid, colorToMove(moves.length), { limit: nbest });
      return Promise.resolve({ candidates: c, best: c[0]?.move ?? PASS });
    },
    forbidden: () => Promise.resolve([]),
  };
  it("끝까지 두고, 다시 두면 같은 수순이다", async () => {
    const spec = plan("smoke")[0]!;
    const a = await playGame(spec, fake);
    const b = await playGame(spec, fake);
    expect(a.moves).toEqual(b.moves);
    expect(a.moves.slice(0, spec.opening.length)).toEqual(spec.opening);
    expect(new Set(a.moves).size).toBe(a.moves.length);
  });

  it("남은 칸이 모두 흑의 금수면 비김으로 끝난다", async () => {
    const all = Array.from({ length: 225 }, (_, k) => fromKey(k, 15));
    const stuck: EnginePort = {
      search: () => Promise.resolve({ candidates: [], best: null }),
      forbidden: () => Promise.resolve(all),
    };
    const spec = { ...plan("smoke")[2]!, opening: [112, 97, 110, 81] };
    const r = await playGame(spec, stuck);
    expect([r.score, r.moves.length]).toEqual([0.5, 4]);
  });
});

describe("채점 → 손실", () => {
  const f = (c: [number, number | null, number | null][]) => ({ c, d: 10, n: 1, b: c[0]![0] });
  const q = f([[1, 0, null]]);
  it("후보 안 · 후보 밖 · 결판 · 외길", () => {
    const c: [number, number | null, number | null][] = [
      [1, 100, null],
      [2, 0, null],
      [3, null, 0],
    ];
    expect(moveLoss({ i: 9, q, f: f(c) }, 2, 0)).toBeCloseTo(0.5);
    expect(moveLoss({ i: 9, q, f: f(c) }, 3, 0)).toBeCloseTo((100 + 1000) / 200);
    expect(moveLoss({ i: 9, q, f: f(c), ch: f([[5, 40, null]]) }, 4, 10)).toBeCloseTo(130 / 200);
    expect(
      moveLoss(
        {
          i: 9,
          q,
          f: f([
            [1, 700, null],
            [2, 690, null],
          ]),
        },
        2,
        0,
      ),
    ).toBeNull();
    expect(
      moveLoss(
        {
          i: 9,
          q,
          f: f([
            [1, 300, null],
            [2, -200, null],
          ]),
        },
        2,
        0,
      ),
    ).toBeNull();
    expect(moveLoss({ i: 9, q }, 2, 0)).toBeNull();
  });
});

describe("L 앵커 · 사다리", () => {
  it("공칭 레이팅이 낮을수록 s 와 지각 실수가 크다", () => {
    const k = [250, 400, 700, 1000].map((r) => shapeAnchor(r).skill);
    for (let i = 1; i < k.length; i++) {
      expect(k[i]!.s).toBeLessThan(k[i - 1]!.s);
      expect(k[i]!.lapse.rates.openThree).toBeLessThan(k[i - 1]!.lapse.rates.openThree);
    }
    expect(k[3]!.lapse.rates.four).toBe(0);
  });
  it("사다리의 판 번호는 겹치지 않고, 쌍은 같은 개시를 흑백 바꿔 둔다", () => {
    const g = plan("ladder");
    expect(new Set(g.map((x) => x.id)).size).toBe(g.length);
    for (let i = 0; i < g.length; i += 2) {
      expect(pairOf(g[i]!.id)).toBe(pairOf(g[i + 1]!.id));
      expect([g[i]!.black, g[i]!.opening]).toEqual([g[i + 1]!.white, g[i + 1]!.opening]);
    }
  });
});

describe("25단계 · 기준 폰 확인", () => {
  it("이름의 손잡이가 정의에 들어간다", () => {
    const b = arenaBot("1400x16b0.5");
    expect([b.skill.nbest, b.skill.lapse.perGame, b.skill.lapse.rates.openThree]).toEqual([
      16, 2, 0.06,
    ]);
    const t = arenaBot("2800x2s0.05");
    expect([t.skill.nbest, t.skill.s, t.skill.nodes]).toEqual([2, 0.05, N_CAP]);
    expect(() => arenaBot("2800y2")).toThrow();
  });

  it("단계는 25개이고, 목표가 오르며, 단계 대진표의 판 번호가 겹치지 않는다", () => {
    expect(LEVELS).toHaveLength(25);
    const targets = LEVELS.flatMap((l) => (l.target === null ? [] : [l.target]));
    expect(targets).toHaveLength(24);
    targets.slice(1).forEach((x, i) => expect(x).toBeGreaterThan(targets[i]!));
    for (const n of ["levels-1", "free", "device"]) {
      const g = plan(n);
      expect(new Set(g.map((x) => x.id)).size).toBe(g.length);
    }
  });

  it("폰 확인 화면의 대진 파일이 지금 단계 · 엔진과 같다(`device.ts plan` 으로 다시 쓴다)", () => {
    const file = JSON.parse(
      readFileSync(fileURLToPath(new URL(`../../${PLAN_FILE}`, import.meta.url)), "utf8"),
    ) as {
      engine: string;
      bots: Record<string, unknown>;
      games: { id: number; black: string; white: string; opening: number[]; seeds: number[] }[];
    };
    expect(file.engine).toBe(sha(fileURLToPath(new URL(`../../${WASM_FILE}`, import.meta.url))));
    expect(file.games).toEqual(
      plan("device").map((g) => ({
        id: g.id,
        black: g.black,
        white: g.white,
        opening: g.opening,
        seeds: gameSeeds(g.id),
      })),
    );
    for (const [n, def] of Object.entries(file.bots)) expect(def).toEqual(arenaBot(n));
  });
});

describe("25단계 결과 파일", () => {
  const file = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../content/bots/engine-levels.json", import.meta.url)),
      "utf8",
    ),
  ) as {
    engine: { sha256: string; nodeCap: number };
    levels: {
      level: number;
      target: number | null;
      arenaBot: string;
      bot: { skill: unknown; tier: string; rating: number };
    }[];
  };
  it("배포 엔진 · 지금 정의와 같다(다르면 아레나를 다시 돌린다, §4.4)", () => {
    expect(file.engine.sha256).toBe(
      sha(fileURLToPath(new URL(`../../${WASM_FILE}`, import.meta.url))),
    );
    expect(file.engine.nodeCap).toBe(N_CAP);
    expect(file.levels.map((l) => [l.target, l.arenaBot])).toEqual(
      LEVELS.map((l) => [l.target, l.bot]),
    );
    // 손잡이 값은 Math.pow · exp 로 계산돼 Node(V8) 판에 따라 끝자리가 1 ULP 다를 수 있다. 정의가 바뀌었는지만 보려고
    // 유효숫자 12자리로 견준다.
    const digits = (v: unknown): unknown =>
      typeof v === "number"
        ? Number(v.toPrecision(12))
        : Array.isArray(v)
          ? v.map(digits)
          : v !== null && typeof v === "object"
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, digits(x)]))
            : v;
    for (const l of file.levels) {
      expect(digits(l.bot.skill)).toEqual(digits(arenaBot(l.arenaBot).skill));
      expect(l.bot.tier).toBe(arenaBot(l.arenaBot).tier);
    }
  });
  it("1~24단계는 목표 ±50 안이고, 레이팅이 단계마다 오른다", () => {
    file.levels.forEach((l, i) => {
      if (l.target !== null) expect(Math.abs(l.bot.rating - l.target)).toBeLessThanOrEqual(50);
      if (i > 0) expect(l.bot.rating).toBeGreaterThan(file.levels[i - 1]!.bot.rating);
    });
  });
});

describe("명단 봇의 측정", () => {
  const wasm = sha(fileURLToPath(new URL(`../../${WASM_FILE}`, import.meta.url)));
  it("앵커 표는 배포 엔진으로 잰 것이고, 지금 표면 25단계 봇이 모두 들어 있다", () => {
    expect(ANCHOR_TABLE.engine.sha256).toBe(wasm);
    // 표가 지금 정책 · 정의로 잰 것이면 25단계가 모두 들어 있다. 낡은 표(`anchorIssues`)는 4단계 P1 이 새로 쓸
    // 때까지 쓰이지 않는다(`assertFreshAnchors`).
    if (anchorIssues().length === 0)
      for (const l of LEVELS) expect(ANCHOR_TABLE.ratings[l.bot], l.bot).toBeDefined();
  });

  it("앵커 표의 값마다 잰 때의 정의 해시가 있고, 정의가 바뀐 앵커에는 대어 맞추지 않는다", () => {
    for (const [n, r] of Object.entries(ANCHOR_TABLE.ratings))
      expect(r.def, n).toMatch(/^[0-9a-f]{16}$/);
    const changed = Object.entries(ANCHOR_TABLE.ratings)
      .filter(([n, r]) => r.def !== currentDef(n))
      .map(([n]) => n);
    const issues = anchorIssues();
    for (const n of changed) expect(issues).toContain(`${n}: 정의가 바뀌었어요`);
    if (issues.length) expect(() => assertFreshAnchors()).toThrow(/앵커 표를 지금 쓸 수 없어요/);
    // 정의가 그대로인 앵커에는 정의 몫의 문제가 없다(정책 몫은 표 전체에 걸린다).
    for (const n of Object.keys(ANCHOR_TABLE.ratings).filter((x) => !changed.includes(x)))
      expect(
        anchorIssues([n]).some((x) => x.startsWith(`${n}:`)),
        n,
      ).toBe(false);
  });

  it("레이팅이 있는 봇은 지금 정의 · 엔진으로 잰 값이다(세기 칸을 바꾸면 rating 을 null 로 두고 다시 잰다)", () => {
    for (const b of ROSTER) {
      if (b.rating === null) {
        expect(b.ratingCi, b.id).toBeNull();
        continue;
      }
      expect(isStale(b), b.id).toBe(false);
      expect(b.measured!.defHash).toBe(strengthHash(b));
      expect(Math.abs(b.rating - toDisplay(b.measured!.arena)), b.id).toBeLessThanOrEqual(1);
      expect(b.ratingCi, b.id).toBeGreaterThan(0);
    }
  });

  it("아레나 이름으로 정의를 되찾고, 대진표의 판 번호가 겹치지 않는다", () => {
    for (const b of ROSTER) expect(arenaBot(rosterName(b))).toBe(b);
    expect(() => arenaBot("bot:kongi@0000000000000000")).toThrow();
    const g = plan("roster-all");
    expect(g).toHaveLength(ROSTER.length * 3 * 80);
    expect(new Set(g.map((x) => x.id)).size).toBe(g.length);
    for (const b of ROSTER) {
      const refs = rosterRefs(b);
      expect(refs).toHaveLength(3);
      // 옛 정의의 명단 봇은 둘 수 없으니 상대가 되면 안 된다.
      for (const r of refs) expect(() => arenaBot(r)).not.toThrow();
      expect(refs).not.toContain(rosterName(b));
    }
    // 같은 대진은 어느 대진표에서든 같은 판이다.
    const one = plan(`roster:${ROSTER[0]!.id}`);
    expect(one).toEqual(g.slice(0, one.length));
  });
});
