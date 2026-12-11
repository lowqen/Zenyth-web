/**
 * B1h 집계 1단계 — 채점 결과(청크) · 원본 rif · WHR 을 합쳐 국면 특징표를 만든다(`features.ts`).
 *
 *   pnpm exec tsx scripts/b1h/extract.ts --rif ../renjunet_v10_20261205.rif --plan work/b1h/plan-3m.json \
 *     --results work/b1h/out-3m --whr work/b1h/whr-games.tsv --out work/b1h/agg
 *
 * 깊이 표본(600만 · 1200만 노드, 옛 엔진)이 있는 국면은 후보 목록째 `samples.jsonl` 에 따로 둔다.
 * 계획과 결과가 어긋나면(빠진 판 · 겹친 판 · 다른 시작 수 · 섞인 엔진) 멈춘다.
 */
import {
  createReadStream,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeSync,
  closeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Grid, colorToMove } from "../../src/core/bots/grid";
import { MATE_VALUE } from "../../src/core/bots/values";
import { fromKey } from "../../src/core/model/move";
import type { B1hPlan, GameRec, SearchRec } from "./common";
import { FLAG, NBEST, NONE, THREAT, writeFeatures, type Features } from "./features";
import { shapeResponse } from "./response";
import { gameCells, gameIndex, loadRif } from "./rif-load";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const SIZE = 15;
const rifPath = resolve(opt("rif")!);
const plan = JSON.parse(readFileSync(resolve(opt("plan")!), "utf8")) as B1hPlan;
const resDir = resolve(opt("results")!);
const whrPath = resolve(opt("whr")!);
const outDir = resolve(opt("out", "work/b1h/agg")!);
mkdirSync(outDir, { recursive: true });

/** 후보 [칸, ev, mate] → `rawValue` 와 같은 눈금. */
const raw = (c: SearchRec["c"][number]): number =>
  c[2] ? Math.sign(c[2]) * MATE_VALUE - c[2] * 10 : Math.max(-19000, Math.min(19000, c[1] ?? 0));

/**
 * 4 를 맞았는데 막을 자리가 흑의 금수인 국면 — 엔진은 깊이 0 에서 아무 칸이나 하나 내고 값도 0 근처라 «진 국면»으로 보이지
 * 않는다. 4 를 막지 않은 흑의 국면 2,167개를 네이티브 엔진의 금수 질의로 확인했다(이 꼴 1,072개가 모두 금수, 다른 꼴의
 * 승패 없는 국면 323개는 모두 금수 아님, 2026-12-11).
 */
const cannotBlock = (q: SearchRec, block: readonly number[]): boolean =>
  q.c.length === 1 && q.d === 0 && !q.c[0]![2] && !block.includes(q.c[0]![0]);

const t0 = Date.now();
const engines = new Set(
  readdirSync(resDir)
    .filter((f) => /run-meta\.json$/.test(f))
    .map(
      (f) =>
        (JSON.parse(readFileSync(join(resDir, f), "utf8")) as { engine: { sha256: string } }).engine
          .sha256,
    ),
);
if (engines.size !== 1) throw new Error(`채점 엔진이 ${engines.size}가지예요`);

const rif = await loadRif(rifPath, { extras: true, sha: true });
if (rif.sha256 !== plan.rif.sha256) throw new Error("rif 가 계획을 만든 파일과 달라요");
const idx = gameIndex(rif);
const ex = rif.extras!;

// 판 열 — WHR 이 붙은 판 전부(채점하지 않은 짧은 판도 흑백 통계에 쓴다).
const whr = readFileSync(whrPath, "utf8").trim().split("\n").slice(1);
const players = new Map<string, number>();
const pid = (s: string) => {
  let k = players.get(s);
  if (k === undefined) players.set(s, (k = players.size));
  return k;
};
const nG = whr.length;
const games: Features["games"] = {
  id: new Int32Array(nG),
  rule: new Int32Array(nG),
  tournament: new Int32Array(nG),
  day: new Int32Array(nG),
  black: new Int32Array(nG),
  white: new Int32Array(nG),
  res: new Uint8Array(nG),
  len: new Uint8Array(nG),
  rb: new Float32Array(nG),
  sb: new Float32Array(nG),
  rw: new Float32Array(nG),
  sw: new Float32Array(nG),
  minPerMove: new Float32Array(nG).fill(-1),
};
const row = new Map<number, number>();
let used = 0;
let noMoves = 0;
for (const line of whr) {
  const [id, day, b, w, rb, sb, rw, sw] = line.split("\t") as [string, ...string[]] as string[];
  const gi = idx.get(Number(id));
  if (gi === undefined) {
    noMoves++;
    continue;
  }
  const k = used++;
  row.set(Number(id), k);
  games.id[k] = Number(id);
  games.day[k] = Number(day);
  games.black[k] = pid(b!);
  games.white[k] = pid(w!);
  games.rb[k] = Number(rb);
  games.sb[k] = Number(sb);
  games.rw[k] = Number(rw);
  games.sw[k] = Number(sw);
  games.rule[k] = rif.games.rule[gi]!;
  games.tournament[k] = rif.games.tournament[gi]!;
  games.res[k] = rif.games.res[gi]!;
  games.len[k] = rif.games.moveLen[gi]!;
  const bt = ex.btime[gi]!;
  const wt = ex.wtime[gi]!;
  if (bt > 0 && wt > 0) games.minPerMove[k] = (bt + wt) / games.len[k]!;
}
for (const [k, a] of Object.entries(games))
  (games as unknown as Record<string, unknown>)[k] = (a as Int32Array).slice(0, used);

