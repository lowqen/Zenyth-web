/**
 * B1h 속도 실측 — 서버의 vCPU 를 다 채운 상태에서 엔진 하나가 내는 nps 를 잰다(견적의 NpsPerZen2Vcpu 를 고치는 데 쓴다).
 *
 *   node b1h-nps.mjs --engine <pbrain> --positions isa-golden.json [--engines <nproc>] [--nodes 200000,2000000]
 *     [--nbest 6] [--sec 90] [--out nps.json]
 *
 * 국면은 ISA 기준 답(isa-golden.json)의 64국면이다(기보 원본은 쓰지 않는다). 엔진 W 개가 저마다 다른 국면부터
 * 돌아가며 B1h 본 채점과 같은 질의(후보 nbest, 노드 고정, 해시 비움)를 던지고, 노드 설정마다 sec 초가 지나면
 * 새 질의를 멈춘다. 엔진마다 (노드 합 ÷ 질의에 쓴 시간)을 더한 것이 전체 nps 다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { Engine } from "../../bench/sprt/engine.mjs";
import { querier } from "./query";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const exe = resolve(opt("engine")!);
const positions = (
  JSON.parse(readFileSync(resolve(opt("positions")!), "utf8")) as {
    positions: { moves: number[] }[];
  }
).positions.map((p) => p.moves);
const W = Number(opt("engines", "0")) || availableParallelism();
const nodesList = opt("nodes", "200000,2000000")!.split(",").map(Number);
const nbest = Number(opt("nbest", "6"));
const sec = Number(opt("sec", "90"));
const out = opt("out");

const engines = await Promise.all(
  Array.from({ length: W }, async (_, i) => {
    const e = new Engine({ name: `b${i}`, cmd: exe, cwd: dirname(exe), startTimeoutMs: 120_000 });
    await e.start({ boardSize: 15, rule: 4 });
    return { e, q: querier(e) };
  }),
);

const report: Record<string, unknown>[] = [];
for (const nodes of nodesList) {
  const until = Date.now() + sec * 1000;
  const per = await Promise.all(
    engines.map(async ({ q }, w) => {
      let n = 0;
      let ms = 0;
      let k = 0;
      let depth = 0;
      for (let i = w; Date.now() < until; i += W) {
        const t = Date.now();
        const r = await q.search(positions[i % positions.length]!, nodes, nbest);
        ms += Date.now() - t;
        n += r.n;
        depth += r.d;
        k++;
      }
      return { n, ms, k, depth };
    }),
  );
  const nps = per.reduce((s, p) => s + p.n / Math.max(1, p.ms / 1000), 0);
  const k = per.reduce((s, p) => s + p.k, 0);
  const row = {
    nodes,
    nbest,
    engines: W,
    queries: k,
    nps: Math.round(nps),
    npsPerEngine: Math.round(nps / W),
    avgDepth: +(per.reduce((s, p) => s + p.depth, 0) / Math.max(1, k)).toFixed(1),
  };
  report.push(row);
  console.log(
    `노드 ${nodes} · 후보 ${nbest} · 엔진 ${W}: 질의 ${k} · 전체 ${row.nps} nps · 엔진당 ${row.npsPerEngine} nps · 평균 깊이 ${row.avgDepth}`,
  );
}
await Promise.all(engines.map(({ e }) => e.stop()));
if (out) writeFileSync(out, JSON.stringify(report, null, 1));
