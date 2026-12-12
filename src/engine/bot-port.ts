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
  /** 엔진이 없으면 `null` — 틀은 그것을 `EngineUnavailableError` 로 바꾼다. */
  botForbidden(stones: readonly Placement[]): Promise<readonly Move[] | null>;
}

/**
 * `YXNBEST` 의 마지막 스냅샷 → 후보. PV 마다 첫 수 · 평가 · 메이트를 꺼낸다. 값은 둘 차례(봇) 쪽이다.
 *
 * **마지막으로 끝난 반복**(`completedPvs`, 모든 PV 가 같은 깊이)만 쓴다. 노드 상한으로 멈춘 반복은 앞쪽 PV 만
 * 새 깊이라, 섞어 견주면 깊이 차이(홀짝 진동 포함)만큼 손실 δ 가 기운다. 끝난 반복이 없을 때만(노드가 아주
 * 작음) 최근 라운드 우선으로 섞어 쓴다.
 */
export function snapshotCandidates(s: AnalysisSnapshot): EngineSearchResult {
  const source = s.completedPvs && s.completedPvs.length > 0 ? s.completedPvs : s.pvs;
  const pvs = [...source].sort((a, b) => b.round - a.round || a.index - b.index);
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
      const cells = await h.botForbidden(stones);
      // 엔진이 없을 때 빈 목록으로 넘기면 «금수 없음»이 되어 흑이 금수를 둔다 — 멈춤으로 올린다.
      if (!cells) throw new EngineUnavailableError();
      return [...cells];
    },
  };
}
