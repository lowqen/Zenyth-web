/**
 * 단계(레이팅)마다 Regan s 와 초반 · 중반 확인 읽기(`skill.openGuard` · `skill.midGuard`)를 함께 맞춘다
 * (docs/봇-전수조사-2026-12-14.md §3 B). 판을 두지 않고, 맞춤 국면 묶음(`gcp/bank-job.sh`: 전수 조사 판의 국면마다 노드
 * 단계별 봇 후보 · 300만 노드 채점 · 후보를 두고 다시 읽은 값)에 대어 `policy.ts` 의 수 고르기를 확률로 정확히 계산한다.
 *
 *   시야 → 패배 가드 → (6 · 8수) 초반 거리 조건 → Regan → 확인 읽기(`confirmPick`: 고른 수와 최선을 같은 노드로 두고
 *   읽어 견주고, 한도를 넘으면 keep 확률로만 두고 아니면 다시 고름, 두 번 다 떨어지면 최선. 시야 밖 수순은 봇의 값)
 *
 * 맞추는 것(목표 레이팅 R 의 사람, B1h 기보에서 같은 규칙으로 낸 곡선):
 *   구간(6~8수 · 9~15수 · 16~30수 · 31~60수, 수 번호 0부터 5~7 · 8~14 · 15~29 · 30~59)마다 평균 손실이 가리키는 사람
 *   레이팅, 그리고 중반 · 후반의 터짐(팽팽한 국면을 한 수에 5% 아래로)이 가리키는 사람 레이팅이 R 에 가깝게.
 *   목적 = Σ ((닮은 레이팅 − R) / 150)². 지각 실수는 뺀다(드물다).
 *
 *   pnpm exec tsx scripts/arena/fit-unified.ts --games work/deep/out --bank work/bank [--targets 1400,1450,…]
 *     [--human work/b1h/agg] [--out work/bank/fit-unified.json]
 *
 * 묶음의 국면은 단계마다 비율로 골랐고 지는 수가 있는 국면은 다 남겼다(`policy-score.ts --keep --keep-losing`). 평균은
 * 그 비율을 되돌린 무게로 낸다.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MID_GUARD, OPENING_GUARD, openingNear } from "../../src/core/bots/policy";
import { EQUAL_BAND, reganWeights } from "../../src/core/bots/select";
import { EV_SCALE, MATE_VALUE, attackerMoves, rawValue } from "../../src/core/bots/values";
import { guardLosses, valuesWithVision } from "../../src/core/bots/vision";
import { fromKey } from "../../src/core/model/move";
import type { PosRec, SearchRec } from "../b1h/common";
import { NBEST, NONE, readFeatures } from "../b1h/features";
import { visionFor } from "./anchors";
import type { GameResult } from "./game";
import { human } from "./human-loss";
import { bestValue, lossOf } from "./loss";
import type { PolicyRec } from "./policy-score";
import { toDisplay } from "./levels";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
/**
 * 맞출 앵커의 아레나 레이팅(`anchors.ts` `S_PATH` 의 열쇠, 노드 · 후보 수가 이것으로 정해진다). 사람 목표는 그 표시
 * 레이팅(`toDisplay`)이다 — 단계의 목표가 표시 레이팅이고 앵커 이름이 아레나 레이팅이라서(예: 16단계 2000 = `1957g`).
 */
const ARENA = opt("arena", Array.from({ length: 28 }, (_, k) => 1400 + 50 * k).join(","))
  .split(",")
  .map(Number);
/** `policy-score.ts --keep` 와 같은 값. */
const KEEP = opt("keep", "0.6,0.4,0.3").split(",").map(Number);
const C = 1.5;
const CLAMP = 1000;
const DECIDED = Math.log(19) * EV_SCALE;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const pct = (v: number) => 1 / (1 + Math.exp(-clamp(v) / EV_SCALE));
const WINDOWS = [
  [5, 8],
  [8, 15],
  [15, 30],
  [30, 60],
] as const;
const WNAME = ["6~8수", "9~15수", "16~30수", "31~60수"];
const windowOf = (ply: number) => WINDOWS.findIndex(([a, b]) => ply >= a && ply < b);
const TOL = 150;

