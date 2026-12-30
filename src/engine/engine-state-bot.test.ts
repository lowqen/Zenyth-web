import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Placement, ToWorker } from "./engine-types";
import { move } from "../core/model/move";
import { FakeWorker, workers } from "../test/fake-worker";
import { tick } from "../test/wait";

/** 봇 엔진과 분석 엔진이 따로 뜨는가(`engine-set.ts`) — 스토어 → 클라이언트 → 가짜 워커 메시지만 본다. */

let store: typeof import("./engine-state").useEngineStore;
const stones: Placement[] = [{ move: move(7, 7), own: false }];
const baseOf = (w: FakeWorker) =>
  w.posted.find((m): m is Extract<ToWorker, { type: "boot" }> => m.type === "boot")?.engineBaseUrl;
const alive = (analysis: boolean) =>
  workers.filter((w) => !w.terminated && baseOf(w)?.endsWith("/analysis/") === analysis);

beforeAll(async () => {
  vi.stubGlobal("crossOriginIsolated", false);
  vi.stubGlobal("navigator", { hardwareConcurrency: 4 });
  vi.stubGlobal("Worker", FakeWorker);
  store = (await import("./engine-state")).useEngineStore;
  store.getState().configure({
    info: [
      { kind: "info", key: "hash_size", value: 65536 },
      { kind: "info", key: "caution_factor", value: 1 },
    ],
    hashAutoClear: false,
    threads: 4,
  });
});
beforeEach(() => {
  store.getState().botTerminate();
  store.getState().terminate();
});
afterAll(() => vi.unstubAllGlobals());

describe("봇 엔진", () => {
  it("분석 엔진과 따로 뜨고, 봇 설정을 기동 메시지에 싣는다", async () => {
    await store.getState().start();
    expect(store.getState().acquire("bot")).toBeNull();
    store.getState().botPrepare();
    await tick(40);
    expect(alive(true)).toHaveLength(1);
    expect(alive(false)).toHaveLength(1);
    const boot = alive(false)[0]!.posted.find((m) => m.type === "boot");
    const info = Object.fromEntries(
      (boot?.type === "boot" ? (boot.settings ?? []) : []).flatMap((c) =>
        c.kind === "info" ? [[c.key, c.value]] : [],
      ),
    );
    expect(info.thread_num).toBe(1);
    expect(info.hash_size).not.toBe(65536);
    // 이미 맞는 설정은 다시 나가지 않고, 분석 엔진에는 봇 설정이 닿지 않는다.
    expect(alive(false)[0]!.infos()).toEqual([]);
    expect(alive(true)[0]!.infos()).toEqual([]);
    store.getState().release("bot");
  });

  it("봇 읽기는 봇 엔진에만 가고, 분석 엔진을 내려도 살아 있다", async () => {
    await store.getState().start();
    const p = store.getState().botSearch(stones, { nodes: 1000, nbest: 2 });
    await tick(40);
    const bot = alive(false)[0]!;
    expect(bot.posted.some((m) => m.type === "move")).toBe(true);
    expect(alive(true)[0]!.posted.some((m) => m.type === "move")).toBe(false);
    store.getState().terminate();
    expect(bot.terminated).toBe(false);
    store.getState().botTerminate();
    await expect(p).resolves.toBeNull();
    expect(bot.terminated).toBe(true);
    expect(store.getState().botEngine.variant).toBeNull();
  });

  it("리뷰가 엔진을 쥐면 받지 않고, 질의 메모의 범위는 봇 엔진의 판이다", async () => {
    expect(store.getState().acquire("review")).toBeNull();
    await expect(store.getState().botForbidden(stones)).resolves.toBeNull();
    expect(alive(false)).toHaveLength(0);
    store.getState().release("review");
    expect(store.getState().botMemoScope()).toBeNull();
    store.getState().botPrepare();
    await tick(40);
    expect(store.getState().botMemoScope()).toMatch(
      /^engine-1387d113-a6\|[0-9a-f]{64}\|single-simd128[^|]*\|r4\|s15$/,
    );
  });

  it("대국이 끝나 60초 놀면 내려가고, 대국 중에는 놀아도 살아 있다", async () => {
    vi.useFakeTimers();
    try {
      store.getState().acquire("bot");
      store.getState().botPrepare();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(alive(false)).toHaveLength(1);
      store.getState().release("bot");
      await vi.advanceTimersByTimeAsync(59_000);
      expect(alive(false)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(alive(false)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
