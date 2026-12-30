import type { Move } from "../core/model/move";
import { BOT_NODE_CAP } from "../core/bots/engine-port";
import { BootAbortedError, type BootInfo, type EngineClient } from "./engine-client";
import type { AnalysisSnapshot, EngineCommand, Placement } from "./engine-types";

/**
 * 봇 대국의 엔진(`engine-set.ts` 의 `bot`) — 분석 엔진과 따로 뜨는 워커 하나. 엔진 스토어가 만들어 `botSearch` ·
 * `botForbidden` · `botPrepare` 를 넘긴다. 데스크톱(네이티브)에는 쓰지 않는다.
 *
 * 대국을 시작할 때 뜨고, 대국이 끝나 놀기 시작하면 `idleMs` 뒤에 내려간다(메모리 54MB + 해시).
 */
export interface BotEngineDeps {
  /** 클라이언트를 만든다. 사건은 받는 쪽(스토어)이 콘솔 · 오류로 잇고, 뜬 소식은 `onBooted` 로 넘겨받는다. */
  create: (onBooted: (info: BootInfo) => void) => EngineClient;
  start: (c: EngineClient) => Promise<void>;
  /** 이 노드 수의 봇 설정 전부(`INFO`, 스레드 1 포함). */
  settings: (nodes: number) => readonly EngineCommand[];
  onFailed: (e: unknown) => void;
  onChange: (info: BootInfo | null) => void;
  /** 대국이 엔진을 쥐고 있는가 — 그동안은 놀아도 내리지 않는다. */
  held: () => boolean;
  idleMs: number;
}

export interface BotEngine {
  search(
    stones: readonly Placement[],
    opts: { nodes: number; nbest: number },
    allowed: () => boolean,
  ): Promise<AnalysisSnapshot | null>;
  forbidden(stones: readonly Placement[], allowed: () => boolean): Promise<readonly Move[] | null>;
  prepare(): void;
  stop(): void;
  terminate(): void;
  /** 쥔 쪽이 놓았다 — 노는 시간을 세기 시작한다. */
  idle(): void;
}

export function createBotEngine(deps: BotEngineDeps): BotEngine {
  let client: EngineClient | null = null;
  /** 이 엔진에 마지막으로 보낸 `INFO` 값 — 바뀐 것만 보낸다. */
  const sent = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = 0;

  const remember = (cmds: readonly EngineCommand[]) => {
    for (const c of cmds) if (c.kind === "info") sent.set(c.key, String(c.value));
  };

  const ensure = (): EngineClient => {
    if (client) return client;
    const c = deps.create((info) => {
      if (client !== c) return;
      // 기동 메시지에 실린 설정은 이미 들어갔다(멈춘 멀티를 다시 띄웠을 때도 같다).
      sent.clear();
      remember(info.settings);
      deps.onChange(info);
    });
    client = c;
    return c;
  };

  const terminate = () => {
    clearTimeout(timer);
    const c = client;
    client = null;
    sent.clear();
    c?.terminate();
    if (c) deps.onChange(null);
  };

  const idle = () => {
    clearTimeout(timer);
    if (!client) return;
    timer = setTimeout(() => {
      if (!deps.held() && pending === 0) terminate();
    }, deps.idleMs);
  };

  /** 띄워서 쓸 수 있는 클라이언트. 띄우지 못했거나 그 사이 내려갔으면 null. */
  const ready = async (): Promise<EngineClient | null> => {
    clearTimeout(timer);
    const c = ensure();
    try {
      if (c.currentStatus === "idle" || c.currentStatus === "error") await deps.start(c);
      else if (c.currentStatus === "starting") await c.whenReady();
    } catch (e) {
      if (!(e instanceof BootAbortedError) && client === c) deps.onFailed(e);
      return null;
    }
    return client === c ? c : null;
  };

  const configure = (c: EngineClient, nodes: number) => {
    const fresh = deps
      .settings(nodes)
      .filter((x) => x.kind !== "info" || sent.get(x.key) !== String(x.value));
    if (fresh.length) c.send(...fresh);
    remember(fresh);
  };

  const using = async <T>(f: () => Promise<T | null>): Promise<T | null> => {
    pending++;
    try {
      return await f();
    } finally {
      pending--;
      idle();
    }
  };

  return {
    search: (stones, opts, allowed) =>
      using(async () => {
        const c = await ready();
        if (!c || !allowed()) return null;
        configure(c, opts.nodes);
        return c.botSearch(stones, { nbest: opts.nbest });
      }),
    forbidden: (stones, allowed) =>
      using(async () => {
        const c = await ready();
        return c && allowed() ? c.botForbidden(stones) : null;
      }),
    prepare: () => {
      void using(async () => {
        const c = await ready();
        // 읽는 중이면 그 질의가 이미 맞춰 보냈다.
        if (c && c.currentStatus === "ready") configure(c, BOT_NODE_CAP);
        return null;
      });
    },
    stop: () => client?.stop(),
    terminate,
    idle,
  };
}
