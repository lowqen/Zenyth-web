import { sameMove, type Move } from "../core/model/move";
import type { BotPlacement, EnginePort, EngineSearchResult } from "../core/bots/engine-port";
import type { Candidate } from "../core/bots/values";
import type { AnalysisSnapshot, Placement } from "./engine-types";

/**
 * 봇 정책(`core/bots`)이 쓰는 엔진 틀을 앱의 엔진 스토어 위에 세운다. 스토어를 직접 import 하지 않고
 * 두 함수만 받는다 — 시험이 가짜를 넣고, 아레나(Node)는 같은 변환(`snapshotCandidates`)만 따로 쓴다.
 */
export interface BotEngineHandles {
  botSearch(
    stones: readonly Placement[],
    opts: { nodes: number; nbest: number },
  ): Promise<AnalysisSnapshot | null>;
  botForbidden(stones: readonly Placement[]): Promise<readonly Move[]>;
}

/**
 * `YXNBEST` 의 마지막 스냅샷 → 후보. PV 마다 첫 수 · 평가 · 메이트를 꺼낸다. 집계기는 지난 라운드의 PV 도
 * 한 라운드 남겨 두므로(`engine-aggregator` 의 round) 같은 첫 수는 **최근 라운드 것**만 쓴다.
 * 값은 둘 차례(봇) 쪽 — Rapfi 의 PV 평가가 그렇다.
 */
export function snapshotCandidates(s: AnalysisSnapshot): EngineSearchResult {
  const pvs = [...s.pvs].sort((a, b) => b.round - a.round || a.index - b.index);
  const out: Candidate[] = [];
  for (const pv of pvs) {
    const move = pv.line[0];
    if (!move || out.some((c) => sameMove(c.move, move))) continue;
    if (pv.depth === 0 && pv.evalCp === null && pv.mate === null) continue; // 즉답 자리(값 없음)
    out.push({ move, ev: pv.evalCp, mate: pv.mate });
  }
  return { candidates: out, best: s.bestMove ?? s.pvs[0]?.line[0] ?? null };
}

export class EngineUnavailableError extends Error {
  constructor() {
    super("bot engine unavailable");
    this.name = "EngineUnavailableError";
  }
}

export function storeEnginePort(h: BotEngineHandles): EnginePort {
  const toPlacements = (stones: readonly BotPlacement[]): Placement[] =>
    stones.map((p) => ({ move: p.move, own: p.own }));
  return {
    async search(stones, opts) {
      const s = await h.botSearch(toPlacements(stones), opts);
      if (!s) throw new EngineUnavailableError();
      return snapshotCandidates(s);
    },
    async forbidden(moves) {
      // 흑 차례 국면만 묻는다(정책이 그렇게 부른다) — 흑 돌이 둘 차례 쪽(own)이다.
      const stones = moves.map((m, i) => ({ move: m, own: i % 2 === 0 }));
      return [...(await h.botForbidden(stones))];
    },
  };
}
