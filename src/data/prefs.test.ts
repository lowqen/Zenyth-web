import { afterEach, describe, expect, it, vi } from "vitest";
import { readJsonPref, readPref, writeJsonPref, writePref } from "./prefs";

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

const blocked = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("화면 기억(localStorage)", () => {
  it("저장소가 없으면(node) 읽기는 null, 쓰기는 false", () => {
    expect(readPref("k")).toBeNull();
    expect(writePref("k", "v")).toBe(false);
  });

  it("쓰고 읽고, null 이면 지운다", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    expect(writePref("k", "v")).toBe(true);
    expect(readPref("k")).toBe("v");
    writePref("k", null);
    expect(readPref("k")).toBeNull();
  });

  it("JSON 은 깨졌으면 null 이다", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    expect(writeJsonPref("j", { a: 1 })).toBe(true);
    expect(readJsonPref("j")).toEqual({ a: 1 });
    writePref("j", "{broken");
    expect(readJsonPref("j")).toBeNull();
  });

  it("막힌 저장소(사생활 보호 · 꽉 참)는 던지지 않는다", () => {
    vi.stubGlobal("localStorage", blocked);
    expect(readPref("k")).toBeNull();
    expect(writePref("k", "v")).toBe(false);
    expect(writeJsonPref("k", 1)).toBe(false);
  });
});
