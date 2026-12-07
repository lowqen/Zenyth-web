/**
 * 봇 정책의 엔진 틀(`EnginePort`)을 Node 의 pbrain 프로세스(`bench/sprt/engine.mjs`) 위에 세운다 — 점검
 * (`bot-probe.ts`)과 아레나(docs/봇-대국-설계.md §4.4)가 쓴다. 앱의 워커 경로와 같은 직렬화 · 집계기 ·
 * 후보 변환(`snapshotCandidates`)을 거쳐, 앱과 아레나가 같은 후보를 본다.
 *
 * 엔진 설정은 앱과 같은 `BOT_ENGINE` · `botInfoPairs`(1 스레드 · 해시 크기 고정 · 노드 상한)이고 수마다 해시를 비운다.
 * 명령을 보내기 전마다 **ZSYNC 핸드셰이크**(`bench/sprt/zsync.mjs`)로 엔진이 생각을 끝냈는지 확인한다 — 좌표 줄 직후
 * 보낸 명령은 Rapfi 가 버릴 수 있다. 고정 대기가 없어 빠르고, 기계가 느려져도 결정성이 깨지지 않는다.
 */
import type { Engine } from "../bench/sprt/engine.mjs";
import { BOT_ENGINE, botInfoPairs, type EnginePort } from "../src/core/bots/engine-port";
import { snapshotCandidates } from "../src/engine/bot-port";
import { SearchAggregator } from "../src/engine/engine-aggregator";
import { CoordMapper, parse, serialize } from "../src/engine/engine-protocol";

export interface NativePort extends EnginePort {
  /** 버려져서 다시 보낸 동기화 수(진단용). */
  readonly resyncs: number;
}

export function nativePort(engine: Engine, size = 15): NativePort {
  const coord = new CoordMapper(size);
  const sent = new Map<string, string>();
  let resyncs = 0;
  const send = (lines: string[]) => engine.send(lines.join("\n"));
  const sync = async () => {
    resyncs += await engine.sync();
  };
  /** 값이 바뀐 INFO 만 보낸다 — hash_size 를 매번 보내면 엔진이 해시 표를 다시 잡는다. */
  const info = async (key: string, value: number) => {
    if (sent.get(key) === String(value)) return;
    await engine.send(`INFO ${key.toUpperCase()} ${value}`);
    sent.set(key, String(value));
  };
  return {
    get resyncs() {
      return resyncs;
    },
    async search(stones, opts) {
      const agg = new SearchAggregator(size);
      agg.reset();
      const untap = engine.tap((l) => void agg.consume(parse(l, coord)));
      try {
        await sync();
        // 앱 워커처럼 상세 모드를 켠다(`engine-worker.ts` 의 showDetail 3). 끄면 Rapfi 가 PV 마다의
        // `INFO PV n … PV DONE` 을 찍지 않아 후보가 일부만 잡힌다(nbest 2 에 1개). 핸드셰이크 뒤에 보내야 버려지지 않는다.
        await info("show_detail", 3);
        await info("thread_num", BOT_ENGINE.threads);
        for (const [k, v] of botInfoPairs(opts.nodes, size)) await info(k, v);
        await info("timeout_turn", 600_000);
        await info("timeout_match", 0);
        await engine.send("YXHASHCLEAR");
        const reply = engine.waitFor((l) => /^-?\d+\s*,\s*-?\d+$/.test(l), 600_000, "YXNBEST");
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
      await sync();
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
