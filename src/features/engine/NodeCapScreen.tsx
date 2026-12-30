import { useState } from "react";
import { BOT_NODE_CAP, placementsFor } from "../../core/bots/engine-port";
import { useEngineStore } from "../../engine/engine-state";
import { t } from "../../i18n/i18n";
import { nodeCap, percentile, type CapSample } from "./nodeCap";
import { NODE_CAP_POSITIONS } from "./nodeCapPositions";

/** 1차에서 속도를 재는 노드. */
const PROBE_NODES = 30_000;

interface Result {
  cap: number;
  /** 그 노드로 다시 둔 시간(ms): 가운데 · 95번째 백분위 · 가장 느린 국면. */
  mid: number;
  p95: number;
  worst: number;
  nps: number;
}

/**
 * 봇 노드 상한 측정(`/dev/node-cap`, docs/봇-대국-설계.md §4.3). 메뉴에는 없고 기준 폰에서 주소로 연다. 봇과 똑같은 질의
 * (`botSearch`: 1 스레드 · 해시 16MB · 수마다 비움)로 국면마다 걸린 시간을 재고, 나온 상한으로 한 번 더 둬서 확인한다.
 */
export function NodeCapScreen() {
  const [step, setStep] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [failed, setFailed] = useState(false);
  const variant = useEngineStore((s) => s.botEngine.variant ?? s.engine.variant);

  /** `fixed` 가 있으면 1차 측정 없이 그 노드로만 둬서 시간을 잰다(정한 상한의 확인). */
  const run = async (fixed?: number) => {
    setFailed(false);
    setResult(null);
    const total = NODE_CAP_POSITIONS.length * (fixed ? 1 : 2);
    let done = 0;
    const pass = async (nodes: number): Promise<CapSample[]> => {
      const out: CapSample[] = [];
      for (const moves of NODE_CAP_POSITIONS) {
        setStep({ done: done++, total });
        const t0 = performance.now();
        const s = await useEngineStore
          .getState()
          .botSearch(placementsFor(moves), { nodes, nbest: 6 });
        if (!s) throw new Error("engine unavailable");
        out.push({ nodes: s.stats.nodes ?? 0, ms: performance.now() - t0 });
      }
      return out;
    };
    try {
      // 첫 탐색은 엔진 기동과 가중치 풀기가 섞인다 — 버린다.
      setStep({ done: 0, total });
      await useEngineStore
        .getState()
        .botSearch(placementsFor(NODE_CAP_POSITIONS[0]!), { nodes: PROBE_NODES, nbest: 6 });
      const cap = fixed ?? nodeCap(await pass(PROBE_NODES), PROBE_NODES / 2);
      if (cap === null || cap <= 0) throw new Error("no samples");
      const check = (await pass(cap)).filter((s) => s.nodes >= cap / 2);
      const ms = check.map((s) => s.ms);
      setResult({
        cap,
        mid: percentile(ms, 0.5),
        p95: percentile(ms, 0.95),
        worst: Math.max(...ms),
        nps: check.reduce((a, s) => a + s.nodes, 0) / (ms.reduce((a, x) => a + x, 0) / 1000),
      });
    } catch {
      setFailed(true);
    } finally {
      setStep(null);
    }
  };

  const sec = (ms: number) => (ms / 1000).toFixed(2);
  return (
    <section className="panel" data-k="node-cap">
      <h2 className="panel__title">{t("봇 노드 상한 측정")}</h2>
      <p className="panel__hint">
        {t("봇이 한 수를 2초 안에 두는 노드 수를 이 기기에서 재요. 화면을 켠 채 기다려 주세요")}
      </p>
      <div className="panel__actions">
        <button
          type="button"
          className="button--tonal"
          disabled={step !== null}
          onClick={() => void run()}
        >
          {step ? t("재는 중 {done}/{total}", step) : t("재기")}
        </button>
        <button
          type="button"
          className="button--tonal"
          disabled={step !== null}
          onClick={() => void run(BOT_NODE_CAP)}
        >
          {t("{nodes}노드로 확인", { nodes: BOT_NODE_CAP.toLocaleString() })}
        </button>
      </div>
      {failed && <p className="panel__hint">{t("엔진을 쓸 수 없어 재지 못했어요")}</p>}
      {result && (
        <dl className="panel__hint" data-k="node-cap-result">
          <dt>{t("노드 상한")}</dt>
          <dd>{result.cap.toLocaleString()}</dd>
          <dt>{t("한 수 시간(가운데 · 95% · 최대, 초)")}</dt>
          <dd>{`${sec(result.mid)} · ${sec(result.p95)} · ${sec(result.worst)}`}</dd>
          <dt>{t("초당 노드")}</dt>
          <dd>{Math.round(result.nps).toLocaleString()}</dd>
          <dt>{t("엔진 종류")}</dt>
          <dd>{variant ?? "?"}</dd>
        </dl>
      )}
    </section>
  );
}
