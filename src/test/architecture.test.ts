import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join, normalize, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 모듈 경계 — 리팩토링 2단계(2026-12-13)에서 정한 두 규칙이 깨지지 않게 지킨다.
 *
 *   1. 아래 층은 위 층을 모른다. `core`(규칙 · 모델)는 `i18n` 말고 앱의 어느 층도 들이지 않고, `engine` · `data` 는
 *      화면(`features` · `app` · `components`)을 들이지 않는다. 화면 코드가 섞이면 워커 번들 · 아레나 스크립트가
 *      React · 스토어를 끌고 간다.
 *   2. 런타임 import 고리가 없다. 고리는 모듈 평가 순서에 따라 `undefined` 를 읽는 버그가 된다(타입만 쓰는
 *      `import type` 은 지워지므로 세지 않는다).
 */

const ROOT = join(process.cwd(), "src");

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** 상대 import 를 파일로 푼다. 파일이 아니면(JSON · CSS · 바깥 자료) `null`. */
function resolve(from: string, spec: string): string | null {
  const base = normalize(join(dirname(from), spec));
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")])
    if (/\.(ts|tsx)$/.test(c) && existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

const IMPORT = /^(?:import|export)\s+(type\s+)?(?:[^;'"]*?\sfrom\s+)?["'](\.{1,2}\/[^"']+)["']/gm;
const DYNAMIC = /import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

const files = sources(ROOT);
const graph = new Map<string, { runtime: Set<string>; all: Set<string> }>();
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const runtime = new Set<string>();
  const all = new Set<string>();
  for (const m of text.matchAll(IMPORT)) {
    const t = resolve(f, m[2]!);
    if (!t) continue;
    all.add(t);
    if (!m[1]) runtime.add(t);
  }
  for (const m of text.matchAll(DYNAMIC)) {
    const t = resolve(f, m[1]!);
    if (t) all.add(t);
  }
  graph.set(f, { runtime, all });
}

const layerOf = (f: string) =>
  relative(ROOT, f)
    .split(sep)[0]!
    .replace(/\.tsx?$/, "");
const rel = (f: string) => relative(process.cwd(), f).split(sep).join("/");

/** 층마다 들여도 되는 다른 층. 여기 없는 층(`features` · `app` · `main`)은 무엇이든 들인다. */
const ALLOWED: Record<string, readonly string[]> = {
  core: ["i18n"],
  i18n: ["data"],
  data: ["core", "i18n"],
  engine: ["core", "i18n", "data"],
  components: ["core", "i18n", "data"],
  test: ["core", "engine", "data", "i18n"],
};

describe("모듈 경계", () => {
  it("파일을 읽었다", () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it("아래 층은 위 층을 들이지 않는다", () => {
    const bad: string[] = [];
    for (const [f, { all }] of graph) {
      const from = layerOf(f);
      const ok = ALLOWED[from];
      if (!ok) continue;
      for (const t of all) {
        const to = layerOf(t);
        if (to !== from && !ok.includes(to)) bad.push(`${rel(f)} → ${rel(t)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("런타임 import 고리가 없다", () => {
    // Tarjan 의 강한 연결 요소 — 둘 이상이 묶인 요소가 고리다.
    let next = 0;
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const cycles: string[][] = [];
    const visit = (v: string) => {
      index.set(v, next);
      low.set(v, next);
      next++;
      stack.push(v);
      onStack.add(v);
      for (const w of graph.get(v)?.runtime ?? []) {
        if (!graph.has(w)) continue;
        if (!index.has(w)) {
          visit(w);
          low.set(v, Math.min(low.get(v)!, low.get(w)!));
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
      if (low.get(v) === index.get(v)) {
        const c: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          c.push(rel(w));
        } while (w !== v);
        if (c.length > 1) cycles.push(c.sort());
      }
    };
    for (const v of graph.keys()) if (!index.has(v)) visit(v);
    expect(cycles).toEqual([]);
  });
});
