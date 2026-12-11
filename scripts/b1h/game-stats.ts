/**
 * B1h 판 단위 통계 — 규칙별 흑 이점 A(§4.5), 타라구치-10 협상(§7.1), 오프닝 수순 빈도(§3.3). `stats.ts` 가 부른다.
 */
import { EV_SCALE } from "../../src/core/bots/values";
import type { RifParseResult } from "../../src/core/rif/rif-parse";
import { COARSE, bandLabel, bandOf, rnd, sum } from "./bands";
import type { Features } from "./features";
import { gameCells, gameIndex } from "./rif-load";

const LN = Math.LN10 / 400;
const ADV_BANDS = [0, 1800, 2000, 2200, 2400, 2600, 9999];
const CB = COARSE.length - 1;
const zeros = () => new Array<number>(CB).fill(0);

/** P(교환) = logistic(intercept + slope · x) 의 최대우도. */
export function logistic(d: readonly { x: number; y: number }[]) {
  let a = 0;
  let b = 0;
  let h: [number, number, number] = [0, 0, 0];
  for (let it = 0; it < 50; it++) {
    let ga = 0;
    let gb = 0;
    h = [0, 0, 0];
    for (const { x, y } of d) {
      const p = 1 / (1 + Math.exp(-a - b * x));
      const w = p * (1 - p);
      ga += y - p;
      gb += (y - p) * x;
      h[0] += w;
      h[1] += w * x;
      h[2] += w * x * x;
    }
    const det = h[0] * h[2] - h[1] ** 2;
    const da = (h[2] * ga - h[1] * gb) / det;
    const db = (h[0] * gb - h[1] * ga) / det;
    a += da;
    b += db;
    if (Math.abs(da) + Math.abs(db) < 1e-7) break;
  }
  const det = h[0] * h[2] - h[1] ** 2;
  return {
    n: d.length,
    intercept: rnd(a),
    slope: rnd(b),
    slopeSe: rnd(Math.sqrt(h[0] / det)),
  };
}

/**
 * 타라구치 교환 기록(`R` 바꿈 · `-` 그대로, n 번째 글자 = n 번째 수 뒤)을 끝에서 거꾸로 풀어, 고를 때마다 누가
 * 골랐는지(끝의 흑 0 · 백 1)를 준다. n 번째 수 뒤에 고르는 쪽은 그 순간 그 수를 두지 않은 색이다.
 */
export function swapDeciders(swap: string): { move: number; swapped: boolean; decider: 0 | 1 }[] {
  let black: 0 | 1 = 0;
  const out: { move: number; swapped: boolean; decider: 0 | 1 }[] = [];
  for (let m = swap.length; m >= 1; m--) {
    const swapped = swap[m - 1] === "R";
    if (swapped) black = black === 0 ? 1 : 0;
    const white: 0 | 1 = black === 0 ? 1 : 0;
    out.push({ move: m, swapped, decider: m % 2 === 1 ? white : black });
  }
  return out.reverse();
}

/** 여덟 대칭의 칸 바꿈 표. */
const T8 = Array.from({ length: 8 }, (_, t) =>
  Uint8Array.from({ length: 225 }, (_, c) => {
    let x = c % 15;
    let y = (c / 15) | 0;
    if (t & 1) x = 14 - x;
    if (t & 2) y = 14 - y;
    if (t & 4) [x, y] = [y, x];
    return y * 15 + x;
  }),
);

/** 대칭 여덟 개 중 사전 순으로 가장 앞선 수순. 앞부분을 잘라도 늘 같은 꼴이다. */
export function canonicalLine(cells: ArrayLike<number>): number[] {
  let alive = T8;
  const out: number[] = [];
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]!;
    const m = Math.min(...alive.map((t) => t[c]!));
    alive = alive.filter((t) => t[c] === m);
    out.push(m);
  }
  return out;
}

interface Node {
  n: number[];
  kids: Map<number, Node>;
}
/** [칸, 레이팅대별 판 수, ...다음 수들] */
type Out = [string, number[], ...unknown[]];

