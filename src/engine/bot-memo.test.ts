import { describe, expect, it } from "vitest";
import { PASS, type Move } from "../core/model/move";
import { placementsFor } from "../core/bots/engine-port";
import { chooseMove, newBotGameState, type BotDecision } from "../core/bots/policy";
import { seededRng } from "../core/bots/rng";
import { ROSTER } from "../core/bots/roster";
import type { BotMemoRow } from "../data/db";
import { createBotMemo, memoKey, PERSIST_MAX_PLY, type BotMemoStore } from "./bot-memo";
import { storeEnginePort, type BotEngineHandles } from "./bot-port";
import { EMPTY_SNAPSHOT, type AnalysisSnapshot, type Placement } from "./engine-types";

/**
 * 결정적인 가짜 엔진 읽기: 같은 돌(순서 · 차례 쪽 포함)이면 늘 같은 후보 · 값. 진짜 봇 질의와 같은 성질이다
 * (해시 비움 · 1 스레드 · 노드 상한).
 */
function fakeRead(stones: readonly Placement[], opts: { nodes: number; nbest: number }) {
  let h = 2166136261 ^ opts.nodes;
  for (const s of stones)
    h = Math.imul(h ^ (s.move.x * 31 + s.move.y * 7 + (s.own ? 3 : 0)), 16777619);
  const taken = new Set(stones.map((s) => s.move.y * 15 + s.move.x));
  const cells: { move: Move; ev: number }[] = [];
  for (let y = 4; y <= 10; y++)
    for (let x = 4; x <= 10; x++) {
      if (taken.has(y * 15 + x)) continue;
      const v = Math.imul(h ^ (y * 15 + x), 2654435761) >>> 0;
      cells.push({ move: { x, y }, ev: (v % 600) - 300 });
    }
  cells.sort((a, b) => b.ev - a.ev || a.move.y - b.move.y || a.move.x - b.move.x);
  const pvs = cells.slice(0, opts.nbest).map((c, index) => ({
    index,
    depth: 10,
    winRate: null,
    mate: null,
    evalCp: c.ev,
    line: [c.move],
    round: 1,
  }));
  const snap: AnalysisSnapshot = {
    ...EMPTY_SNAPSHOT,
    pvs,
    completedPvs: pvs,
    bestMove: pvs[0]?.line[0] ?? null,
  };
  return snap;
}

function handles(counter: { n: number }, partial = false): BotEngineHandles {
  return {
    botSearch: (stones, opts) => {
      counter.n++;
      const s = fakeRead(stones, opts);
      return Promise.resolve(partial ? { ...s, partial: true } : s);
    },
    botForbidden: () => Promise.resolve([]),
  };
}

