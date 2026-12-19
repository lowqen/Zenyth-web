/**
 * 봇의 국면 단계별 사람 닮음(2026-12-14 전수 조사). `blunder-diag.ts` 와 같은 잣대(3M 노드 채점, 결판 · 외길 제외,
 * 레이팅 흐린 선수 제외)로, 봇마다 단계(초반 5~14수 · 중반 15~29 · 후반 30~59)와 개시(균형 · 자유 렌주 · 타라구치-10)
 * 별로 평균 손실 · δ≥2 비율 · 터짐(팽팽한 국면을 한 수에 5% 아래로) · 한 방(짧은 승리 수순을 내줌)을 재고, 사람 곡선에서
 * 같은 값을 내는 레이팅(«닮은 레이팅»)을 거꾸로 읽는다. 오차는 판을 다시 뽑는 부트스트랩(95%)이다.
 *
 *   pnpm exec tsx scripts/arena/profile.ts --games work/deep/out --scores work/deep/out [--human work/b1h/agg] [--json f]
 *     [--color black|white]
 *     [--windows 5,7,9,11,15]   단계 대신 이 경계로 자른 구간(수 번호, 0부터)
 *     [--skip-first k]   사람 판마다 처음 채점한 수(북을 벗어난 수)부터 k 수(plies)는 뺀다 — 북을 벗어나는 수에 실수가
 *                        몰리는 선택 편향을 재는 민감도 확인용
 *     [--no-human]       사람 특징 파일(`work/b1h/agg`, 개발 PC 에만 있음) 없이 봇 값만: «닮은 레이팅» 자리에 잰 값
 *                        (평균 손실 · δ≥2 · 터짐 · 한 방 비율)과 그 95% 를 그대로 둔다. 봇끼리 견줄 때(Actions) 쓴다.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EV_SCALE, MATE_VALUE, rawValue } from "../../src/core/bots/values";
import { fromKey } from "../../src/core/model/move";
import { ROSTER } from "../../src/core/bots/roster";
import { levelOf } from "../../src/core/bots/levels";
import type { SearchRec } from "../b1h/common";
import { NBEST, NONE, readFeatures } from "../b1h/features";
import type { GameResult } from "./game";
import { human } from "./human-loss";
import { LEVELS } from "./levels";
import { moveLoss } from "./loss";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const CLAMP = 1000;
const DECIDED = Math.log(19) * EV_SCALE;
const LOST = -15_000;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const raw = ([k, ev, mate]: SearchRec["c"][number]) => rawValue({ move: fromKey(k, 15), ev, mate });
const killMoves = (v: number) => (v <= LOST ? Math.ceil((v + MATE_VALUE) / 20) : Infinity);
const pct = (v: number) => 1 / (1 + Math.exp(-clamp(v) / EV_SCALE));

const WIN_ARG = args.indexOf("--windows");
/** 단계 구간(수 번호, 0부터). `--windows 5,8,11,15` 처럼 경계를 주면 그 구간으로 잘게 본다. */
export const WINDOWS: readonly (readonly [number, number])[] =
  WIN_ARG >= 0
    ? args[WIN_ARG + 1]!.split(",")
        .map(Number)
        .flatMap((x, k, a) => (k + 1 < a.length ? [[x, a[k + 1]!] as const] : []))
    : [
        [5, 15],
        [15, 30],
        [30, 60],
      ];
const WNAME = WIN_ARG >= 0 ? WINDOWS.map(([a, b]) => `${a}~${b - 1}수`) : ["초반", "중반", "후반"];
const windowOf = (ply: number) => WINDOWS.findIndex(([a, b]) => ply >= a && ply < b);

/** 한 판 · 한 쪽 · 한 단계의 합. */
interface Acc {
  n: number;
  loss: number;
  big2: number;
  even: number;
  burst: number;
  kill: number;
}
const acc = (): Acc => ({ n: 0, loss: 0, big2: 0, even: 0, burst: 0, kill: 0 });
function add(t: Acc, d: number, own: number, best: number) {
  t.n++;
  t.loss += d;
  if (d >= 2) t.big2++;
  if (best > LOST && killMoves(own) <= 4) t.kill++;
  if (pct(best) >= 0.25 && pct(best) <= 0.75) {
    t.even++;
    if (pct(own) <= 0.05) t.burst++;
  }
}
const merge = (a: Acc, b: Acc) => {
  a.n += b.n;
  a.loss += b.loss;
  a.big2 += b.big2;
  a.even += b.even;
  a.burst += b.burst;
  a.kill += b.kill;
};
type Metric = "loss" | "big2" | "burst" | "kill";
const METRICS: Metric[] = ["loss", "big2", "burst", "kill"];
const value = (t: Acc, m: Metric) =>
  m === "loss"
    ? t.loss / t.n
    : m === "big2"
      ? t.big2 / t.n
      : m === "burst"
        ? t.burst / Math.max(1, t.even)
        : t.kill / t.n;

