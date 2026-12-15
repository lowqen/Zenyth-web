/**
 * P3 KataGomo 교차 검증 — 국면을 뽑아 KataGo 분석 엔진 질의를 만든다(docs/봇-대국-설계.md §8 P3).
 *
 *   pnpm exec tsx scripts/p3/sample.ts --rif ../renjunet_v10_20261205.rif --features work/b1h/agg \
 *     --games "work/survey/part-*\/games/final" --scores work/survey/p2f/scores --out work/p3/main \
 *     [--per-band 6700] [--per-bot 2200] [--seg 10] [--visits 3000] [--deep 0 --deep-visits 8000]
 *
 * 판에서 연속한 `seg` 수를 한 토막으로 뽑는다. 토막의 수마다 «둔 앞» 과 «둔 뒤» 국면을 둘 다 재야 하니 분석은 seg + 1 번이다.
 * 사람은 B1h 사람 곡선의 15개 레이팅대마다(수를 둔 사람의 레이팅, 1σ ≤ 80) `per-band` 수, 봇은 P2 에서 채점한 판에서 봇마다
 * `per-bot` 수를 목표로 뽑는다. 같은 수의 Rapfi 손실(B1h · P2 와 같은 계산)을 `index.json` 에 함께 적어 두 잣대를 바로 견준다.
 * `deep` 개 토막(사람 · 봇 반씩)은 `deep-visits` 로 한 번 더 재서 visits 에 따른 치우침을 본다.
 * 1,000국면 시험(2026-12-15)은 이 파일의 앞 판본(be0a0c5, 평균 레이팅 다섯 구간 · 토막 수 지정)으로 뽑았다.
 *
 * 질의 파일에는 원본 기보의 수순 일부가 들어간다. 서버는 받자마자 R2 에서 지우고, work/ 는 git 에 올리지 않는다.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EV_SCALE } from "../../src/core/bots/values";
import { moveLoss } from "../arena/loss";
import type { GameResult } from "../arena/game";
import type { PosRec } from "../b1h/common";
import { mix32 } from "../b1h/common";
import { NBEST, NONE, readFeatures } from "../b1h/features";
import { gameCells, gameIndex, loadRif } from "../b1h/rif-load";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string => {
  const i = args.indexOf(`--${k}`);
  const v = i >= 0 ? args[i + 1] : d;
  if (v === undefined) throw new Error(`--${k} 가 필요해요`);
  return v;
};
const num = (k: string, d: number) => Number(opt(k, String(d)));
/** 레이팅대마다 · 봇마다 뽑을 수(잴 수 있는 수는 그 약 45%, 2026-12-15 시험). */
const PER_BAND = num("per-band", 6700);
const PER_BOT = num("per-bot", 2200);
const SEG = num("seg", 10);
const VISITS = num("visits", 2000);
const DEEP = num("deep", 10);
const DEEP_VISITS = num("deep-visits", 8000);
const SEED = num("seed", 1);
const out = resolve(opt("out"));
mkdirSync(out, { recursive: true });

/** 토막이 시작할 수 있는 수 번호(앞은 정석, 뒤는 드물다). */
const MIN_PLY = 6;
const MAX_START = 50;
const MAX_SIGMA = 80;
const CLAMP = 1000;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const human = JSON.parse(readFileSync(resolve("content/bots/human-stats.json"), "utf8")) as {
  scoring: { childOffset: number };
  bands: { from: number | null; to: number | null }[];
};
/** 사람 레이팅대: B1h 사람 곡선과 같은 15구간. 수마다 그 수를 둔 사람의 레이팅으로 센다. */
const bandOf = (r: number) =>
  human.bands.findIndex((b) => (b.from === null || r >= b.from) && (b.to === null || r < b.to));
const childOffset = human.scoring.childOffset;
const rnd = (a: number, b = 0) => (mix32(a * 7919 + SEED, b) >>> 0) / 2 ** 32;

// GTP 좌표: I 를 건너뛴 열 글자 · 1부터 세는 줄. 렌주 규칙은 상하 뒤집기에 대칭이라 줄 방향은 상관없다.
const COLS = "ABCDEFGHJKLMNOP";
const gtp = (cell: number) => `${COLS[cell % 15]}${Math.floor(cell / 15) + 1}`;
const movesOf = (cells: ArrayLike<number>, n: number) =>
  Array.from({ length: n }, (_, i) => [i % 2 === 0 ? "B" : "W", gtp(cells[i]!)]);