function memStore(): BotMemoStore & { rows: Map<string, BotMemoRow> } {
  const rows = new Map<string, BotMemoRow>();
  return {
    rows,
    get: (k) => Promise.resolve(rows.get(k)),
    put: (r) => {
      rows.set(r.key, r);
      return Promise.resolve();
    },
    trim: () => Promise.resolve(),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("봇 질의 메모", () => {
  it("키는 질의 그대로다: 차례 쪽 · PASS · 엔진이 받는 노드 · 후보 수 · 범위가 다르면 다른 키", () => {
    const a = placementsFor([
      { x: 7, y: 7 },
      { x: 8, y: 8 },
    ]);
    const k = memoKey("S", a, { nodes: 1584.6, nbest: 8 });
    expect(memoKey("S", a, { nodes: 1585, nbest: 8 })).toBe(k); // 엔진은 반올림한 값을 받는다
    expect(memoKey("S", a, { nodes: 1586, nbest: 8 })).not.toBe(k);
    expect(memoKey("S", a, { nodes: 1585, nbest: 6 })).not.toBe(k);
    expect(memoKey("T", a, { nodes: 1585, nbest: 8 })).not.toBe(k);
    const flipped = a.map((p) => ({ ...p, own: !p.own }));
    expect(memoKey("S", flipped, { nodes: 1585, nbest: 8 })).not.toBe(k);
    const blind = [a[0]!, { move: PASS, own: false }];
    expect(memoKey("S", blind, { nodes: 1585, nbest: 8 })).not.toBe(k);
    // 대칭으로 접지 않는다.
    const mirrored = placementsFor([
      { x: 7, y: 7 },
      { x: 6, y: 6 },
    ]);
    expect(memoKey("S", mirrored, { nodes: 1585, nbest: 8 })).not.toBe(k);
  });

  it("같은 질의는 엔진을 다시 부르지 않고 같은 답을 준다. 받은 답을 고쳐도 메모는 그대로다", async () => {
    const n = { n: 0 };
    const port = storeEnginePort(handles(n), { memo: createBotMemo(null), scope: () => "S" });
    const stones = placementsFor([{ x: 7, y: 7 }]);
    const first = await port.search(stones, { nodes: 1000, nbest: 4 });
    first.candidates.pop();
    const second = await port.search(stones, { nodes: 1000, nbest: 4 });
    expect(n.n).toBe(1);
    expect(second.candidates).toHaveLength(4);
    await port.search(stones, { nodes: 2000, nbest: 4 });
    expect(n.n).toBe(2);
  });

  it("끊긴 읽기(partial) · 범위 없음(엔진 안 뜸 · 네이티브)은 담지 않는다", async () => {
    const n = { n: 0 };
    const cut = storeEnginePort(handles(n, true), { memo: createBotMemo(null), scope: () => "S" });
    const stones = placementsFor([{ x: 7, y: 7 }]);
    await cut.search(stones, { nodes: 1000, nbest: 4 });
    await cut.search(stones, { nodes: 1000, nbest: 4 });
    expect(n.n).toBe(2);

    const m = { n: 0 };
    const none = storeEnginePort(handles(m), { memo: createBotMemo(null), scope: () => null });
    await none.search(stones, { nodes: 1000, nbest: 4 });
    await none.search(stones, { nodes: 1000, nbest: 4 });
    expect(m.n).toBe(2);
  });

  it("첫 질의가 엔진을 띄우면(앞 범위 없음) 읽은 뒤의 범위로 담는다. 읽는 사이 범위가 바뀌면 담지 않는다", async () => {
    const n = { n: 0 };
    let scope: string | null = null;
    const h = handles(n);
    const port = storeEnginePort(
      {
        ...h,
        botSearch: (s, o) => {
          const r = h.botSearch(s, o);
          scope ??= "S";
          return r;
        },
      },
      { memo: createBotMemo(null), scope: () => scope },
    );
    const stones = placementsFor([{ x: 7, y: 7 }]);
    await port.search(stones, { nodes: 1000, nbest: 4 });
    await port.search(stones, { nodes: 1000, nbest: 4 });
    expect(n.n).toBe(1);

    const k = { n: 0 };
    let flip = "A";
    const hk = handles(k);
    const moving = storeEnginePort(
      {
        ...hk,
        botSearch: (s, o) => {
          flip = flip === "A" ? "B" : "A";
          return hk.botSearch(s, o);
        },
      },
      { memo: createBotMemo(null), scope: () => flip },
    );
    await moving.search(stones, { nodes: 1000, nbest: 4 });
    expect(k.n).toBe(1);
    await moving.search(stones, { nodes: 1000, nbest: 4 }); // 범위 B 로 다시 본다: 담긴 것이 없다
    expect(k.n).toBe(2);
  });

  it(`오래 남기는 곳에는 ${PERSIST_MAX_PLY}수까지만 쓰고, 새 메모(새 세션)가 거기서 읽는다`, async () => {
    const store = memStore();
    const n = { n: 0 };
    const port = storeEnginePort(handles(n), { memo: createBotMemo(store), scope: () => "S" });
    const short = placementsFor([{ x: 7, y: 7 }]);
    const long = placementsFor(
      Array.from({ length: PERSIST_MAX_PLY + 1 }, (_, i) => ({ x: i, y: 0 })),
    );
    await port.search(short, { nodes: 1000, nbest: 4 });
    await port.search(long, { nodes: 1000, nbest: 4 });
    await flush();
    expect(store.rows.size).toBe(1);

    const next = storeEnginePort(handles(n), { memo: createBotMemo(store), scope: () => "S" });
    await next.search(short, { nodes: 1000, nbest: 4 });
    expect(n.n).toBe(2);
  });

  it("봇의 수는 메모가 있든 없든 같다(초반 가드를 거치는 봇들, 여러 판 · 여러 씨앗)", async () => {
    const bots = ROSTER.filter((b) => b.skill.nodes > 1);
    expect(bots.length).toBeGreaterThan(2);
    const play = async (port: ReturnType<typeof storeEnginePort>, seed: number) => {
      const moves: Move[] = [];
      const out: BotDecision["move"][] = [];
      const states = [newBotGameState(), newBotGameState()];
      const rng = seededRng(seed);
      for (let ply = 0; ply < 14; ply++) {
        const side = ply % 2;
        const bot = bots[(seed + side) % bots.length]!;
        const d = await chooseMove({ moves, bot, rng, engine: port, state: states[side]! });
        states[side] = d.state;
        out.push(d.move);
        moves.push(d.move);
        if (d.reason === "win") break;
      }
      return out;
    };
    const plain = { n: 0 };
    const memoed = { n: 0 };
    const memo = createBotMemo(null);
    for (let seed = 1; seed <= 6; seed++) {
      const a = await play(storeEnginePort(handles(plain)), seed);
      const b = await play(storeEnginePort(handles(memoed), { memo, scope: () => "S" }), seed);
      const again = await play(storeEnginePort(handles(memoed), { memo, scope: () => "S" }), seed);
      expect(b).toEqual(a);
      expect(again).toEqual(a);
    }
    // 같은 판을 다시 두면 엔진을 다시 부르지 않는다(메모 쪽은 두 번 두고도 한 번 둔 만큼만 부른다).
    expect(memoed.n).toBeLessThanOrEqual(plain.n);
  });
});
