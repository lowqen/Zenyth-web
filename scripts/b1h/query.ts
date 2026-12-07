/**
 * B1h 엔진 질의 — 네이티브 pbrain 하나에 국면 하나를 묻고 `SearchRec` 으로 돌려준다.
 *
 * 봇 질의(`scripts/bot-native-port.ts`)와 같은 설정 · 같은 순서다: ZSYNC 핸드셰이크 → 값이 바뀐 INFO 만 →
 * `YXHASHCLEAR` → `YXBOARD`(둘 차례 쪽 돌이 own) → `YXNBEST n`. 그래서 같은 국면 · 같은 노드면 늘 같은 값이고
 * (docs/봇-대국-설계.md §2), 중간에 멈췄다 이어 돌려도 결과가 같다. 다른 점은 후보만이 아니라 깊이 · 노드 ·
 * 즉답 여부까지 남긴다는 것뿐이다. 상세 모드(`SHOW_DETAIL 3`)도 핸드셰이크 뒤에 보낸다 — 좌표 직후에 보내면 버려진다.
 */
import type { Engine } from "../../bench/sprt/engine.mjs";
import { BOT_ENGINE, botInfoPairs, placementsFor } from "../../src/core/bots/engine-port";
import { fromKey, moveKey, type Move } from "../../src/core/model/move";
import { SearchAggregator } from "../../src/engine/engine-aggregator";
import { CoordMapper, parse, serialize } from "../../src/engine/engine-protocol";
import type { SearchRec } from "./common";

const SIZE = 15;
const coord = new CoordMapper(SIZE);

export interface Querier {
  search(cells: ArrayLike<number>, nodes: number, nbest: number): Promise<SearchRec>;
  readonly resyncs: number;
}

export function querier(engine: Engine, timeoutMs = 600_000): Querier {
  const sent = new Map<string, string>();
  let resyncs = 0;
  const info = async (key: string, value: number) => {
    if (sent.get(key) === String(value)) return;
    await engine.send(`INFO ${key.toUpperCase()} ${value}`);
    sent.set(key, String(value));
  };
  return {
    get resyncs() {
      return resyncs;
    },
    async search(cells, nodes, nbest) {
      const moves: Move[] = Array.from(cells, (c) => fromKey(c, SIZE));
      const agg = new SearchAggregator(SIZE);
      agg.reset();
      const untap = engine.tap((l) => void agg.consume(parse(l, coord)));
      try {
        resyncs += await engine.sync();
        // 상세 모드가 아니면 Rapfi 는 PV 마다의 `INFO PV n … PV DONE` 을 찍지 않아 «끝난 반복»을 알 수 없다.
        await info("show_detail", 3);
        await info("thread_num", BOT_ENGINE.threads);
        for (const [k, v] of botInfoPairs(nodes, SIZE)) await info(k, v);
        await info("timeout_turn", 600_000);
        await info("timeout_match", 0);
        await engine.send("YXHASHCLEAR");
        const reply = engine.waitFor((l) => /^-?\d+\s*,\s*-?\d+$/.test(l), timeoutMs, "YXNBEST");
        reply.catch(() => {});
        const stones = placementsFor(moves);
        await engine.send(serialize({ kind: "yxboard", stones }, coord).join("\n"));
        await engine.send(serialize({ kind: "yxnbest", n: nbest }, coord).join("\n"));
        await reply;
        const s = agg.snapshot();
        const done = s.completedPvs && s.completedPvs.length > 0 ? s.completedPvs : null;
        const c: SearchRec["c"] = [];
        let depth = 0;
        if (done) {
          for (const pv of [...done].sort((a, b) => a.index - b.index)) {
            const m = pv.line[0];
            if (!m || c.some((x) => x[0] === moveKey(m, SIZE))) continue;
            c.push([moveKey(m, SIZE), pv.evalCp, pv.mate]);
            depth = Math.max(depth, pv.depth);
          }
        }
        const rec: SearchRec = {
          c,
          d: depth,
          n: s.stats.nodes ?? 0,
          b: s.bestMove ? moveKey(s.bestMove, SIZE) : -1,
        };
        if (s.instant) rec.t = 1;
        return rec;
      } finally {
        untap();
      }
    },
  };
}
