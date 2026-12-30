import { describe, expect, it } from "vitest";
import manifest from "./engine-manifest-analysis.json";
import botManifest from "./engine-manifest.json";

/** 분석 엔진 번들의 엔진 스레드는 분석 엔진의 글루를 읽는다. 봇 엔진의 것을 읽으면 스레드가 서지 않는다. */
describe("pthread 가드 — 분석 엔진 번들", () => {
  it("em-pthread 로 열리면 analysis/ 의 글루를 그 판 표시로 읽는다", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const imported: string[] = [];
    g.self = g;
    g.name = "em-pthread";
    g.location = { href: "https://rapfi.example/assets/engine-worker-analysis-relaxed-abc.js" };
    g.importScripts = (url: string) => imported.push(url);

    await import("./engine-worker-analysis-relaxed");

    expect(imported).toEqual([
      "https://rapfi.example/engine/analysis/rapfi-multi-simd128-relaxed.js?v=" +
        encodeURIComponent(manifest.tag),
    ]);
  });

  it("두 엔진의 가중치는 같은 파일이고 판은 다르다", () => {
    expect(manifest.data).toEqual(botManifest.data);
    expect(manifest.tag).not.toBe(botManifest.tag);
  });
});