/** 레이팅 R 의 노드 · 후보 수(`anchors.ts` 의 `pathSkill` 과 같은 식). */
const nodesAt = (r: number) =>
  Math.round(Math.min(50_000, 1585 * 10 ** (Math.max(0, r - 1500) / 400)));
const levelAt = (r: number) => `${nodesAt(r)}x${r < 2000 ? 8 : 6}`;

// ── 사람 곡선(`profile.ts` 와 같은 규칙) ───────────────────────────────────────────────────
const EDGES = [
  0, 1500, 1600, 1700, 1800, 1900, 2000, 2100, 2200, 2300, 2400, 2500, 2600, 2700, 2800, 9999,
];
const F = readFeatures(resolve(opt("human", "work/b1h/agg")));
const { pos: P, games: G } = F;
/** [창][띠] → [레이팅 합, 국면, 손실 합, 팽팽, 터짐]. */
const HS = WINDOWS.map(() => EDGES.slice(1).map(() => [0, 0, 0, 0, 0]));
for (let i = 0; i < F.nPos; i++) {
  const n = P.nc[i]!;
  const w = windowOf(P.ply[i]!);
  if (n < 2 || w < 0) continue;
  const black = P.ply[i]! % 2 === 0;
  if ((black ? G.sb : G.sw)[P.game[i]!]! > 80) continue;
  let top = -Infinity;
  let second = -Infinity;
  let bestRaw = -Infinity;
  for (let j = 0; j < n; j++) {
    const r = P.v[i * NBEST + j]!;
    bestRaw = Math.max(bestRaw, r);
    const x = clamp(r);
    if (x > top) [second, top] = [top, x];
    else if (x > second) second = x;
  }
  const pi = P.pi[i]!;
  const ch = P.ch[i]!;
  if (pi < 0 && ch === NONE) continue;
  if (Math.abs(top) >= DECIDED || (top - second) / EV_SCALE >= 2) continue;
  const own = pi >= 0 ? P.v[i * NBEST + pi]! : ch;
  const v =
    pi >= 0 ? clamp(own) : clamp(Math.abs(ch) >= CLAMP ? ch : ch + human.scoring.childOffset);
  const r = (black ? G.rb : G.rw)[P.game[i]!]!;
  const b = EDGES.findIndex((e, k) => r >= e && r < EDGES[k + 1]!);
  const h = HS[w]![b]!;
  h[0]! += r;
  h[1]!++;
  h[2]! += Math.max(0, top - v) / EV_SCALE;
  if (pct(bestRaw) >= 0.25 && pct(bestRaw) <= 0.75) {
    h[3]!++;
    if (pct(own) <= 0.05) h[4]!++;
  }
}
type Metric = "loss" | "burst";
const curve = (w: number, m: Metric) =>
  HS[w]!.filter((h) => h[1]! >= 300 && (m === "loss" || h[3]! >= 100)).map(
    (h) => [h[0]! / h[1]!, m === "loss" ? h[2]! / h[1]! : h[4]! / h[3]!] as [number, number],
  );
function implied(w: number, m: Metric, x: number): number {
  const c = curve(w, m);
  for (let k = 0; k + 1 < c.length; k++) {
    const [r0, v0] = c[k]!;
    const [r1, v1] = c[k + 1]!;
    if ((x <= v0 && x >= v1) || (x >= v0 && x <= v1))
      return v0 === v1 ? (r0 + r1) / 2 : r0 + ((x - v0) * (r1 - r0)) / (v1 - v0);
  }
  const ends = x > c[0]![1] ? [c[0]!, c[1]!] : [c[c.length - 2]!, c[c.length - 1]!];
  const [[r0, v0], [r1, v1]] = ends as [[number, number], [number, number]];
  const r = v0 === v1 ? r0 : r0 + ((x - v0) * (r1 - r0)) / (v1 - v0);
  return Math.max(800, Math.min(3400, r));
}

