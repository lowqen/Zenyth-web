#!/usr/bin/env node
/**
 * 엔진 «이력 의존» 탐침 — 같은 국면의 노드 제한 탐색이 **앞서 한 탐색**에 따라 달라지는가.
 *
 *   node bench/sprt/history-probe.mjs <pbrain 실행 파일> [--cwd 폴더] [--nodes 3000,20000]
 *   node bench/sprt/history-probe.mjs --wasm single-simd128 [--wasm-dir out/engine]   (기본은 public/engine 의 앱 WASM)
 *   node bench/sprt/history-probe.mjs --wasm single-simd128 --node-flags "--no-liftoff"   (V8 실행 단계 고정)
 *
 * 왜: 2026-12-06 앱 WASM(1387d113 + 배포 패치)에서 `YXHASHCLEAR` · `RESTART` · `START` 를 보내도, 앞서 다른 국면을
 * 탐색했으면 같은 국면(노드 3,000)의 답이 달라졌다(9,9 / −382 ↔ 6,6 / −447). 처음 띄운 뒤 첫 탐색도 한 번 달랐다.
 * Rapfi-engine/ 의 옛 네이티브(0.43.01)는 이 영향이 없었다. B1h(국면 채점)와 아레나 · 질의 캐시는 «같은 국면 → 같은
 * 값»을 전제하므로, 어느 빌드 · 어느 패치에서 생기는지 가린다(docs/봇-대국-설계.md §2, B1.5 후속).
 * 결과(engine-history.yml): 엔진이 아니라 AVX 없는 x64 에서의 V8 Liftoff 버그였다. `--node-flags "--no-enable-avx --no-enable-avx2"`
 * 로 AVX 있는 기계에서도 재현되고, `--no-liftoff` 면 사라진다.
 *
 * 차례(봇 설정과 같은 1 스레드 · 해시 16MB · 깊이 225 · 수마다 동기화 + YXHASHCLEAR):
 *   A  새로 띄운 엔진: 대상 국면 T 를 4번
 *   B  새로 띄운 엔진: 다른 국면 셋을 노드 60,000 으로 탐색한 뒤 T 를 4번
 *   C  B 에 이어 RESTART 뒤 T 를 2번
 * 판정: 노드 상한마다 A · B · C 의 T 결과(수 · 노드 · 평가)가 모두 같으면 «이력 무관».
 */
import { Engine } from "./engine.mjs";

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const wasm = opt("wasm", null);
const exe = wasm
  ? process.execPath
  : args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
const wasmDir = opt("wasm-dir", null);
/** WASM 을 띄우는 node 의 V8 옵션(예: "--no-liftoff") — 실행 단계별 결과 비교용. */
const nodeFlags = (opt("node-flags", "") ?? "").split(" ").filter(Boolean);
const exeArgs = wasm
  ? [
      ...nodeFlags,
      "bench/sprt/wasm-pbrain.mjs",
      "--variant",
      wasm,
      ...(wasmDir ? ["--dir", wasmDir] : []),
    ]
  : [];
if (!exe) {
  console.error(
    "쓰는 법: node bench/sprt/history-probe.mjs <pbrain> [--cwd 폴더] [--nodes 3000,20000]",
  );
  process.exit(2);
}
const cwd = opt("cwd", undefined);
const nodeLimits = opt("nodes", "3000,20000").split(",").map(Number);
/** 기동 한도(ms) — valgrind 아래에서는 가중치 풀기가 몇 분 걸린다. */
const startTimeoutMs = Number(opt("start-timeout", "120000"));
/** 다른 국면 탐색의 노드(valgrind 에서는 줄인다). */
const otherNodes = Number(opt("other-nodes", "60000"));

const TARGET = "7,7,2\n6,8,1\n8,8,2";
const OTHERS = [
  "7,7,1\n8,7,2\n6,8,1\n9,9,2",
  "3,3,2\n4,4,1\n5,5,2\n10,10,1\n11,9,2",
  "7,7,2\n7,8,1\n8,6,2\n6,9,1\n9,5,2\n5,10,1",
];

async function launch() {
  const e = new Engine({ name: "probe", cmd: exe, args: exeArgs, cwd, startTimeoutMs });
  await e.start({ boardSize: 15, rule: 4, info: ["INFO THREAD_NUM 1"] });
  for (const l of [
    "INFO HASH_SIZE 16384",
    "INFO MAX_DEPTH 225",
    "INFO CAUTION_FACTOR 3",
    "INFO VCTHREAD 0",
  ])
    await e.send(l);
  await e.send("INFO TIMEOUT_TURN 600000");
  await e.send("INFO TIMEOUT_MATCH 0");
  await e.send("INFO SHOW_DETAIL 3");
  let nodes = "?";
  let ev = "?";
  e.tap((l) => {
    const n = /Node (\d+)/.exec(l);
    if (n) nodes = n[1];
    const v = /^INFO EVAL (\S+)/.exec(l);
    if (v) ev = v[1];
  });
  e.search = async (board, n) => {
    await e.sync();
    await e.send("YXHASHCLEAR");
    await e.send(`INFO MAX_NODE ${n}`);
    const w = e.waitFor((l) => /^\d+,\d+$/.test(l), 600_000, "YXNBEST");
    await e.send(`YXBOARD\n${board}\nDONE`);
    await e.send("YXNBEST 6");
    return `${await w} n${nodes} e${ev}`;
  };
  return e;
}

let clean = true;
for (const n of nodeLimits) {
  const a = await launch();
  const A = [];
  for (let i = 0; i < 4; i++) A.push(await a.search(TARGET, n));
  await a.stop();

  const b = await launch();
  for (const o of OTHERS) await b.search(o, otherNodes);
  const B = [];
  for (let i = 0; i < 4; i++) B.push(await b.search(TARGET, n));
  await b.sync();
  const ok = b.waitFor((l) => /^OK/.test(l), 30_000, "RESTART");
  await b.send("RESTART");
  await ok;
  const C = [];
  for (let i = 0; i < 2; i++) C.push(await b.search(TARGET, n));
  await b.stop();

  const all = [...A, ...B, ...C];
  const same = all.every((x) => x === all[0]);
  clean &&= same;
  console.log(`노드 ${n}: ${same ? "이력 무관" : "이력 의존"}`);
  console.log(`  A 새 엔진        ${A.join(" | ")}`);
  console.log(`  B 다른 국면 뒤   ${B.join(" | ")}`);
  console.log(`  C RESTART 뒤     ${C.join(" | ")}`);
}
console.log(clean ? "판정: 이력 무관" : "판정: 이력 의존");
