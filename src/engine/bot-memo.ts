import { BOT_ENGINE, type BotPlacement, type EngineSearchResult } from "../core/bots/engine-port";
import { db, type BotMemoRow } from "../data/db";

/**
 * 봇 엔진 질의 메모(3단계 A1). 봇 질의는 해시를 비우고 1 스레드 · 노드 상한으로 읽으므로, 같은 엔진에 같은
 * 질의를 하면 늘 같은 답이 나온다. 그래서 한 번 읽은 답을 담아 두면 다시 읽지 않아도 봇의 수가 그대로다.
 * 초반 가드(`policy.ts` `OPENING_GUARD`)가 8수까지 한 수에 탐색을 여러 번 돌려 A16 에서 3~4초가 걸리는데,
 * 자주 나오는 초반 · 백 봇의 2수 · 무르고 다시 둔 수가 여기서 바로 답한다.
 *
 * **키는 질의 그대로다.** 범위(엔진 릴리스 · 가중치 · WASM 변형 · 규칙 · 판 크기, `botMemoScope`), 봇 엔진 설정
 * (`BOT_ENGINE`), 노드(엔진이 받는 정수), 후보 수, 수순(돌 순서 · 차례 쪽 · PASS)이다. 대칭으로 접지 않는다:
 * 대칭끼리 탐색이 0.6 로짓까지 갈렸다(docs/봇-대국-설계.md §8).
 *
 * 담지 않는 것: 노드 상한 전에 끊긴 읽기(`partial`), 네이티브 엔진(범위가 `null`). 기기 성능 · 엔진 검증 도구
 * (`/dev/node-cap` · `/dev/bot-check` · 봇 기보 점검)는 메모 없는 포트를 쓴다. 측정이 메모로 건너뛰면 안 된다.
 */

/** 키 모양이나 담는 값이 바뀌면 올린다. 옛 줄은 키가 달라 다시 쓰이지 않고 오래된 순으로 치워진다. */
const MEMO_VERSION = 1;
/** 메모리에 두는 질의 수. 한 줄이 후보 몇 개라 2,000 줄도 1MB 안팎이다. */
const MEMORY_MAX = 2_000;
/** IndexedDB 에 남기는 수순 길이 상한. 그 뒤 국면은 판마다 거의 겹치지 않는다(무르기는 메모리가 받는다). */
export const PERSIST_MAX_PLY = 12;
/** IndexedDB 줄 수 상한. 넘으면 오래 안 쓴 것부터 지운다. */
const PERSIST_MAX = 5_000;

/** 오래 남기는 곳. 앱은 IndexedDB, 시험은 가짜. */
export interface BotMemoStore {
  get(key: string): Promise<BotMemoRow | undefined>;
  put(row: BotMemoRow): Promise<void>;
  /** 줄 수가 `max` 를 넘으면 `at` 이 오래된 것부터 지운다. */
  trim(max: number): Promise<void>;
}

export interface BotMemo {
  get(key: string, ply: number): Promise<EngineSearchResult | undefined>;
  put(key: string, ply: number, value: EngineSearchResult): void;
}

export function memoKey(
  scope: string,
  stones: readonly BotPlacement[],
  opts: { nodes: number; nbest: number },
): string {
  // 노드는 엔진이 받는 값(`botInfoPairs` 와 같은 반올림)으로. 세기 손잡이가 연속이라 소수가 온다.
  const nodes = Math.max(1, Math.round(opts.nodes));
  const seq = stones.map((p) => `${p.own ? "o" : "x"}${p.move.x},${p.move.y}`).join(";");
  const engine = `${BOT_ENGINE.threads}.${BOT_ENGINE.hashKb}.${BOT_ENGINE.cautionFactor}.${BOT_ENGINE.vcThread}`;
  return `v${MEMO_VERSION}|${scope}|${engine}|n${nodes}|b${opts.nbest}|${seq}`;
}

const copy = (r: EngineSearchResult): EngineSearchResult => ({
  candidates: r.candidates.map((c) => ({
    move: { x: c.move.x, y: c.move.y },
    ev: c.ev,
    mate: c.mate,
  })),
  best: r.best ? { x: r.best.x, y: r.best.y } : null,
});

export function createBotMemo(store: BotMemoStore | null): BotMemo {
  const mem = new Map<string, EngineSearchResult>();
  let trimmed = false;
  const remember = (key: string, value: EngineSearchResult) => {
    mem.delete(key);
    mem.set(key, value);
    if (mem.size > MEMORY_MAX) mem.delete(mem.keys().next().value!);
  };
  return {
    async get(key, ply) {
      const hit = mem.get(key);
      if (hit) {
        remember(key, hit);
        return copy(hit);
      }
      if (!store || ply > PERSIST_MAX_PLY) return undefined;
      const row = await store.get(key).catch(() => undefined);
      if (!row) return undefined;
      remember(key, row.value);
      void store.put({ ...row, at: Date.now() }).catch(() => undefined);
      return copy(row.value);
    },
    put(key, ply, value) {
      const v = copy(value);
      remember(key, v);
      if (!store || ply > PERSIST_MAX_PLY) return;
      void store
        .put({ key, value: v, at: Date.now() })
        .then(() => {
          if (trimmed) return;
          trimmed = true;
          return store.trim(PERSIST_MAX);
        })
        .catch(() => undefined);
    },
  };
}

function idbStore(): BotMemoStore | null {
  const d = db();
  if (!d) return null;
  return {
    get: (key) => d.botMemo.get(key),
    put: async (row) => {
      await d.botMemo.put(row);
    },
    trim: async (max) => {
      const n = await d.botMemo.count();
      if (n <= max) return;
      const old = await d.botMemo
        .orderBy("at")
        .limit(n - max)
        .primaryKeys();
      await d.botMemo.bulkDelete(old);
    },
  };
}

let shared: BotMemo | null = null;

/** 앱이 함께 쓰는 메모(봇 대국만). */
export function appBotMemo(): BotMemo {
  shared ??= createBotMemo(idbStore());
  return shared;
}
