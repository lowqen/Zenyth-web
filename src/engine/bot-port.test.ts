import { describe, expect, it } from "vitest";
import { PASS } from "../core/model/move";
import { blindPlacements } from "../core/bots/engine-port";
import { snapshotCandidates, storeEnginePort, type BotEngineHandles } from "./bot-port";
import {
  EMPTY_SNAPSHOT,
  type AnalysisSnapshot,
  type Placement,
  type PvSnapshot,
} from "./engine-types";

const pv = (
  index: number,
  round: number,
  x: number,
  ev: number | null,
  mate: number | null = null,
): PvSnapshot => ({
  index,
  depth: 10,
  winRate: null,
  mate,
  evalCp: ev,
  line: [{ x, y: 7 }],
  round,
});

describe("스냅샷 → 봇 후보", () => {
  it("PV 마다 평가와 메이트를 꺼내고, 같은 첫 수는 최근 라운드 것만 쓴다", () => {
    const s: AnalysisSnapshot = {
      ...EMPTY_SNAPSHOT,
      pvs: [pv(0, 3, 5, 120), pv(1, 3, 6, null, -2), pv(0, 2, 5, 80), pv(1, 2, 9, 40)],
      bestMove: { x: 5, y: 7 },
    };
    const r = snapshotCandidates(s);
    expect(r.candidates).toEqual([
      { move: { x: 5, y: 7 }, ev: 120, mate: null },
      { move: { x: 6, y: 7 }, ev: null, mate: -2 },
      { move: { x: 9, y: 7 }, ev: 40, mate: null },
    ]);
    expect(r.best).toEqual({ x: 5, y: 7 });
  });

  it("즉답(값 없는 0 깊이 PV)은 후보로 세지 않고 최선 수로만 남긴다", () => {
    const s: AnalysisSnapshot = {
      ...EMPTY_SNAPSHOT,
      pvs: [{ ...pv(0, 0, 4, null), depth: 0 }],
      bestMove: { x: 4, y: 7 },
      instant: true,
    };
    expect(snapshotCandidates(s)).toEqual({ candidates: [], best: { x: 4, y: 7 } });
  });
});

describe("스토어 위의 엔진 틀", () => {
  it("못 본 판의 PASS 를 그대로 넘기고, 금수는 흑을 둘 차례로 묻는다", async () => {
    const seen: Placement[][] = [];
    const h: BotEngineHandles = {
      botSearch: (stones) => {
        seen.push([...stones]);
        return Promise.resolve({ ...EMPTY_SNAPSHOT, pvs: [pv(0, 1, 3, 10)] });
      },
      botForbidden: (stones) => {
        seen.push([...stones]);
        return Promise.resolve([{ x: 1, y: 1 }]);
      },
    };
    const port = storeEnginePort(h);
    const moves = [
      { x: 7, y: 7 },
      { x: 8, y: 8 },
      { x: 6, y: 6 },
    ];
    await port.search(blindPlacements(moves), { nodes: 100, nbest: 4 });
    expect(seen[0]![2]).toEqual({ move: PASS, own: false });
    const ban = await port.forbidden([...moves, { x: 0, y: 0 }]);
    expect(ban).toEqual([{ x: 1, y: 1 }]);
    expect(seen[1]!.map((p) => p.own)).toEqual([true, false, true, false]);
  });

  it("엔진이 없으면 던진다 — 정책이 조용히 엉뚱한 수를 두지 않게", async () => {
    const port = storeEnginePort({
      botSearch: () => Promise.resolve(null),
      botForbidden: () => Promise.resolve([]),
    });
    await expect(port.search([], { nodes: 1, nbest: 1 })).rejects.toThrow("unavailable");
  });
});
