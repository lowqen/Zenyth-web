import { describe, expect, it } from "vitest";
import { cleanSetup } from "./playSaved";
import { BLIND_CHOICES, DEFAULT_SETUP, blindShown } from "./playTypes";

describe("블라인드 변형(B6)", () => {
  it("보이는 최근 수: 끔이면 null, 모두 숨김이면 0", () => {
    expect(blindShown("off")).toBeNull();
    expect(blindShown(undefined)).toBeNull();
    expect(blindShown("8")).toBe(8);
    expect(blindShown("0")).toBe(0);
    expect(BLIND_CHOICES).toContain(DEFAULT_SETUP.blind);
    expect(DEFAULT_SETUP.blind).toBe("off");
  });

  it("저장된 고르기: 옛 판본(값 없음)과 모르는 값은 끔, 아는 값은 그대로", () => {
    expect(cleanSetup({ ...DEFAULT_SETUP, blind: undefined as never }).blind).toBe("off");
    expect(cleanSetup({ ...DEFAULT_SETUP, blind: "3" as never }).blind).toBe("off");
    expect(cleanSetup({ ...DEFAULT_SETUP, blind: "2" }).blind).toBe("2");
    expect(cleanSetup({ ...DEFAULT_SETUP, category: "beginner" }).category).toBe("beginner");
    expect(cleanSetup({ ...DEFAULT_SETUP, category: "intermediate" }).category).toBe(
      "intermediate",
    );
  });
});
