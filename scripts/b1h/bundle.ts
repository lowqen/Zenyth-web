/**
 * B1h 서버용 묶음 — 임대 서버에는 node 만 있으면 되게 채점 · ISA 검사 · 이력 탐침을 한 파일씩 묶는다.
 *
 *   pnpm exec tsx scripts/b1h/bundle.ts [--out work/b1h/deploy]
 *
 * 만드는 것: b1h-run.mjs · b1h-isa.mjs · b1h-probe.mjs · b1h-nps.mjs · openings-balanced.json · server/*.sh(tools/b1h/server 복사)
 * 기보 · 계획 · 엔진은 넣지 않는다(`tools/b1h/vast-b1h.ps1 up` 이 따로 싣는다).
 */
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const i = process.argv.indexOf("--out");
const out = resolve(i >= 0 ? process.argv[i + 1]! : join(REPO, "work/b1h/deploy"));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "warning",
  // ESM 묶음 안에서 CommonJS 의존(있다면)이 require 를 쓸 수 있게.
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
} as const;
await build({
  ...common,
  entryPoints: [join(REPO, "scripts/b1h/run.ts")],
  outfile: join(out, "b1h-run.mjs"),
});
await build({
  ...common,
  entryPoints: [join(REPO, "scripts/b1h/isa-check.ts")],
  outfile: join(out, "b1h-isa.mjs"),
});
await build({
  ...common,
  entryPoints: [join(REPO, "scripts/b1h/nps-bench.ts")],
  outfile: join(out, "b1h-nps.mjs"),
});
await build({
  ...common,
  entryPoints: [join(REPO, "bench/sprt/history-probe.mjs")],
  outfile: join(out, "b1h-probe.mjs"),
});
cpSync(join(REPO, "bench/sprt/openings-balanced.json"), join(out, "openings-balanced.json"));
cpSync(join(REPO, "tools/b1h/server"), join(out, "server"), { recursive: true });
console.log(`B1h 묶음 → ${out}`);
