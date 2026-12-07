/**
 * B1h ISA 동치 검사 — 엔진 빌드(sse · avx2 · avx512vnni, 리눅스 · 윈도)가 B1h 질의에 **비트 단위로 같은 답**을 내는가.
 *
 *   pnpm exec tsx scripts/b1h/isa-check.ts --engine <pbrain> --out isa.json [--compare golden.json]
 *
 * 국면 64개: `bench/sprt/openings-balanced.json` 의 5수 개시에서 엔진 최선수(노드 3,000)로 2~20수를 더 둔 판이다
 * (기보 원본은 쓰지 않는다 — CI 에서 돈다). 각 국면을 B1h 본 채점과 같은 질의(후보 6, 앞 8개는 노드 200,000,
 * 나머지는 20,000)로 묻고 수 · 값 · 깊이 · 노드를 모두 남긴다. 늘이는 수도 엔진이 고르므로 어긋남이 있으면
 * 그 뒤 국면까지 갈라져 크게 드러난다.
 *
 * `--compare` 를 주면 기준 파일과 견줘 다르면 종료 코드 1. CI 는 sse 결과를 기준으로 삼아 릴리스에 싣고,
 * 임대 서버는 띄울 때 자기 빌드로 다시 돌려 같아야 채점을 시작한다.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../../bench/sprt/engine.mjs";
import { moveKey } from "../../src/core/model/move";
import type { SearchRec } from "./common";
import { querier } from "./query";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const exe = resolve(opt("engine")!);
const out = opt("out");
const compare = opt("compare");
const openingsPath = opt(
  "openings",
  resolve(dirname(fileURLToPath(import.meta.url)), "../../bench/sprt/openings-balanced.json"),
)!;

interface IsaResult {
  engine: { file: string; sha256: string; about: string | null };
  positions: { moves: number[]; rec: SearchRec }[];
}

const openings = (
  JSON.parse(readFileSync(openingsPath, "utf8")) as { openings: { moves: [number, number][] }[] }
).openings;
const e = new Engine({ name: "isa", cmd: exe, cwd: dirname(exe), startTimeoutMs: 60_000 });
await e.start({ boardSize: 15, rule: 4 });
const q = querier(e);
const t0 = Date.now();
const result: IsaResult = {
  engine: {
    file: exe.split(/[\\/]/).pop()!,
    sha256: createHash("sha256").update(readFileSync(exe)).digest("hex"),
    about: e.about,
  },
  positions: [],
};
for (let i = 0; i < 64; i++) {
  const moves = openings[i % openings.length]!.moves.map(([x, y]) => moveKey({ x, y }));
  const ext = 2 + ((i * 7) % 19);
  for (let k = 0; k < ext; k++) {
    const r = await q.search(moves, 3000, 1);
    if (r.b < 0 || moves.includes(r.b) || r.c[0]?.[2]) break;
    moves.push(r.b);
  }
  const rec = await q.search(moves, i < 8 ? 200_000 : 20_000, 6);
  result.positions.push({ moves, rec });
}
await e.stop();
const sec = ((Date.now() - t0) / 1000).toFixed(1);
if (out) writeFileSync(out, JSON.stringify(result, null, 1));

if (compare) {
  const base = JSON.parse(readFileSync(compare, "utf8")) as IsaResult;
  // 엔진이 찍는 노드 수(n)는 견주지 않는다 — 같은 탐색이어도 마지막 통계 줄을 찍는 시점에 따라 몇 개씩 흔들린다
  // (2026-12-07 같은 빌드 두 번: 수 · 값 · 깊이는 같고 n 만 ±6). 수순을 늘이는 수도 엔진이 고르므로 어긋나면 크게 드러난다.
  const key = (p: IsaResult["positions"][number] | undefined) =>
    JSON.stringify(p ? { moves: p.moves, rec: { ...p.rec, n: 0 } } : null);
  const diffs: string[] = [];
  let nDiff = 0;
  for (let i = 0; i < 64; i++) {
    const a = key(base.positions[i]);
    const b = key(result.positions[i]);
    if (a !== b) diffs.push(`#${i}: 기준 ${a.slice(0, 160)} ≠ ${b.slice(0, 160)}`);
    else if (base.positions[i]!.rec.n !== result.positions[i]!.rec.n) nDiff++;
  }
  if (diffs.length) {
    console.log(
      `ISA 검사 실패 (${result.engine.file}, ${sec}초): 64국면 중 ${diffs.length}개 다름`,
    );
    for (const d of diffs.slice(0, 5)) console.log(`  ${d}`);
    process.exit(1);
  }
  console.log(
    `ISA 검사 통과 (${result.engine.file} = ${base.engine.file}, 64국면 같음${nDiff ? ` · 노드 수만 다름 ${nDiff}` : ""}, ${sec}초)`,
  );
} else {
  console.log(`ISA 결과 (${result.engine.file}, ${sec}초) → ${out ?? "(저장 안 함)"}`);
}