const N = plan.positions;
const pos: Features["pos"] = {
  game: new Int32Array(N),
  ply: new Uint8Array(N),
  q: new Int16Array(N),
  nc: new Uint8Array(N),
  v: new Int16Array(N * NBEST).fill(NONE),
  depth: new Uint8Array(N),
  pi: new Int8Array(N).fill(-1),
  ch: new Int16Array(N).fill(NONE),
  threat: new Uint8Array(N),
  flags: new Uint16Array(N),
};
const sampleFd = openSync(join(outDir, "samples.jsonl"), "w");
let sampleBuf: string[] = [];
let nSamples = 0;
const flush = () => {
  if (sampleBuf.length) writeSync(sampleFd, sampleBuf.join("\n") + "\n");
  sampleBuf = [];
};

let n = 0;
const seen = new Set<number>();
for (const c of plan.chunks) {
  const from = new Map(c.games);
  const file = join(resDir, `chunk-${String(c.id).padStart(4, "0")}.jsonl`);
  for await (const line of createInterface({ input: createReadStream(file) })) {
    if (!line) continue;
    const rec = JSON.parse(line) as GameRec;
    const k = row.get(rec.g);
    if (k === undefined || seen.has(rec.g) || rec.p[0]?.i !== from.get(rec.g))
      throw new Error(`청크 ${c.id} 의 판 ${rec.g} 이 계획과 어긋나요`);
    seen.add(rec.g);
    const cells = gameCells(rif, idx.get(rec.g)!);
    if (rec.p.length !== cells.length - rec.p[0]!.i)
      throw new Error(`판 ${rec.g}: 국면 수가 달라요`);
    const grid = new Grid(SIZE);
    let placed = 0;
    for (const p of rec.p) {
      for (; placed < p.i; placed++) grid.cells[cells[placed]!] = colorToMove(placed);
      const played = cells[p.i]!;
      pos.game[n] = k;
      pos.ply[n] = p.i;
      pos.q[n] = p.q.c.length ? raw(p.q.c[0]!) : NONE;
      if (p.f) {
        pos.nc[n] = p.f.c.length;
        pos.depth[n] = p.f.d;
        for (let j = 0; j < p.f.c.length; j++) {
          pos.v[n * NBEST + j] = raw(p.f.c[j]!);
          if (p.f.c[j]![0] === played) pos.pi[n] = j;
        }
        if (p.ch?.c.length) pos.ch[n] = -raw(p.ch.c[0]!);
        if (p.s || p.dp || p.o) {
          const { f, ch, s, dp, o } = p;
          sampleBuf.push(JSON.stringify({ k, i: p.i, m: played, f, ch, s, dp, o }));
          if (++nSamples % 5000 === 0) flush();
        }
      }
      const r = shapeResponse(
        grid,
        fromKey(cells[p.i - 1]!, SIZE),
        colorToMove(p.i),
        fromKey(played, SIZE),
        p.i >= 2 ? fromKey(cells[p.i - 2]!, SIZE) : null,
      );
      pos.threat[n] = r.cls ? THREAT[r.cls] : THREAT.none;
      pos.flags[n] =
        (r.diagonal ? FLAG.diagonal : 0) |
        (r.multi ? FLAG.multi : 0) |
        (r.near ? FLAG.near : 0) |
        (r.openFour ? FLAG.openFour : 0) |
        (r.blockedMe ? FLAG.blockedMe : 0) |
        (r.neutral ? FLAG.neutral : 0) |
        (r.ownFive ? FLAG.ownFive : 0) |
        (r.ownFour ? FLAG.ownFour : 0) |
        (r.cls === "four" && cannotBlock(p.q, r.fives) ? FLAG.noBlock : 0);
      n++;
    }
  }
}
flush();
closeSync(sampleFd);
if (seen.size !== plan.games || n !== N)
  throw new Error(`빠진 판이 있어요: ${seen.size}/${plan.games} · ${n}/${N}`);
writeFeatures(outDir, {
  rif: plan.rif,
  params: plan.params,
  engine: [...engines][0]!,
  nPos: n,
  nGames: used,
  players: players.size,
  pos,
  games,
});
console.log(
  `특징표 ${((Date.now() - t0) / 1000).toFixed(0)}초 · 판 ${used}(수순 없는 기록 ${noMoves}) · 채점 판 ${seen.size} · ` +
    `국면 ${n} · 깊이 표본 ${nSamples} → ${outDir}`,
);
