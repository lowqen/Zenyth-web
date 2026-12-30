import botManifest from "./engine-manifest.json";
import analysisManifest from "./engine-manifest-analysis.json";

/**
 * 앱에는 WASM 엔진이 두 벌 있다(2026-12-30 사용자 결정, docs/engineering-notes.md §16).
 *
 *  - `bot`      봇 대국. 레이팅을 잰 판 그대로다. 바꾸면 봇 레이팅을 다시 재야 한다.
 *  - `analysis` 분석 · 리뷰 · 증명 · DB. upstream 을 따라가고 ZDB(`.zdb`)를 읽고 쓴다.
 *
 * 가중치(`rapfi.data`, 20MB)는 두 벌이 바이트까지 같아 **파일 하나를 같이 쓴다**(`verify-engine.ts` 가 본다).
 * 데스크톱의 네이티브 엔진에는 이 구분이 없다.
 */
export type EngineSet = "bot" | "analysis";

export interface EngineManifest {
  tag: string;
  upstream: string;
  data: { file: string; size: number; sha256: string };
  variants: string[];
}

export const ENGINE_MANIFESTS: Readonly<Record<EngineSet, EngineManifest>> = {
  bot: botManifest,
  analysis: analysisManifest,
};

/** 산출물이 사는 곳 — 분석 엔진은 엔진 기본 경로 아래 `analysis/`. */
export const engineSetPath = (set: EngineSet): string => (set === "analysis" ? "analysis/" : "");

/**
 * 이 워커 번들이 어느 엔진의 것인가. 엔진 스레드에게는 기동 메시지가 오지 않아 번들이 스스로 알아야 한다
 * (`engine-worker-analysis*.ts` 가 먼저 심는다).
 */
export function bundleEngineSet(): EngineSet {
  return (globalThis as { __RAPFI_ENGINE_SET__?: EngineSet }).__RAPFI_ENGINE_SET__ ?? "bot";
}
