import type { BotPlacement, EnginePort } from "../core/bots/engine-port";
import type { Candidate } from "../core/bots/values";
import type { Move } from "../core/model/move";
import { EngineUnavailableError } from "../engine/bot-port";

type SearchOpts = { nodes: number; nbest: number };

/**
 * 봇 정책 시험의 가짜 엔진 — 답은 `answer` 가 정하고, 금수는 `ban`(목록이나 함수)이 정한다.
 * 부른 횟수 · 받은 국면을 남겨 시험이 «몇 번 물었나»를 볼 수 있다.
 */
export class FakeEngine implements EnginePort {
  searches = 0;
  /** 탐색마다 받은 돌(복사본). */
  calls: BotPlacement[][] = [];
  /** 금수 질의마다 받은 수순(복사본). */
  forbiddenCalls: Move[][] = [];
  constructor(
    private answer: (stones: readonly BotPlacement[], opts: SearchOpts) => Candidate[],
    private ban: readonly Move[] | ((moves: readonly Move[]) => Move[]) = [],
  ) {}
  search(stones: readonly BotPlacement[], opts: SearchOpts) {
    this.searches++;
    this.calls.push([...stones]);
    const candidates = this.answer(stones, opts);
    return Promise.resolve({ candidates, best: candidates[0]?.move ?? null });
  }
  forbidden(moves: readonly Move[]) {
    this.forbiddenCalls.push([...moves]);
    return Promise.resolve(typeof this.ban === "function" ? this.ban(moves) : [...this.ban]);
  }
}

/** 대국 스토어 시험의 가짜 엔진. `mode` · `forbidGone` 으로 엔진 없음 · 멈춤을 흉내 낸다. */
export interface CenterPort extends EnginePort {
  searches: number;
  /** 다음 탐색을 이렇게 한다(기본은 정상). */
  mode: "ok" | "gone" | "hang";
  /** 금수 질의가 «엔진 없음»으로 실패한다. */
  forbidGone: boolean;
}

/**
 * 천원에서 가까운 빈칸을 후보로 내고, 첫 후보의 값을 크게 준다(봇이 교환을 거의 하지 않는다: 바꾸면 얻는 색이
 * 불리하다고 읽는다). `perStone` 만큼 돌 하나마다 값을 깎는다. 정책 · 협상 코드는 진짜다.
 */
export function centerPort({ perStone = 0 }: { perStone?: number } = {}): CenterPort {
  const port: CenterPort = {
    searches: 0,
    mode: "ok",
    forbidGone: false,
    async search(stones, opts) {
      port.searches++;
      if (port.mode === "gone") throw new EngineUnavailableError();
      if (port.mode === "hang") return new Promise(() => {});
      const taken = new Set(stones.map((s) => s.move.y * 15 + s.move.x));
      const out: { move: Move; ev: number; mate: null }[] = [];
      for (let r = 0; r < 8 && out.length < opts.nbest; r++)
        for (let y = 7 - r; y <= 7 + r && out.length < opts.nbest; y++)
          for (let x = 7 - r; x <= 7 + r && out.length < opts.nbest; x++) {
            if (Math.max(Math.abs(x - 7), Math.abs(y - 7)) !== r || taken.has(y * 15 + x)) continue;
            out.push({
              move: { x, y },
              ev: 900 - out.length * 40 - stones.length * perStone,
              mate: null,
            });
          }
      return { candidates: out, best: out[0]?.move ?? null };
    },
    async forbidden() {
      if (port.forbidGone) throw new EngineUnavailableError();
      return [];
    },
  };
  return port;
}
