/**
 * P3 KataGomo 교차 검증 — 국면을 뽑아 KataGo 분석 엔진 질의를 만든다(docs/봇-대국-설계.md §8 P3).
 *
 *   pnpm exec tsx scripts/p3/sample.ts --rif ../renjunet_v10_20261205.rif --features work/b1h/agg \
 *     --games "work/survey/part-*\/games/final" --scores work/survey/p2f/scores --out work/p3/test \
 *     [--human 50] [--bot 50] [--seg 10] [--visits 2000] [--deep 10 --deep-visits 8000]
 *
 * 판마다 연속한 `seg` 수를 한 토막으로 뽑는다. 토막의 수마다 «둔 앞» 과 «둔 뒤» 국면을 둘 다 재야 하니 분석은 seg + 1 번이다.
 * 사람 토막은 두 선수 평균 레이팅 구간마다 고르게(레이팅 1σ ≤ 80 인 선수끼리), 봇 토막은 P2 에서 채점한 판에서 대진 쌍마다
 * 하나씩 고르게 뽑는다. 같은 수의 Rapfi 손실(B1h · P2 와 같은 계산)을 `index.json` 에 함께 적어 두 잣대를 바로 견준다.
 * `deep` 개 토막(사람 · 봇 반씩)은 `deep-visits` 로 한 번 더 재서 visits 에 따른 치우침을 본다.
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
const N_HUMAN = num("human", 50);
const N_BOT = num("bot", 50);
const SEG = num("seg", 10);
const VISITS = num("visits", 2000);
const DEEP = num("deep", 10);
const DEEP_VISITS = num("deep-visits", 8000);
const SEED = num("seed", 1);
const out = resolve(opt("out"));
mkdirSync(out, { recursive: true });

/** 사람 토막을 고르게 뽑을 평균 레이팅 구간. */
const BANDS = [0, 1700, 1900, 2100, 2300, 9999];
/** 토막이 시작할 수 있는 수 번호(앞은 정석, 뒤는 드물다). */
const MIN_PLY = 6;
const MAX_START = 50;
const MAX_SIGMA = 80;
const CLAMP = 1000;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const human = JSON.parse(readFileSync(resolve("content/bots/human-stats.json"), "utf8")) as {
  scoring: { childOffset: number };
};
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
  const perBand = Math.ceil(N_HUMAN / (BANDS.length - 1));
  const order = Array.from({ length: F.nGames }, (_, g) => g).sort((a, b) => rnd(a) - rnd(b));
  const taken = BANDS.slice(1).map(() => 0);
  for (const g of order) {
    if (G.sb[g]! > MAX_SIGMA || G.sw[g]! > MAX_SIGMA) continue;
    const b = BANDS.findIndex((e, k) => k > 0 && (G.rb[g]! + G.rw[g]!) / 2 < e) - 1;
    if (b < 0 || taken[b]! >= perBand) continue;
    const ri = at.get(G.id[g]!);
    if (ri === undefined || first[g]! < 0) continue;
    const cells = gameCells(rif, ri);
    if (cells.length < MIN_PLY + SEG + 1) continue;
    const hi = Math.min(MAX_START, cells.length - SEG - 1);
    const start = MIN_PLY + Math.floor(rnd(g, 1) * (hi - MIN_PLY + 1));
    // 특징표의 국면(수 번호 → 국면 번호)
    const byPly = new Map<number, number>();
    for (let i = first[g]!; i < first[g]! + count[g]!; i++) byPly.set(P.ply[i]!, i);
    const plies = Array.from({ length: SEG }, (_, k) => start + k);
    const rapfi = plies.map((p) => (byPly.has(p) ? lossAt(byPly.get(p)!) : null));
    if (rapfi.filter((x) => x !== null).length < SEG / 2) continue;
    taken[b]!++;
    const id = `h${G.id[g]}`;
    segs.push({
      id,
      kind: "human",
      game: G.id[g]!,
      start,
      side: plies.map((p) => Math.round(p % 2 === 0 ? G.rb[g]! : G.rw[g]!)),
      rapfi,
    });
    queries.push(query(id, movesOf(cells, start + SEG), start, VISITS));
    if (taken.every((t) => t >= perBand)) break;
  }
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
  const byPair = new Map<string, { id: number; p: PosRec[] }[]>();
  for (const s of scores) {
    const g = games.get(s.id);
    if (!g) throw new Error(`채점만 있고 판이 없어요: ${s.id}`);
    const k = `${g.black}|${g.white}`;
    byPair.set(k, [...(byPair.get(k) ?? []), s]);
  }
  // 대진 쌍을 고르게: 쌍을 여러 바퀴 돌며 바퀴마다 쌍에서 한 판씩, 순서는 씨앗으로 섞는다.
  const shuffled = [...byPair.keys()]
    .sort()
    .map((k, n) => ({ k, r: rnd(n, 4) }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.k);
  const rounds = Math.max(...[...byPair.values()].map((l) => l.length));
  const picks = Array.from({ length: rounds }, (_, r) =>
    shuffled.map((k) => [k, r] as const),
  ).flat();
  for (const [k, r] of picks) {
    if (segs.filter((s) => s.kind === "bot").length >= N_BOT) break;
    const list = byPair.get(k)!;
    if (r >= list.length) continue;
    const s = list[(Math.floor(rnd(list[0]!.id, 5) * list.length) + r) % list.length]!;
    const g = games.get(s.id)!;
    if (g.moves.length < MIN_PLY + SEG + 1) continue;
    const hi = Math.min(MAX_START, g.moves.length - SEG - 1);
    const start = MIN_PLY + Math.floor(rnd(s.id, 6) * (hi - MIN_PLY + 1));
    const byPly = new Map(s.p.map((x) => [x.i, x]));
    const plies = Array.from({ length: SEG }, (_, k) => start + k);
    const rapfi = plies.map((p) => {
      const x = byPly.get(p);
      return x ? moveLoss(x, g.moves[p]!, childOffset) : null;
    });
    if (rapfi.filter((x) => x !== null).length < SEG / 2) continue;
    const id = `b${s.id}`;
    segs.push({
      id,
      kind: "bot",
      game: s.id,
      start,
      side: plies.map((p) => (p % 2 === 0 ? g.black : g.white)),
      rapfi,
    });
    queries.push(query(id, movesOf(g.moves, start + SEG), start, VISITS));
  }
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

writeFileSync(join(out, "queries.jsonl"), queries.map((q) => JSON.stringify(q)).join("\n") + "\n");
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