// ── 사람 곡선 ─────────────────────────────────────────────────────────────────────────────
const EDGES = [
  0, 1500, 1600, 1700, 1800, 1900, 2000, 2100, 2200, 2300, 2400, 2500, 2600, 2700, 2800, 9999,
];
const NO_HUMAN = args.includes("--no-human");
const H = WINDOWS.map(() => EDGES.slice(1).map(acc));
const Hr = WINDOWS.map(() => EDGES.slice(1).map(() => [0, 0]));
if (!NO_HUMAN) {
  const F = readFeatures(resolve(opt("human", "work/b1h/agg")));
  const { pos: P, games: G } = F;
  const SKIP = Number(opt("skip-first", "0"));
  const firstPly = new Map<number, number>();
  for (let i = 0; i < F.nPos; i++) {
    const g = P.game[i]!;
    const f = firstPly.get(g);
    if (f === undefined || P.ply[i]! < f) firstPly.set(g, P.ply[i]!);
  }
  for (let i = 0; i < F.nPos; i++) {
    const n = P.nc[i]!;
    const w = windowOf(P.ply[i]!);
    if (n < 2 || w < 0) continue;
    if (P.ply[i]! < firstPly.get(P.game[i]!)! + SKIP) continue;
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
    const d = Math.max(0, top - v) / EV_SCALE;
    const r = (black ? G.rb : G.rw)[P.game[i]!]!;
    const b = EDGES.findIndex((e, k) => r >= e && r < EDGES[k + 1]!);
    add(H[w]![b]!, d, own, bestRaw);
    Hr[w]![b]![0]! += r;
    Hr[w]![b]![1]!++;
  }
}
/** 단계 w 의 사람 곡선: [평균 레이팅, 값]. 표본 300 국면 넘는 띠만. */
const curve = (w: number, m: Metric) =>
  H[w]!.map((t, b) => [Hr[w]![b]![0]! / Math.max(1, Hr[w]![b]![1]!), value(t, m), t.n] as const)
    .filter((x) => x[2] >= 300 && (m !== "burst" || H[w]![EDGES.length - 2]!.even > 0))
    .map((x) => [x[0], x[1]] as [number, number]);
/** 값 x 를 내는 사람 레이팅(곡선은 레이팅이 오를수록 값이 준다). 끝 밖은 끝 두 점으로 늘인다. */
function implied(w: number, m: Metric, x: number): number {
  if (NO_HUMAN) return x;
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

// ── 봇 ────────────────────────────────────────────────────────────────────────────────────
const read = <T>(dir: string, re: RegExp): T[] =>
  dir
    .split(",")
    .filter(Boolean)
    .flatMap((d) =>
      (readdirSync(resolve(d), { recursive: true }) as string[])
        .filter((f) => re.test(f.split(/[\\/]/).pop()!))
        .flatMap((f) =>
          readFileSync(join(resolve(d), f), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l) as T),
        ),
    );
/** `--color black|white`: 그 색의 수만(흑백 이점을 가를 때). */
const COLOR = opt("color") === "black" ? 0 : opt("color") === "white" ? 1 : null;
const games = new Map(read<GameResult>(opt("games"), /^games-\d+\.jsonl$/).map((g) => [g.id, g]));
const scores = read<ScoreRec>(opt("scores"), /^scores-\d+\.jsonl$/);
const kindOf = (g: GameResult) =>
  g.openingName === "free" ? "free" : g.openingName === "t10" ? "t10" : "bal";
const KINDS = ["bal", "free", "t10", "all"] as const;
/** 봇 → 개시 → 판마다 [단계별 합]. */
const per = new Map<string, Map<string, Acc[][]>>();
for (const s of scores) {
  const g = games.get(s.id);
  if (!g) continue;
  const sides = new Map<string, Acc[]>();
  for (const p of s.p) {
    const w = windowOf(p.i);
    if (w < 0) continue;
    const played = g.moves[p.i]!;
    const d = moveLoss(p, played, human.scoring.childOffset);
    if (d === null) continue;
    const at = p.f!.c.find((c) => c[0] === played);
    const own = at ? raw(at) : -raw(p.ch!.c[0]!);
    const best = Math.max(...p.f!.c.map(raw));
    if (COLOR !== null && p.i % 2 !== COLOR) continue;
    const bot = p.i % 2 === 0 ? g.black : g.white;
    const key = `${bot}\t${p.i % 2}`;
    const a = sides.get(key) ?? WINDOWS.map(acc);
    sides.set(key, a);
    add(a[w]!, d, own, best);
  }
  for (const [key, a] of sides) {
    const bot = key.split("\t")[0]!;
    const m = per.get(bot) ?? new Map<string, Acc[][]>();
    per.set(bot, m);
    for (const k of [kindOf(g), "all"]) {
      const l = m.get(k) ?? [];
      m.set(k, l);
      l.push(a);
    }
  }
}

