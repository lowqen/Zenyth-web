/**
 * 봇 정책의 엔진 틀(`EnginePort`)을 Node 의 pbrain 프로세스(`bench/sprt/engine.mjs`) 위에 세운다 — 점검
 * (`bot-probe.ts`)과 아레나(docs/봇-대국-설계.md §4.4)가 쓴다. 앱의 워커 경로와 같은 직렬화 · 집계기 ·
 * 후보 변환(`snapshotCandidates`)을 거쳐, 앱과 아레나가 같은 후보를 본다.
 *
 * 1 스레드 · 수마다 해시 비움 · 노드 상한 · 시간은 넉넉히.
 */
import type { Engine } from "../bench/sprt/engine.mjs";
import type { EnginePort } from "../src/core/bots/engine-port";
import { snapshotCandidates } from "../src/engine/bot-port";
import { SearchAggregator } from "../src/engine/engine-aggregator";
import { CoordMapper, parse, serialize } from "../src/engine/engine-protocol";

export function nativePort(engine: Engine, size = 15, settleMs = 100): EnginePort {
  const coord = new CoordMapper(size);
  let threadsSet = false;
  const send = (lines: string[]) => engine.send(lines.join("\n"));
  return {
    async search(stones, opts) {
      if (!threadsSet) {
        await engine.send("INFO THREAD_NUM 1");
        threadsSet = true;
      }
      const agg = new SearchAggregator(size);
      agg.reset();
      const untap = engine.tap((l) => void agg.consume(parse(l, coord)));
      try {
        // 앞 탐색의 좌표 줄 뒤에도 탐색 스레드는 잠깐 더 돈다. 그 틈에 해시를 비우면 끝나 가는 탐색과 겹쳐
        // 다음 탐색이 갈린다(2026-12-06 실측: 같은 국면 8번 중 1번 노드 3001 · 다른 후보). upstream 은
        // `SearchEngine::clear` 가 쉴 때까지 기다리게 고쳤지만 배포본에는 없을 수 있다 — 앱 워커의 SETTLE_MS 와 같은 뜻.
        await new Promise((r) => setTimeout(r, settleMs));
        await engine.send("YXHASHCLEAR");
        await engine.send(`INFO MAX_NODE ${opts.nodes}`);
        await engine.send("INFO TIMEOUT_TURN 600000");
        await engine.send("INFO TIMEOUT_MATCH 0");
        const reply = engine.waitFor((l) => /^-?\d+\s*,\s*-?\d+$/.test(l), 120_000, "YXNBEST");
        reply.catch(() => {});
        await send(serialize({ kind: "yxboard", stones }, coord));
        await send(serialize({ kind: "yxnbest", n: opts.nbest }, coord));
        await reply;
        return snapshotCandidates(agg.snapshot());
      } finally {
        untap();
      }
    },
    async forbidden(moves) {
      const stones = moves.map((m, i) => ({ move: m, own: i % 2 === 0 }));
      const wait = engine.waitFor((l) => /^FORBID\b/i.test(l), 10_000, "YXSHOWFORBID");
      wait.catch(() => {});
      await send(serialize({ kind: "yxboard", stones }, coord));
      await send(serialize({ kind: "yxshowforbid" }, coord));
      const r = parse(await wait, coord);
      return r.kind === "forbid" ? [...r.cells] : [];
    },
  };
}
