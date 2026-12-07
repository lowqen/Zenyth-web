/**
 * B1h 채점 계획 — WHR 이 붙은 렌주 대국(`whr_repro.py` 의 whr-games.tsv)마다 첫 채점 수 번호를 정하고 청크로 나눈다.
 *
 *   pnpm exec tsx scripts/b1h/plan.ts --rif ../renjunet_v10_20261205.rif --whr work/b1h/whr-games.tsv --out work/b1h/plan.json
 *     [--limit 200] [--chunk 200] [--nodes 200000]
 *
 * 첫 채점 수 번호 = max(minPly, 둔 뒤 국면이 기보 전체(렌주 분류 모든 판)에서 bookMin 번 미만 나오는 첫 수).
 * 앞의 다섯 수는 개시 협상이고, 많이 둔 수는 실력보다 외운 북이다(§5 «정보 없는 국면 빼기»).
 * 판 순서는 판 id 해시로 섞는다 — 예산으로 중간에 멈춰도 끝난 청크가 고른 무작위 표본이 된다.
 * 계획 파일에는 판 id 와 수 번호만 담는다(git 에 올리지 않는 work/ 아래).
 */
import { writeFileSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { ZobristScanner } from "../../src/core/rif/zobrist";
import { DEFAULT_PARAMS, PLAN_VERSION, SALT, mix32, type B1hPlan } from "./common";
import { gameCells, gameIndex, loadRif } from "./rif-load";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};

const rifPath = opt("rif")!;
const whrPath = opt("whr")!;
const outPath = opt("out", "work/b1h/plan.json")!;
const limit = Number(opt("limit", "0"));
const chunkGames = Number(opt("chunk", "200"));
const params = { ...DEFAULT_PARAMS, nodes: Number(opt("nodes", String(DEFAULT_PARAMS.nodes))) };
if (!rifPath || !whrPath) throw new Error("--rif 와 --whr 를 주세요");

const t0 = Date.now();
const rif = await loadRif(rifPath, { sha: true });
const idx = gameIndex(rif);
const g = rif.games;

// 북 빈도: 렌주 분류 모든 판의 접두 국면(둔 뒤) — 53비트로 접은 정규 해시.
const freq = new Map<number, number>();
const z = new ZobristScanner(15);
const key = () => z.hi * 2097152 + (z.lo >>> 11);
for (let i = 0; i < g.count; i++) {
  if (rif.ruleCategories.get(g.rule[i]!) !== 1) continue;
  const cells = gameCells(rif, i);
  z.reset();
  for (let p = 0; p < Math.min(cells.length, params.bookMaxPly); p++) {
    z.push(cells[p]!);
    z.canonical();
    const k = key();
    freq.set(k, (freq.get(k) ?? 0) + 1);
  }
}

// WHR 대상 판
const lines = readFileSync(whrPath, "utf8").trim().split("\n").slice(1);
let picked: [number, number][] = [];
let positions = 0;
let missing = 0;
let tooShort = 0;
let bookPlies = 0;
for (const line of lines) {
  const id = Number(line.slice(0, line.indexOf("\t")));
  const i = idx.get(id);
  if (i === undefined) {
    missing++;
    continue;
  }
  const cells = gameCells(rif, i);
  z.reset();
  let from = params.minPly;
  for (let p = 0; p < Math.min(cells.length, params.bookMaxPly); p++) {
    z.push(cells[p]!);
    z.canonical();
    if (p >= from && (freq.get(key()) ?? 0) >= params.bookMin) from = p + 1;
    else if (p >= from) break;
  }
  bookPlies += Math.max(0, Math.min(from, cells.length) - params.minPly);
  if (from >= cells.length) {
    tooShort++;
    continue;
  }
  picked.push([id, from]);
  positions += cells.length - from;
}
picked.sort((a, b) => mix32(a[0], SALT.order) - mix32(b[0], SALT.order) || a[0] - b[0]);
if (limit > 0) {
  picked = picked.slice(0, limit);
  positions = picked.reduce((s, [id, from]) => s + g.moveLen[idx.get(id)!]! - from, 0);
}

const chunks: B1hPlan["chunks"] = [];
for (let k = 0; k * chunkGames < picked.length; k++)
  chunks.push({ id: k, games: picked.slice(k * chunkGames, (k + 1) * chunkGames) });

const plan: B1hPlan = {
  version: PLAN_VERSION,
  rif: { file: basename(rifPath), date: rif.date, sha256: rif.sha256! },
  created: new Date().toISOString(),
  params,
  games: picked.length,
  positions,
  chunks,
};
writeFileSync(outPath, JSON.stringify(plan));
console.log(
  `계획 ${((Date.now() - t0) / 1000).toFixed(1)}초 · WHR 판 ${lines.length} (수순 없는 결과 기록 ${missing}) · ` +
    `채점 판 ${picked.length} · 국면 ${positions} · 북으로 뺀 수 ${bookPlies} · 남는 수 없음 ${tooShort} · ` +
    `청크 ${chunks.length} → ${outPath}`,
);