export function gameStats(F: Features, rif: RifParseResult, best: Float32Array) {
  const { games: G, pos: P } = F;
  const idx = gameIndex(rif);
  const ex = rif.extras!;
  const meanR = (k: number) => (G.rb[k]! + G.rw[k]!) / 2;

  // ── 흑 이점: P(흑 점수) = logistic((R흑 − R백 + A)·ln10 / 400)
  const advantage = (rows: number[]) => {
    let A = 0;
    let info = 0;
    for (let it = 0; it < 30; it++) {
      let g = 0;
      info = 0;
      for (const k of rows) {
        const p = 1 / (1 + Math.exp(-(G.rb[k]! - G.rw[k]! + A) * LN));
        g += (G.res[k]! / 2 - p) * LN;
        info += p * (1 - p) * LN * LN;
      }
      A += g / info;
      if (Math.abs(g / info) < 0.01) break;
    }
    return {
      games: rows.length,
      blackScore: rnd(sum(rows.map((k) => G.res[k]! / 2)) / rows.length),
      draws: rnd(rows.filter((k) => G.res[k] === 1).length / rows.length),
      advantage: Math.round(A),
      se: Math.round(1 / Math.sqrt(info)),
    };
  };
  const byRule = new Map<number, number[]>();
  for (let k = 0; k < F.nGames; k++) {
    const q = byRule.get(G.rule[k]!);
    if (q) q.push(k);
    else byRule.set(G.rule[k]!, [k]);
  }
  const blackAdvantage = [...byRule]
    .filter(([, a]) => a.length >= 500)
    .sort((a, b) => b[1].length - a[1].length)
    .map(([rule, rows]) => ({
      rule: rif.rules.get(rule)!,
      all: advantage(rows),
      bands: ADV_BANDS.slice(0, -1)
        .map((_, b) => ({ b, r: rows.filter((k) => bandOf(meanR(k), ADV_BANDS) === b) }))
        .filter((x) => x.r.length >= 100)
        .map((x) => ({ ...bandLabel(x.b, ADV_BANDS), ...advantage(x.r) })),
    }));

  // ── 타라구치-10 협상
  const t10 = [...rif.rules].find(([, n]) => n === "Taraguchi-10")![0];
  const after5 = new Map<number, number>();
  for (let i = 0; i < F.nPos; i++) if (P.ply[i] === 5) after5.set(P.game[i]!, i);
  const swapBy = [1, 2, 3, 4, 5].map(() => zeros().map(() => ({ n: 0, swap: 0 })));
  const swap3 = new Map<string, { n: number; swap: number }>();
  const offers = zeros().map(() => ({ games: 0, ten: 0 }));
  const swap5: { x: number; y: number; b: number }[] = [];
  let used = 0;
  for (const k of byRule.get(t10)!) {
    const gi = idx.get(G.id[k]!)!;
    const sw = ex.swap[gi]!;
    if (!/^[R-]{5}$/.test(sw)) continue;
    used++;
    // 흑이 5수 후보 10개를 낸 판은 남은 아홉이 `alt` 에 있다. 그 판에는 4 · 5수 뒤의 교환이 없다.
    const ten = ex.alt[gi]!.split(",").filter((x) => x && x !== "-").length >= 8;
    const o = offers[bandOf(meanR(k), COARSE)]!;
    o.games++;
    if (ten) o.ten++;
    for (const d of swapDeciders(sw)) {
      if (ten && d.move >= 4) continue;
      const b = bandOf(d.decider === 0 ? G.rb[k]! : G.rw[k]!, COARSE);
      const c = swapBy[d.move - 1]![b]!;
      c.n++;
      if (d.swapped) c.swap++;
      const name = d.move === 3 ? rif.openings.get(ex.opening[gi]!) : undefined;
      if (name) {
        const q = swap3.get(name) ?? { n: 0, swap: 0 };
        q.n++;
        if (d.swapped) q.swap++;
        swap3.set(name, q);
      }
      const i = d.move === 5 ? after5.get(k) : undefined;
      // 다섯 수 뒤는 백 차례 — 백의 값이 낮을수록(흑이 좋을수록) 바꿔야 한다.
      if (i !== undefined) swap5.push({ x: -best[i]! / EV_SCALE, y: d.swapped ? 1 : 0, b });
    }
  }
  const taraguchi10 = {
    games: used,
    swapAfterMove: swapBy.map((q, m) => ({
      move: m + 1,
      byDecider: q.map((c, b) => ({
        ...bandLabel(b, COARSE),
        n: c.n,
        swapRate: rnd(c.swap / c.n),
      })),
    })),
    swapAfter3ByOpening: Object.fromEntries(
      [...swap3]
        .filter(([, q]) => q.n >= 50)
        .sort((a, b) => b[1].n - a[1].n)
        .map(([n, q]) => [n, { n: q.n, swapRate: rnd(q.swap / q.n) }]),
    ),
    swapAfter5ByEval: {
      form: "P(교환) = logistic(intercept + slope · 흑이 좋은 정도[승률 로짓]). 많이 둔 북 국면은 빠져 있음",
      byDecider: zeros().map((_, b) => ({
        ...bandLabel(b, COARSE),
        ...logistic(swap5.filter((q) => q.b === b)),
      })),
    },
    tenOffers: offers.map((o, b) => ({
      ...bandLabel(b, COARSE),
      games: o.games,
      tenRate: rnd(o.ten / o.games, 4),
    })),
  };

  // ── 오프닝 수순 나무
  const PLIES = 10;
  const MIN = 30;
  const node = (): Node => ({ n: zeros(), kids: new Map() });
  const root = node();
  const opening26 = new Map<string, number[]>();
  for (let k = 0; k < F.nGames; k++) {
    const gi = idx.get(G.id[k]!)!;
    const cb = bandOf(meanR(k), COARSE);
    const name = rif.openings.get(ex.opening[gi]!);
    if (name) {
      const q = opening26.get(name) ?? zeros();
      q[cb]!++;
      opening26.set(name, q);
    }
    let at = root;
    at.n[cb]!++;
    for (const c of canonicalLine(gameCells(rif, gi).subarray(0, PLIES))) {
      let next = at.kids.get(c);
      if (!next) at.kids.set(c, (next = node()));
      next.n[cb]!++;
      at = next;
    }
  }
  let nodes = 0;
  const square = (c: number) => String.fromCharCode(97 + (c % 15)) + (15 - ((c / 15) | 0));
  const dump = (n: Node): Out[] =>
    [...n.kids]
      .filter(([, q]) => sum(q.n) >= MIN)
      .sort((a, b) => sum(b[1].n) - sum(a[1].n))
      .map(([c, q]) => {
        nodes++;
        return [square(c), q.n, ...dump(q)] as Out;
      });
  const openings = {
    bands: zeros().map((_, b) => bandLabel(b, COARSE)),
    games: root.n,
    plies: PLIES,
    minGames: MIN,
    format: "tree 의 마디는 [칸, 레이팅대별 판 수, ...다음 수]. 대칭 여덟 개를 하나로 합침",
    openings26: Object.fromEntries([...opening26].sort((a, b) => sum(b[1]) - sum(a[1]))),
    tree: dump(root),
  };

  const J = JSON.stringify;
  const summary = [
    ...blackAdvantage.map(
      (a) =>
        `흑 ${a.rule} ${J(a.all)} ${a.bands.map((b) => `${b.from ?? "~"}:${b.advantage}±${b.se}`).join(" ")}`,
    ),
    `교환(${used}판) ${taraguchi10.swapAfterMove.map((m) => `${m.move}수[${m.byDecider.map((d) => d.swapRate).join(" ")}]`).join(" ")}`,
    `5수 뒤 교환 ${J(taraguchi10.swapAfter5ByEval.byDecider)}`,
    `10수 제시 ${J(taraguchi10.tenOffers)}`,
    `오프닝 마디 ${nodes}`,
  ];
  return { blackAdvantage, taraguchi10, openings, summary };
}