interface Seg {
  id: string;
  kind: "human" | "bot";
  game: number;
  start: number;
  /** 수마다 둔 쪽(사람은 레이팅, 봇은 이름) · Rapfi 손실(로그 오즈, 잴 수 없으면 null). */
  side: (number | string)[];
  rapfi: (number | null)[];
}
const segs: Seg[] = [];
const queries: object[] = [];
const query = (id: string, moves: unknown[], start: number, visits: number) => ({
  id,
  moves,
  rules: { basicRule: "RENJU" },
  boardXSize: 15,
  boardYSize: 15,
  analyzeTurns: Array.from({ length: SEG + 1 }, (_, k) => start + k),
  maxVisits: visits,
  analysisPVLen: 1,
});

/**
 * 토막 후보: 판마다 수 번호 격자(시작 MIN_PLY + 무작위 어긋남, SEG 간격)에서 나온다. 먼저 판마다 첫 후보를, 그다음 둘째 후보를 …
 * 씨앗으로 섞은 순서로 보며, 토막의 수 가운데 하나라도 아직 목표에 못 미친 칸(레이팅대 · 봇)에 들면 받는다. 국면이 적은
 * 칸(1600 아래 사람 · 판이 적은 봇)만 같은 판에서 토막을 더 가져간다.
 */
interface Cand {
  slot: number;
  r: number;
  key: number;
  start: number;
}
function grid(key: number, len: number): Cand[] {
  const out: Cand[] = [];
  const shift = Math.floor(rnd(key, 1) * SEG);
  for (let slot = 0; ; slot++) {
    const start = MIN_PLY + shift + slot * SEG;
    if (start > MAX_START || start + SEG + 1 > len) break;
    out.push({ slot, r: rnd(key, 10 + slot), key, start });
  }
  return out;
}
const bySlot = (a: Cand, b: Cand) => a.slot - b.slot || a.r - b.r;

// ── 사람 ───────────────────────────────────────────────────────────────────────────────
{
  const F = readFeatures(resolve(opt("features")));
  const { pos: P, games: G } = F;
  const rif = await loadRif(resolve(opt("rif")));
  const at = gameIndex(rif);
  // 판마다 국면 범위
  const first = new Int32Array(F.nGames).fill(-1);
  const count = new Int32Array(F.nGames);
  for (let i = 0; i < F.nPos; i++) {
    const g = P.game[i]!;
    if (first[g]! < 0) first[g] = i;
    count[g]!++;
  }
  /** B1h 와 같은 손실(stats.ts 1단계). 1차에서 결판난 국면 · 외길 · 값 없음은 null. */
  const lossAt = (i: number): number | null => {
    const n = P.nc[i]!;
    if (n < 2) return null;
    const v = Array.from({ length: n }, (_, j) => clamp(P.v[i * NBEST + j]!)).sort((a, b) => b - a);
    if (Math.abs(v[0]!) >= Math.log(19) * EV_SCALE || (v[0]! - v[1]!) / EV_SCALE >= 2) return null;
    const ch = P.ch[i]!;
    const own =
      P.pi[i]! >= 0
        ? clamp(P.v[i * NBEST + P.pi[i]!]!)
        : ch === NONE
          ? NaN
          : clamp(Math.abs(ch) >= CLAMP ? ch : ch + childOffset);
    return Number.isNaN(own) ? null : Math.max(0, v[0]! - own) / EV_SCALE;
  };
  const taken = human.bands.map(() => 0);
  const cands: Cand[] = [];
  for (let g = 0; g < F.nGames; g++) {
    if (G.sb[g]! > MAX_SIGMA || G.sw[g]! > MAX_SIGMA || first[g]! < 0) continue;
    if (!at.has(G.id[g]!)) continue;
    cands.push(...grid(g, G.len[g]!));
  }
  cands.sort(bySlot);
  for (const c of cands) {
    const g = c.key;
    const plies = Array.from({ length: SEG }, (_, k) => c.start + k);
    const rating = plies.map((p) => Math.round(p % 2 === 0 ? G.rb[g]! : G.rw[g]!));
    const bands = rating.map(bandOf);
    if (!bands.some((b) => b >= 0 && taken[b]! < PER_BAND)) continue;
    const cells = gameCells(rif, at.get(G.id[g]!)!);
    if (cells.length < c.start + SEG + 1) continue;
    const byPly = new Map<number, number>();
    for (let i = first[g]!; i < first[g]! + count[g]!; i++) byPly.set(P.ply[i]!, i);
    const rapfi = plies.map((p) => (byPly.has(p) ? lossAt(byPly.get(p)!) : null));
    for (const b of bands) if (b >= 0) taken[b]!++;
    const id = `h${G.id[g]}_${c.start}`;
    segs.push({ id, kind: "human", game: G.id[g]!, start: c.start, side: rating, rapfi });
    queries.push(query(id, movesOf(cells, c.start + SEG), c.start, VISITS));
    if (taken.every((t) => t >= PER_BAND)) break;
  }
  console.log(`사람 레이팅대별 수: ${taken.join(" · ")}`);
}