const sum = (list: Acc[][], w: number) => {
  const t = acc();
  for (const a of list) merge(t, a[w]!);
  return t;
};
function boot(list: Acc[][], w: number, m: Metric, reps = 300): [number, number] {
  const xs: number[] = [];
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32) as number;
  for (let r = 0; r < reps; r++) {
    const t = acc();
    for (let k = 0; k < list.length; k++) merge(t, list[Math.floor(rnd() * list.length)]![w]!);
    if (t.n > 0) xs.push(implied(w, m, value(t, m)));
  }
  xs.sort((a, b) => a - b);
  return [xs[Math.floor(0.025 * xs.length)] ?? NaN, xs[Math.floor(0.975 * xs.length)] ?? NaN];
}

const levelOfBot = new Map(LEVELS.map((l) => [l.bot, l.level]));
const label = (bot: string) => {
  const lv = levelOfBot.get(bot);
  if (lv !== undefined)
    return { name: `${String(lv).padStart(2)} ${bot}`, sort: lv, ref: levelOf(lv).bot };
  const id = bot.startsWith("bot:") ? bot.slice(4).split("@")[0]! : bot;
  const r = ROSTER.find((x) => x.id === id);
  return { name: `   ${id}`, sort: 100 + (r?.target ?? 0) / 10000, ref: r ?? null };
};
const out: Record<string, unknown> = {};
/** 닮은 레이팅은 정수로, `--no-human` 의 잰 값(비율 · 로짓)은 소수 셋째 자리까지. */
const f0 = (x: number) =>
  Number.isFinite(x) ? (NO_HUMAN ? x.toFixed(3) : Math.round(x).toString()) : "—";
for (const kind of KINDS) {
  console.log(`\n== ${kind} (닮은 레이팅: 평균 손실 · δ≥2 · 터짐 · 한 방, [95%])`);
  console.log(
    "봇                         목표   지금  | " +
      WNAME.map((w) => `${w}: 국면 평균δ→닮음[95%] · δ≥2→ · 터짐%→ · 한방%`.padEnd(10)).join(" | "),
  );
  const rows = [...per.entries()]
    .map(([bot, m]) => ({ bot, list: m.get(kind) ?? [], l: label(bot) }))
    .filter((x) => x.list.length > 0)
    .sort((a, b) => a.l.sort - b.l.sort);
  for (const { bot, list, l } of rows) {
    const target = l.ref?.target ?? NaN;
    const now = l.ref?.rating ?? NaN;
    const cells = WINDOWS.map((_, w) => {
      const t = sum(list, w);
      if (t.n < 30) return `${String(t.n).padStart(5)}  —`;
      const im = METRICS.map((m) => implied(w, m, value(t, m)));
      const [lo, hi] = boot(list, w, "loss");
      const burstCi = boot(list, w, "burst");
      out[`${kind}|${bot}|${w}`] = {
        n: t.n,
        even: t.even,
        loss: value(t, "loss"),
        big2: value(t, "big2"),
        burst: value(t, "burst"),
        kill: value(t, "kill"),
        implied: Object.fromEntries(METRICS.map((m, k) => [m, im[k]])),
        lossCi: [lo, hi],
        burstCi,
        target,
        now,
      };
      return `${String(t.n).padStart(5)} ${value(t, "loss").toFixed(2)}→${f0(im[0]!)}[${f0(lo)}~${f0(hi)}] · ${(100 * value(t, "big2")).toFixed(1)}→${f0(im[1]!)} · ${(100 * value(t, "burst")).toFixed(1)}→${f0(im[2]!)} · ${(100 * value(t, "kill")).toFixed(1)}`;
    });
    console.log(
      `${l.name.padEnd(26)} ${f0(target).padStart(5)} ${f0(now).padStart(5)}  | ${cells.join(" | ")}`,
    );
  }
}
if (!NO_HUMAN) console.log("\n사람 곡선(단계별 평균 손실 · 터짐%):");
if (!NO_HUMAN)
  WINDOWS.forEach((_, w) =>
    console.log(
      `${WNAME[w]} ` +
        curve(w, "loss")
          .map(
            ([r, v], k) =>
              `${Math.round(r)}:${v.toFixed(2)}/${(100 * curve(w, "burst")[k]![1]).toFixed(1)}`,
          )
          .join(" "),
    ),
  );
if (opt("json")) writeFileSync(resolve(opt("json")), JSON.stringify(out, null, 1));
