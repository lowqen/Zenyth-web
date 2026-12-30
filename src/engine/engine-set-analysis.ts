/** 분석 엔진 번들의 표지 — `engine-worker-analysis*.ts` 가 **맨 먼저** 불러온다(`engine-set.ts`). */
(globalThis as { __RAPFI_ENGINE_SET__?: string }).__RAPFI_ENGINE_SET__ = "analysis";

export {};