// ── 맞춤 국면 묶음 ─────────────────────────────────────────────────────────────────────────
const lines = <T>(dir: string, re: RegExp): T[] =>
  (readdirSync(resolve(dir), { recursive: true }) as string[])
    .filter((f) => re.test(f.split(/[\\/]/).pop()!))
    .flatMap((f) =>
      readFileSync(join(resolve(dir), f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );
const games = new Map(lines<GameResult>(opt("games"), /^games-\d+\.jsonl$/).map((g) => [g.id, g]));
const pos = new Map<string, PosRec>();
for (const s of lines<{ id: number; p: PosRec[] }>(opt("games"), /^scores-\d+\.jsonl$/))
  for (const p of s.p) pos.set(`${s.id}:${p.i}`, p);
const confirm = new Map(
  lines<{ id: number; i: number; v: Record<string, Record<string, number>> }>(
    opt("bank"),
    /^confirm-\d+\.jsonl$/,
  ).map((r) => [`${r.id}:${r.i}`, r.v]),
);
const bank = lines<PolicyRec>(opt("bank"), /^policy-\d+\.jsonl$/);

/** 한 국면 · 한 단계의 계산 재료. */
interface Row {
  w: number;
  weight: number;
  /** 후보마다: 봇 쪽 원래 값(시야 전), 메이트, 참 손실, 둔 뒤 참 값(터짐), 다시 읽은 값(초반 1.2만 · 중반 4천). */
  ev: { move: { x: number; y: number }; ev: number | null; mate: number | null }[];
  loss: number[];
  own: number[];
  reread: (number | null)[];
  /** 거리 조건을 어기는 후보(초반만). */
  far: boolean[];
  even: boolean;
}
const rows = new Map<string, Row[]>();
let skipped = 0;
for (const x of bank) {
  const p = pos.get(`${x.id}:${x.i}`);
  const g = games.get(x.id);
  const w = windowOf(x.i);
  if (!p || !g || w < 0) continue;
  const best = bestValue(p);
  if (best === null) continue;
  const losing = p.f!.c.some((c) => (c[2] ?? 0) < 0);
  const phase = x.i < 15 ? 0 : x.i < 30 ? 1 : 2;
  const weight = losing ? KEEP[phase]! : 1;
  const moves = g.moves.slice(0, x.i).map((k) => fromKey(k, 15));
  const cv = confirm.get(`${x.id}:${x.i}`);
  const rn = String(x.i < OPENING_GUARD.plies ? OPENING_GUARD.nodes : MID_GUARD.nodes);
  for (const [level, c] of Object.entries(x.a)) {
    if (!c.length) continue;
    const loss = c.map(([k]) => lossOf(p, k, x.ch[k], human.scoring.childOffset));
    if (loss.some((v) => v === null)) {
      skipped++;
      continue;
    }
    const own = c.map(([k]) => {
      const at = p.f!.c.find((q) => q[0] === k);
      const ch = x.ch[k] ?? (k === g.moves[x.i] ? p.ch : undefined);
      return at ? rawValue({ move: fromKey(k, 15), ev: at[1], mate: at[2] }) : ch ? -raw0(ch) : 0;
    });
    const list = rows.get(level) ?? [];
    rows.set(level, list);
    list.push({
      w,
      weight,
      ev: c.map(([k, ev, mate]) => ({ move: fromKey(k, 15), ev, mate })),
      loss: loss as number[],
      own,
      reread: c.map(([k]) => cv?.[rn]?.[k] ?? null),
      far:
        x.i < OPENING_GUARD.plies
          ? c.map(([k]) => !openingNear(moves, fromKey(k, 15)))
          : c.map(() => false),
      even: pct(best) >= 0.25 && pct(best) <= 0.75,
    });
  }
}
function raw0(s: SearchRec): number {
  const c = s.c[0];
  return c ? rawValue({ move: fromKey(c[0], 15), ev: c[1], mate: c[2] }) : 0;
}

interface Guard {
  maxLoss: number;
  keep: number;
}
const NONE_G: Guard = { maxLoss: 99, keep: 1 };
/** 다시 읽은 값(봇 쪽)의 시야: 시야보다 긴 승패 수순이면 봇의 값. */
const seenReread = (v: number | null, fallback: number, vision: number) => {
  if (v === null) return fallback;
  if (Math.abs(v) < MATE_VALUE - 1000) return v;
  return attackerMoves((MATE_VALUE - Math.abs(v)) / 10) > vision ? fallback : v;
};

/** 목표 하나(시야 · 패배 가드 · own 이 정해진)에서 한 국면의 고정 재료. */
interface Prep {
  w: number;
  weight: number;
  even: boolean;
  values: number[];
  ok: boolean[];
  top: number;
  /** 최선과의 다시 읽은 손실(로짓). */
  rel: number[];
  loss: number[];
  burst: number[];
}
function prep(r: Row, vision: number, lossGuard: boolean, own: boolean): Prep | null {
  let values = valuesWithVision(r.ev, vision);
  let banned: boolean[] = r.ev.map(() => false);
  if (lossGuard) ({ values, banned } = guardLosses(r.ev, values, vision));
  if (r.w === 0) {
    const far = banned.map((b, k) => b || r.far[k]!);
    // 거리 안 엔진 후보가 없으면 앱은 거리 안 빈칸을 읽는다 — 여기서는 셈하지 않는다.
    if (far.every(Boolean)) return null;
    banned = far;
  }
  const ok = banned.map((b) => !b);
  let top = -1;
  for (let k = 0; k < values.length; k++)
    if (ok[k] && (top < 0 || values[k]! > values[top]!)) top = k;
  if (top < 0) return null;
  const useOwn = r.w !== 0 && own;
  const rv = values.map((v, k) => (useOwn ? v : seenReread(r.reread[k]!, v, vision)));
  return {
    w: r.w,
    weight: r.weight,
    even: r.even,
    values,
    ok,
    top,
    rel: rv.map((v) => (clamp(rv[top]!) - clamp(v)) / EV_SCALE),
    loss: r.loss,
    burst: r.own.map((v) => (pct(v) <= 0.05 ? 1 : 0)),
  };
}

/** 한 국면에서 봇이 둔 수의 분포(`policy.ts` 와 같은 순서: Regan → 확인 두 번 → 최선). */
function dist(p: Prep, wts: readonly number[], g: Guard): number[] {
  const n = wts.length;
  const out = new Array<number>(n).fill(0);
  let z = 0;
  for (const x of wts) z += x;
  if (z <= 0) return out;
  const top = p.top;
  const acc = p.rel.map((x, k) => (k === top || g.keep >= 1 || x <= g.maxLoss ? 1 : g.keep));
  let sumRej = 0; // Σ_k rej_k / (z − w_k)
  const rejW: number[] = new Array<number>(n).fill(0);
  for (let k = 0; k < n; k++) {
    const pk = wts[k]! / z;
    out[k]! += pk * acc[k]!;
    if (k === top || acc[k] === 1 || wts[k] === 0) continue;
    const rej = pk * (1 - acc[k]!);
    const z2 = z - wts[k]!;
    if (z2 <= 0) {
      out[top]! += rej;
      continue;
    }
    rejW[k] = rej / z2;
    sumRej += rej / z2;
  }
  if (sumRej > 0)
    for (let j = 0; j < n; j++) {
      if (wts[j] === 0) continue;
      const q = wts[j]! * (sumRej - rejW[j]!); // j 를 둘째로 고를 확률(첫째로 j 를 버린 경우는 빼고)
      if (j === top) out[top]! += q;
      else {
        out[j]! += q * acc[j]!;
        out[top]! += q * (1 - acc[j]!);
      }
    }
  return out;
}

interface Stat {
  loss: number[];
  burst: number[];
}
function stats(list: readonly Prep[], wts: readonly (readonly number[])[], g: Guard): Stat {
  const L = [0, 0, 0, 0];
  const W = [0, 0, 0, 0];
  const B = [0, 0, 0, 0];
  const E = [0, 0, 0, 0];
  list.forEach((p, i) => {
    const d = dist(p, wts[i]!, g);
    let l = 0;
    let b = 0;
    for (let k = 0; k < d.length; k++) {
      l += d[k]! * p.loss[k]!;
      b += d[k]! * p.burst[k]!;
    }
    L[p.w]! += p.weight * l;
    W[p.w]! += p.weight;
    if (p.even) {
      B[p.w]! += p.weight * b;
      E[p.w]! += p.weight;
    }
  });
  return {
    loss: L.map((x, w) => x / Math.max(1e-9, W[w]!)),
    burst: B.map((x, w) => x / Math.max(1e-9, E[w]!)),
  };
}

const S_GRID = Array.from({ length: 42 }, (_, i) => 0.05 * 10 ** (i / 16)); // 0.05 ~ 21
const ML = [0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5];
const KP = [0, 0.1, 0.2, 0.3, 0.5, 0.7];
const GUARDS: Guard[] = [NONE_G, ...ML.flatMap((maxLoss) => KP.map((keep) => ({ maxLoss, keep })))];
const term = (x: number, R: number) => ((x - R) / TOL) ** 2;

const out: object[] = [];
/** 목표마다 [s][한도] 의 초반 · 나머지 구간 목적값과 닮은 레이팅(매끈한 길을 고르려고). */
interface Table {
  /** 아레나 레이팅(앵커). */
  r: number;
  /** 사람 목표(표시 레이팅). */
  R: number;
  level: string;
  vision: number;
  positions: number;
  O: { j: number; im: number }[][];
  M: { j: number; im: number[]; ib: number[] }[][];
}
const tables: Table[] = [];
console.log(`국면 묶음: 단계 ${rows.size}개 · 못 쓴 국면 ${skipped}`);
console.log(
  "목표  노드        s      초반 한도·둠   중반 한도·둠   닮은 레이팅(6~8 · 9~15 · 16~30 · 31~60 | 터짐 16~30 · 31~60)  목적",
);
for (const r of ARENA) {
  const R = Math.round(toDisplay(r));
  const level = levelAt(r);
  const list = rows.get(level);
  if (!list) {
    console.log(`${R}: 묶음에 ${level} 이 없어요`);
    continue;
  }
  const nodes = nodesAt(r);
  const nbest = r < 2000 ? 8 : 6;
  const vision = Math.round(visionFor(nodes));
  const lossGuard = r >= 1500;
  const own = nodes / nbest >= MID_GUARD.ownNodes;
  const preps = list
    .map((r) => prep(r, vision, lossGuard, own))
    .filter((p): p is Prep => p !== null);
  const opening = preps.filter((p) => p.w === 0);
  const later = preps.filter((p) => p.w !== 0);
  const weightsOf = (ps: readonly Prep[], s: number) =>
    ps.map((p) => reganWeights(p.values, s, C, EQUAL_BAND).map((x, k) => (p.ok[k] ? x : 0)));
  let best: { j: number; s: number; open: Guard; mid: Guard; st: Stat } | null = null;
  const T: Table = { r, R, level, vision, positions: list.length, O: [], M: [] };
  tables.push(T);
  for (const s of S_GRID) {
    const Orow: Table["O"][number] = [];
    const Mrow: Table["M"][number] = [];
    T.O.push(Orow);
    T.M.push(Mrow);
    // 초반 구간은 초반 한도만, 나머지는 중반 한도만 닿는다 — 따로 고른다.
    const wo = weightsOf(opening, s);
    const wl = weightsOf(later, s);
    let o: { j: number; g: Guard; st: Stat } | null = null;
    for (const g of GUARDS) {
      const st = stats(opening, wo, g);
      const j = term(implied(0, "loss", st.loss[0]!), R);
      Orow.push({ j, im: implied(0, "loss", st.loss[0]!) });
      if (!o || j < o.j) o = { j, g, st };
    }
    let m: { j: number; g: Guard; st: Stat } | null = null;
    for (const g of GUARDS) {
      const st = stats(later, wl, g);
      const j =
        term(implied(1, "loss", st.loss[1]!), R) +
        term(implied(2, "loss", st.loss[2]!), R) +
        term(implied(3, "loss", st.loss[3]!), R) +
        term(implied(2, "burst", st.burst[2]!), R) +
        term(implied(3, "burst", st.burst[3]!), R);
      Mrow.push({
        j,
        im: [1, 2, 3].map((w) => implied(w, "loss", st.loss[w]!)),
        ib: [2, 3].map((w) => implied(w, "burst", st.burst[w]!)),
      });
      if (!m || j < m.j) m = { j, g, st };
    }
    const j = o!.j + m!.j;
    if (!best || j < best.j)
      best = {
        j,
        s,
        open: o!.g,
        mid: m!.g,
        st: { loss: [o!.st.loss[0]!, ...m!.st.loss.slice(1)], burst: m!.st.burst },
      };
  }
  const b = best!;
  const im = [0, 1, 2, 3].map((w) => Math.round(implied(w, "loss", b.st.loss[w]!)));
  const ib = [2, 3].map((w) => Math.round(implied(w, "burst", b.st.burst[w]!)));
  const g = (x: Guard) =>
    x === NONE_G ? "없음      " : `${x.maxLoss.toFixed(2)}·${x.keep.toFixed(1)}`.padEnd(10);
  console.log(
    `${r}→${R}  ${level.padEnd(9)} ${b.s.toFixed(3).padStart(6)}   ${g(b.open)}    ${g(b.mid)}    ${im.join(" · ")} | ${ib.join(" · ")}   ${b.j.toFixed(2)}  (국면 ${list.length})`,
  );
  out.push({
    arena: r,
    rating: R,
    level,
    vision,
    s: b.s,
    openGuard: b.open === NONE_G ? null : b.open,
    midGuard: b.mid === NONE_G ? null : b.mid,
    implied: { loss: im, burst: ib },
    objective: b.j,
    positions: list.length,
  });
}
// 매끈한 길: 목표마다 따로 고르면 s · 한도가 이웃 목표와 크게 뛰어(둘 다 비슷한 세기를 내는 다른 조합), 사이 레이팅을
// 보간한 봇이 어느 쪽과도 다르게 둔다. 동적 계획으로 «목적값 + 이웃과의 변화 벌점»을 최소로 하는 길을 고른다:
// 먼저 s(각 s 에서 한도는 가장 좋은 것), 그다음 그 s 에서 초반 한도와 중반 한도를 따로.
const LAMBDA = Number(opt("lambda", "0.3"));
function viterbi(cost: number[][], pen: (a: number, b: number) => number): number[] {
  const n = cost.length;
  const k = cost[0]!.length;
  const acc: number[][] = [cost[0]!.slice()];
  const from: number[][] = [];
  for (let t = 1; t < n; t++) {
    const row: number[] = [];
    const fr: number[] = [];
    for (let b = 0; b < k; b++) {
      let bestA = 0;
      let bestV = Infinity;
      for (let a = 0; a < k; a++) {
        const v = acc[t - 1]![a]! + LAMBDA * pen(a, b);
        if (v < bestV) [bestV, bestA] = [v, a];
      }
      row.push(bestV + cost[t]![b]!);
      fr.push(bestA);
    }
    acc.push(row);
    from.push(fr);
  }
  const path = [acc[n - 1]!.indexOf(Math.min(...acc[n - 1]!))];
  for (let t = n - 2; t >= 0; t--) path.unshift(from[t]![path[0]!]!);
  return path;
}
const gDist = (a: Guard, b: Guard) => {
  const ga = a === NONE_G ? { maxLoss: 20, keep: 1 } : a;
  const gb = b === NONE_G ? { maxLoss: 20, keep: 1 } : b;
  return (Math.log2(ga.maxLoss / gb.maxLoss) / 1.5) ** 2 + ((ga.keep - gb.keep) / 0.3) ** 2;
};
// 노드 단계가 바뀌는 2000(후보 8 → 6)에서는 길을 끊는다(M · H 따로).
const path: object[] = [];
for (const part of [tables.filter((t) => t.r < 2000), tables.filter((t) => t.r >= 2000)]) {
  if (!part.length) continue;
  const sCost = part.map((t) =>
    S_GRID.map(
      (_, si) => Math.min(...t.O[si]!.map((x) => x.j)) + Math.min(...t.M[si]!.map((x) => x.j)),
    ),
  );
  const sPath = viterbi(sCost, (a, b) => ((a - b) / 4) ** 2);
  const oPath = viterbi(
    part.map((t, k) => t.O[sPath[k]!]!.map((x) => x.j)),
    (a, b) => gDist(GUARDS[a]!, GUARDS[b]!),
  );
  const mPath = viterbi(
    part.map((t, k) => t.M[sPath[k]!]!.map((x) => x.j)),
    (a, b) => gDist(GUARDS[a]!, GUARDS[b]!),
  );
  part.forEach((t, k) => {
    const si = sPath[k]!;
    const o = t.O[si]![oPath[k]!]!;
    const m = t.M[si]![mPath[k]!]!;
    const og = GUARDS[oPath[k]!]!;
    const mg = GUARDS[mPath[k]!]!;
    const row = {
      arena: t.r,
      rating: t.R,
      level: t.level,
      s: +S_GRID[si]!.toFixed(4),
      openGuard: og === NONE_G ? null : og,
      midGuard: mg === NONE_G ? null : mg,
      implied: {
        loss: [o.im, ...m.im].map(Math.round),
        burst: m.ib.map(Math.round),
      },
      objective: +(o.j + m.j).toFixed(2),
    };
    path.push(row);
  });
}
console.log(`\n매끈한 길(λ ${LAMBDA}):`);
for (const r of path as {
  arena: number;
  rating: number;
  s: number;
  openGuard: Guard | null;
  midGuard: Guard | null;
  implied: { loss: number[]; burst: number[] };
  objective: number;
}[]) {
  const g = (x: Guard | null) =>
    x === null ? "없음      " : `${x.maxLoss.toFixed(2)}·${x.keep.toFixed(1)}`.padEnd(10);
  console.log(
    `${r.arena}→${r.rating}  ${r.s.toFixed(3).padStart(6)}   ${g(r.openGuard)}    ${g(r.midGuard)}    ${r.implied.loss.join(" · ")} | ${r.implied.burst.join(" · ")}   ${r.objective.toFixed(2)}`,
  );
}

console.log("\n사람 곡선(구간별 평균 손실):");
WINDOWS.forEach((_, w) =>
  console.log(
    `${WNAME[w]} ` +
      curve(w, "loss")
        .map(([r, v]) => `${Math.round(r)}:${v.toFixed(2)}`)
        .join(" "),
  ),
);
if (opt("out"))
  writeFileSync(
    resolve(opt("out")),
    JSON.stringify({ method: "scripts/arena/fit-unified.ts", targets: out, path }, null, 1) + "\n",
  );
