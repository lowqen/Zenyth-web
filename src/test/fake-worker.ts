import type { EngineCommand, FromWorker, ToWorker } from "../engine/engine-types";

type Boot = Extract<ToWorker, { type: "boot" }>;

/** 기동 메시지에 대한 «떴다» 답. */
export function bootedReply(
  m: Boot,
  over: Partial<Extract<FromWorker, { type: "booted" }>> = {},
): FromWorker {
  return {
    type: "booted",
    version: m.variant,
    bootMs: 1,
    about: {},
    threaded: m.variant.startsWith("multi"),
    maxThreads: 256,
    weights: { source: "cache", ms: 0 },
    warmupMs: m.warmupMs ?? null,
    ...over,
  };
}

/** 지금까지 만든 가짜 워커(만든 순서). 시험 파일마다 따로다(vitest 가 파일마다 모듈을 새로 읽는다). */
export const workers: FakeWorker[] = [];

/**
 * 엔진 스토어 시험의 가짜 워커 — 기동에만 5ms 뒤 답하고, 받은 메시지는 `posted` 에 쌓는다.
 * `vi.stubGlobal("Worker", FakeWorker)` 로 끼운다. 스토어 → 클라이언트 → 워커 메시지만 본다.
 */
export class FakeWorker {
  posted: ToWorker[] = [];
  onmessage: ((ev: { data: FromWorker }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(m: ToWorker) {
    this.posted.push(m);
    if (m.type !== "boot") return;
    setTimeout(() => this.onmessage?.({ data: bootedReply(m) }), 5);
  }
  terminate() {
    this.terminated = true;
  }
  /** 마지막 탐색 요청을 끝낸다(대기로). */
  finish(mode: "analyze" | "move") {
    const id = this.posted.filter((m) => m.type === "search" || m.type === "move").length;
    this.onmessage?.({
      data: { type: "searchDone", id, mode, reason: "stopped", elapsedMs: 1 },
    });
  }
  /** 보낸 `info` 명령. */
  infos(): EngineCommand[] {
    return this.posted
      .flatMap((m) => (m.type === "send" ? m.commands : []))
      .filter((c) => c.kind === "info");
  }
}