// ── 봇 ─────────────────────────────────────────────────────────────────────────────────
{
  const readJsonl = <T>(dir: string, prefix: string): T[] =>
    (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => f.split(/[\\/]/).pop()!.startsWith(prefix) && f.endsWith(".jsonl"))
      .flatMap((f) =>
        readFileSync(join(dir, f), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as T),
      );
  // --games 는 쉼표로 여러 폴더, 각 폴더의 마지막 «*» 는 part-0, part-1 … 로 편다.
  const dirs = opt("games")
    .split(",")
    .flatMap((d) => {
      if (!d.includes("*")) return [resolve(d)];
      const [head, tail] = d.split("*") as [string, string];
      const parent = resolve(head, "..");
      const stem = head.split(/[\\/]/).pop()!;
      return readdirSync(parent)
        .filter((n) => n.startsWith(stem))
        .map((n) => join(parent, n + tail.replace(/^[\\/]/, "/")));
    });
  const games = new Map(
    dirs.flatMap((d) => readJsonl<GameResult>(d, "games-")).map((g) => [g.id, g]),
  );
  const scores = readJsonl<{ id: number; p: PosRec[] }>(resolve(opt("scores")), "scores-");
  const taken = new Map<string, number>();
  const cands: Cand[] = [];
  const scoreOf = new Map(scores.map((s) => [s.id, s]));
  for (const s of scores) {
    const g = games.get(s.id);
    if (!g) throw new Error(`채점만 있고 판이 없어요: ${s.id}`);
    cands.push(...grid(s.id, g.moves.length));
  }
  cands.sort(bySlot);
  for (const c of cands) {
    const g = games.get(c.key)!;
    const plies = Array.from({ length: SEG }, (_, k) => c.start + k);
    const side = plies.map((p) => (p % 2 === 0 ? g.black : g.white));
    if (!side.some((b) => (taken.get(b) ?? 0) < PER_BOT)) continue;
    const byPly = new Map(scoreOf.get(c.key)!.p.map((x) => [x.i, x]));
    const rapfi = plies.map((p) => {
      const x = byPly.get(p);
      return x ? moveLoss(x, g.moves[p]!, childOffset) : null;
    });
    for (const b of side) taken.set(b, (taken.get(b) ?? 0) + 1);
    const id = `b${c.key}_${c.start}`;
    segs.push({ id, kind: "bot", game: c.key, start: c.start, side, rapfi });
    queries.push(query(id, movesOf(g.moves, c.start + SEG), c.start, VISITS));
  }
  console.log(
    `봇별 수: ${[...taken]
      .sort((a, b) => a[1] - b[1])
      .map(([b, n]) => `${b} ${n}`)
      .join(" · ")}`,
  );
}

// ── 깊이 확인: 사람 · 봇 반씩 같은 토막을 더 깊게 ─────────────────────────────────────────
const deep = [
  ...segs.filter((s) => s.kind === "human").slice(0, Math.ceil(DEEP / 2)),
  ...segs.filter((s) => s.kind === "bot").slice(0, Math.floor(DEEP / 2)),
];
for (const s of deep) {
  const q = queries.find((x) => (x as { id: string }).id === s.id) as ReturnType<typeof query>;
  queries.push({ ...q, id: `${s.id}@deep`, maxVisits: DEEP_VISITS });
}

// 질의 순서를 섞는다: 일괄 채점이 시간 상한으로 중간에 멈춰도 그때까지의 결과가 모든 칸에 고르게 남는다.
const shuffledQ = queries
  .map((q, n) => ({ q, r: rnd(n, 99) }))
  .sort((a, b) => a.r - b.r)
  .map((x) => x.q);
writeFileSync(
  join(out, "queries.jsonl"),
  shuffledQ.map((q) => JSON.stringify(q)).join("\n") + "\n",
);
writeFileSync(
  join(out, "index.json"),
  JSON.stringify({ seg: SEG, visits: VISITS, deepVisits: DEEP_VISITS, childOffset, segs }, null, 1),
);
const turns = queries.length * (SEG + 1);
const visits = (segs.length * VISITS + deep.length * DEEP_VISITS) * (SEG + 1);
console.log(
  `토막: 사람 ${segs.filter((s) => s.kind === "human").length} · 봇 ${segs.filter((s) => s.kind === "bot").length} · 깊이 확인 ${deep.length}` +
    ` → 질의 ${queries.length}줄 · 분석 ${turns}번 · visits ${(visits / 1e6).toFixed(2)}M · 잴 수 ${segs.length * SEG}`,
);
