import { useEffect, useRef, useState } from "react";
import type { BotDefinition } from "../../core/bots/definition";
import { playBotGame } from "../../core/bots/match";
import { fromKey, moveKey } from "../../core/model/move";
import { storeEnginePort } from "../../engine/bot-port";
import { useEngineStore } from "../../engine/engine-state";
import { t } from "../../i18n/i18n";
import planJson from "./bot-check-plan.json";
import { readJsonPref, writeJsonPref } from "../../data/prefs";

interface PlanGame {
  id: number;
  black: string;
  white: string;
  opening: number[];
  seeds: [number, number];
}
interface Plan {
  engine: string;
  bots: Record<string, BotDefinition>;
  games: PlanGame[];
}
interface Done {
  id: number;
  score: number;
  moves: number[];
  ms: number;
}

const PLAN = planJson as unknown as Plan;
/** 판이 끝날 때마다 남겨 화면이 꺼져도 이어 둔다. 대진(엔진 해시)이 바뀌면 버린다. */
const STORE_KEY = "zenyth.botCheck.v1";

function load(): Done[] {
  try {
    const x = (readJsonPref(STORE_KEY) ?? null) as {
      engine: string;
      games: Done[];
    } | null;
    return x?.engine === PLAN.engine ? x.games : [];
  } catch {
    return [];
  }
}
const save = (games: Done[]) => writeJsonPref(STORE_KEY, { engine: PLAN.engine, games });

/**
 * 기준 폰 확인(`/dev/bot-check`, docs/봇-대국-설계.md §4.4 «같은지 확인»). 메뉴에 없다. 아레나의 `device` 대진표를
 * 이 기기의 엔진으로 같은 씨앗에 두고, 결과를 파일로 내보낸다. PC 에서 `scripts/arena/device.ts compare` 가 CI 결과와
 * 견준다.
 */
export function BotCheckScreen() {
  const [done, setDone] = useState<Done[]>(load);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);
  const stop = useRef(false);
  const variant = useEngineStore((s) => s.botEngine.variant ?? s.engine.variant);
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );

  const run = async () => {
    setFailed(false);
    setRunning(true);
    stop.current = false;
    let lock: { release(): Promise<void> } | null = null;
    try {
      lock =
        (await (
          navigator as Navigator & {
            wakeLock?: { request(k: "screen"): Promise<{ release(): Promise<void> }> };
          }
        ).wakeLock
          ?.request("screen")
          .catch(() => null)) ?? null;
      const s = useEngineStore.getState();
      const engine = storeEnginePort({ botSearch: s.botSearch, botForbidden: s.botForbidden });
      let list = load();
      for (const g of PLAN.games) {
        if (stop.current) break;
        if (list.some((d) => d.id === g.id)) continue;
        const t0 = performance.now();
        const r = await playBotGame({
          black: PLAN.bots[g.black]!,
          white: PLAN.bots[g.white]!,
          opening: g.opening.map((k) => fromKey(k)),
          seeds: g.seeds,
          engine,
        });
        list = [
          ...list,
          {
            id: g.id,
            score: r.score,
            moves: r.moves.map((m) => moveKey(m)),
            ms: Math.round(performance.now() - t0),
          },
        ];
        save(list);
        setDone(list);
      }
    } catch {
      setFailed(true);
    } finally {
      await lock?.release().catch(() => {});
      setRunning(false);
    }
  };

  const exportFile = () => {
    const body = JSON.stringify({ variant, userAgent: navigator.userAgent, games: done });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    a.download = `bot-check-${variant ?? "engine"}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const total = PLAN.games.length;
  const plies = done.reduce((n, d) => {
    const g = PLAN.games.find((x) => x.id === d.id);
    return n + d.moves.length - (g?.opening.length ?? 0);
  }, 0);
  const ms = done.reduce((n, d) => n + d.ms, 0);
  return (
    <section className="panel" data-k="bot-check">
      <h2 className="panel__title">{t("봇 기기 확인")}</h2>
      <p className="panel__hint">
        {t(
          "봇끼리 정해진 {total}판을 이 기기에서 둬요. 30분쯤 걸려요. 화면을 켠 채 두고, 끝나면 내보낸 파일을 보내 주세요",
          { total },
        )}
      </p>
      <div className="panel__actions">
        <button
          type="button"
          className="button--tonal"
          disabled={running || done.length >= total}
          onClick={() => void run()}
        >
          {running
            ? t("두는 중 {done}/{total}", { done: done.length, total })
            : done.length > 0
              ? t("이어 두기")
              : t("시작")}
        </button>
        {running && (
          <button type="button" className="button--tonal" onClick={() => (stop.current = true)}>
            {t("멈추기")}
          </button>
        )}
        <button
          type="button"
          className="button--tonal"
          disabled={running || done.length === 0}
          onClick={exportFile}
        >
          {t("내보내기")}
        </button>
        <button
          type="button"
          className="button--tonal"
          disabled={running || done.length === 0}
          onClick={() => {
            save([]);
            setDone([]);
          }}
        >
          {t("지우기")}
        </button>
      </div>
      {failed && <p className="panel__hint">{t("엔진을 쓸 수 없어 멈췄어요")}</p>}
      <dl className="panel__hint" data-k="bot-check-result">
        <dt>{t("둔 판")}</dt>
        <dd>{`${done.length} / ${total}`}</dd>
        <dt>{t("한 수 평균(초)")}</dt>
        <dd>{plies > 0 ? (ms / plies / 1000).toFixed(2) : "—"}</dd>
        <dt>{t("엔진 종류")}</dt>
        <dd>{variant ?? "?"}</dd>
      </dl>
    </section>
  );
}
