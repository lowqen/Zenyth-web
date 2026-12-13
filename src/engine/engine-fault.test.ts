import { afterEach, describe, expect, it } from "vitest";
import { registerEnglish, setLangForTest, t } from "../i18n/i18n";
import { EN } from "../i18n/en";

registerEnglish(EN);
import { EngineFault, fault, fillFault } from "./engine-fault";

afterEach(() => setLangForTest("ko"));

describe("엔진 오류 열쇠", () => {
  const timeout = fault("{what}: {ms}ms 안에 답이 없습니다", {
    what: fault("{variant} 기동 핸드셰이크(START)", { variant: "multi-simd128" }),
    ms: 15000,
  });

  it("Error 의 글은 원문을 채운 한국어다(콘솔 · 옛 경로)", () => {
    expect(new EngineFault(timeout).message).toBe(
      "multi-simd128 기동 핸드셰이크(START): 15000ms 안에 답이 없습니다",
    );
  });

  it("화면은 끼운 문구까지 고른 언어로 옮긴다", () => {
    setLangForTest("en");
    expect(fillFault(timeout, (ko) => t(ko))).toBe(
      "multi-simd128 startup handshake (START): no reply within 15000ms",
    );
  });

  it("워커 메시지로 복제할 수 있는 평범한 값이다", () => {
    expect(structuredClone(timeout)).toEqual(timeout);
  });
});
