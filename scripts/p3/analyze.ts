/**
 * P3 KataGomo 결과(시험 · 본 실행) — `sample.ts` 의 토막을 KataGomo 로 잰 값(`vast.ps1 batch` 결과)과 Rapfi 값을 견준다.
 *
 *   pnpm exec tsx scripts/p3/analyze.ts --dir work/p3/test [--main-moves 70000] [--dph 0.3] [--decided 0.99] [--rows rows.json]
 *
 * `--rows` 는 수마다 [사람 0 · 봇 1, 판, 둔 쪽, 수 번호, KataGomo 손실, Rapfi 손실] 을 써 두어 `cross.ts` 가 읽는다.
 *
 * 손실은 두 잣대 모두 둘 차례 쪽 승률의 로짓(Rapfi 는 ev / 200)이고 ±5 에서 자른다. KataGomo 의 둔 수 값은 그 수의
 * visits 가 `MIN_VISITS` 이상이면 후보 값을, 아니면 둔 뒤 국면의 값(뒤집음)을 쓴다. 결판난 국면(최선 승률 95% 넘음 ·
 * 5% 아래)과 외길(두 번째 후보와 로짓 2 넘게 차이)은 B1h 처럼 뺀다.
 */
import { createReadStream, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { LOSS_EDGES, lossBin } from "../b1h/rating-from-loss";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string => {
  const i = args.indexOf(`--${k}`);
  const v = i >= 0 ? args[i + 1] : d;
  if (v === undefined) throw new Error(`--${k} 가 필요해요`);
  return v;
};
const dir = resolve(opt("dir"));
const MAIN_MOVES = Number(opt("main-moves", "70000"));
const MIN_VISITS = 30;
const CLAMP = 5;
/** 결판 기준(최선 승률). B1h 는 95%. `--decided 0.99` 로 넓혀 볼 수 있다. */
const DECIDED_P = Number(opt("decided", "0.95"));
const DECIDED = Math.log(DECIDED_P / (1 - DECIDED_P));
const FORCED = 2;

interface Seg {
  id: string;
  kind: "human" | "bot";
  start: number;
  side: (number | string)[];
  rapfi: (number | null)[];
}
const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as {
  seg: number;
  visits: number;
  deepVisits: number;
  segs: Seg[];
};

interface MoveInfo {
  move: string;
  visits: number;
  winrate: number;
  drawrate?: number;
  order: number;
}
interface Res {
  id: string;
  turnNumber: number;
  moveInfos?: MoveInfo[];
  rootInfo?: { winrate: number; visits: number };
  error?: string;
}
/** 분석 하나를 줄여 둔 것: 뿌리 visits · 뿌리 기댓값 · 후보(차례대로, 최선 + MIN_VISITS 이상)[수, visits, 기댓값]. */
interface Compact {
  rv: number;
  root: number;
  mi: [string, number, number][];
}
/** 둘 차례 쪽 기댓값(비김은 반으로 센다). */
const expOf = (x: { winrate: number; drawrate?: number }) => x.winrate + (x.drawrate ?? 0) / 2;

// ── 결과 읽기: out/ 의 results*.jsonl.gz 를 모두(본 실행은 서버마다 하나), 한 줄씩 줄여 둔다 ─────────────
const res = new Map<string, Compact>();
const errors: string[] = [];
let other = 0;
const outDir = join(dir, "out");
for (const file of readdirSync(outDir)
  .filter((x) => /^results.*\.jsonl\.gz$/.test(x))
  .sort()) {
  const rl = createInterface({ input: createReadStream(join(outDir, file)).pipe(createGunzip()) });
  let n = 0;
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      const r = JSON.parse(line) as Res;
      if (r.error) errors.push(r.error);
      else if (r.moveInfos && r.rootInfo) {
        const mi = [...r.moveInfos]
          .sort((x, y) => x.order - y.order)
          .filter((x, k) => k === 0 || x.visits >= MIN_VISITS)
          .map((x) => [x.move.toUpperCase(), x.visits, expOf(x)] as [string, number, number]);
        res.set(`${r.id}#${r.turnNumber}`, { rv: r.rootInfo.visits, root: expOf(r.rootInfo), mi });
        n++;
      } else other++;
    }
  } catch (e) {
    // 시간 상한으로 끊긴 서버의 도중 결과는 끝이 잘려 있을 수 있다 — 읽은 데까지 쓴다.
    console.log(`  ${file}: ${n}줄에서 끊김 (${(e as Error).message})`);
  }
  console.log(`  ${file}: 분석 ${n}개`);
}
console.log(
  `결과: 분석 ${res.size}개 · 오류 ${errors.length}${errors.length ? ` (예: ${errors[0]})` : ""} · 그 밖 ${other}`,
);

// ── 서버 처리량: 서버마다 KV_BATCH_DONE 의 엔진 시간, 끝을 못 본 서버는 진행 기록으로 ────────────────
let engineSec = 0;
let doneLines = 0;
for (const file of readdirSync(outDir)
  .filter((x) => /^server.*\.log$/.test(x))
  .sort()) {
  const log = readFileSync(join(outDir, file), "utf8");
  const m = /KV_BATCH_DONE (\d+) (\d+)/.exec(log);
  const thr = /분석 엔진: [^\n]*/.exec(log);
  console.log(
    `  ${file}: ${m ? `분석 ${m[1]}개 · 엔진 ${m[2]}초` : "끝 표시 없음"}${thr ? ` · ${thr[0]}` : ""}`,
  );
  if (m) {
    engineSec += Number(m[2]);
    doneLines += Number(m[1]);
  }
}
const visitsPerLine = [...res.values()].reduce((s, r) => s + r.rv, 0) / res.size;
const vps = (doneLines * visitsPerLine) / engineSec;
console.log(
  `처리량(GPU 한 대): 분석 하나 평균 root visits ${Math.round(visitsPerLine)} · 초당 ${Math.round(vps)} visits · 분석 하나 ${(engineSec / doneLines).toFixed(3)}초`,
);

// ── 손실 ────────────────────────────────────────────────────────────────────────────────
const logit = (p: number) => {
  const q = Math.min(1 - 1e-9, Math.max(1e-9, p));
  return Math.max(-CLAMP, Math.min(CLAMP, Math.log(q / (1 - q))));
};

interface Row {
  kind: "human" | "bot";
  side: number | string;
  ply: number;
  kata: number | null;
  rapfi: number | null;
}
/** 잴 수 없었던 까닭(사람 · 봇마다). */
const why = { human: new Map<string, number>(), bot: new Map<string, number>() };
let whyKind: "human" | "bot" = "human";
const skip = (k: string) => {
  why[whyKind].set(k, (why[whyKind].get(k) ?? 0) + 1);
  return null;
};
function kataLoss(id: string, ply: number, played: string): number | null {
  const a = res.get(`${id}#${ply}`);
  const b = res.get(`${id}#${ply + 1}`);
  if (!a) return skip("결과 없음");
  const best = logit(a.mi[0]![2]);
  if (best >= DECIDED) return skip("결판(이김)");
  if (best <= -DECIDED) return skip("결판(짐)");
  // 두 번째 후보가 MIN_VISITS 도 못 받았으면 외길로 본다.
  const second = a.mi[1];
  if (!second) return skip("외길(둘째 후보 visits 모자람)");
  if (best - logit(second[2]) >= FORCED) return skip("외길(둘째 후보 손실 2 넘음)");
  const at = a.mi.find((x) => x[0] === played.toUpperCase());
  let own: number;
  if (at && at[1] >= MIN_VISITS) own = logit(at[2]);
  else if (b) own = -logit(b.root);
  else return skip("둔 뒤 값 없음");
  return Math.max(0, best - own);
}

const queries = readFileSync(join(dir, "queries.jsonl"), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l) as { id: string; moves: [string, string][] });
const movesOf = new Map(queries.map((q) => [q.id, q.moves]));

function rowsOf(suffix: string): Row[] {
  return index.segs.flatMap((s) =>
    s.side.map((side, k) => {
      const ply = s.start + k;
      const played = movesOf.get(s.id)![ply]![1];
      whyKind = s.kind;
      return {
        kind: s.kind,
        side,
        ply,
        kata: kataLoss(s.id + suffix, ply, played),
        rapfi: s.rapfi[k] ?? null,
      };
    }),
  );
}
const rows = rowsOf("");
const rowsOut = args.includes("--rows") ? opt("rows") : null;
if (rowsOut) {
  const r3 = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 1000);
  const out = index.segs.flatMap((sg, i) =>
    rows
      .slice(i * index.seg, (i + 1) * index.seg)
      .map((r) => [
        r.kind === "human" ? 0 : 1,
        (sg as Seg & { game: number }).game,
        r.side,
        r.ply,
        r3(r.kata),
        r3(r.rapfi),
      ]),
  );
  writeFileSync(
    resolve(rowsOut),
    JSON.stringify({ decided: DECIDED_P, visits: index.visits, rows: out }),
  );
  console.log(`수 ${out.length}개를 ${rowsOut} 에 썼어요`);
}

const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
function pearson(x: number[], y: number[]) {
  const mx = mean(x);
  const my = mean(y);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < x.length; i++) {
    sxy += (x[i]! - mx) * (y[i]! - my);
    sxx += (x[i]! - mx) ** 2;
    syy += (y[i]! - my) ** 2;
  }
  return sxy / Math.sqrt(sxx * syy);
}
const rank = (a: number[]) => {
  const o = a.map((v, i) => [v, i] as const).sort((p, q) => p[0] - q[0]);
  const r = new Array<number>(a.length);
  for (let i = 0; i < o.length;) {
    let j = i;
    while (j + 1 < o.length && o[j + 1]![0] === o[i]![0]) j++;
    for (let k = i; k <= j; k++) r[o[k]![1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
};
const pct = (a: number[], f: (x: number) => boolean) =>
  ((100 * a.filter(f).length) / a.length).toFixed(0);
const f2 = (x: number) => x.toFixed(2);

function summary(label: string, rs: Row[]) {
  const k = rs.map((r) => r.kata).filter((x): x is number => x !== null);
  const both = rs.filter((r) => r.kata !== null && r.rapfi !== null);
  const kx = both.map((r) => r.kata!);
  const rx = both.map((r) => r.rapfi!);
  const line = (n: string, a: number[]) =>
    `${n} 평균 ${f2(mean(a))} · 0 ${pct(a, (x) => x < 1e-6)}% · ≥0.5 ${pct(a, (x) => x >= 0.5)}% · ≥2 ${pct(a, (x) => x >= 2)}%`;
  console.log(
    `${label}: 수 ${rs.length} · KataGomo 로 잼 ${k.length} · 둘 다 ${both.length}` +
      (both.length > 2
        ? ` · 상관 ${f2(pearson(kx, rx))} (순위 ${f2(pearson(rank(kx), rank(rx)))})` +
          ` · 같은 구간 ${pct(
            both.map((r) => +(lossBin(r.kata!) === lossBin(r.rapfi!))),
            (x) => x === 1,
          )}%`
        : ""),
  );
  if (both.length > 2) {
    console.log(`  ${line("KataGomo", kx)}`);
    console.log(`  ${line("Rapfi   ", rx)}`);
  }
}

for (const k of ["human", "bot"] as const) {
  const m = why[k];
  const n = rows.filter((r) => r.kind === k).length;
  console.log(
    `${k === "human" ? "사람" : "봇"} 잴 수 없음: ${[...m].map(([w, c]) => `${w} ${((100 * c) / n).toFixed(0)}%`).join(" · ")}`,
  );
}
console.log(`\n손실(로짓, 같은 수끼리) — 구간 경계 ${LOSS_EDGES.slice(1).join(" · ")}`);
summary("전체", rows);
summary(
  "사람",
  rows.filter((r) => r.kind === "human"),
);
summary(
  "봇",
  rows.filter((r) => r.kind === "bot"),
);
for (const [lo, hi] of [
  [0, 1700],
  [1700, 1900],
  [1900, 2100],
  [2100, 2300],
  [2300, 9999],
] as const)
  summary(
    `  사람 ${lo}~${hi === 9999 ? "" : hi}`,
    rows.filter((r) => r.kind === "human" && (r.side as number) >= lo && (r.side as number) < hi),
  );

// ── 깊이: 같은 토막을 visits 를 늘려 다시 ───────────────────────────────────────────────────
const deepIds = new Set(
  [...res.keys()].filter((k) => k.includes("@deep")).map((k) => k.split("@")[0]!),
);
if (deepIds.size) {
  const shallow = rows.filter((_, i) => deepIds.has(index.segs[Math.floor(i / index.seg)]!.id));
  const deep = rowsOf("@deep").filter((_, i) =>
    deepIds.has(index.segs[Math.floor(i / index.seg)]!.id),
  );
  const pairs = shallow
    .map((r, i) => [r.kata, deep[i]!.kata] as const)
    .filter((p): p is readonly [number, number] => p[0] !== null && p[1] !== null);
  const d = pairs.map(([a, b]) => b - a);
  console.log(
    `\n깊이(${index.visits} → ${index.deepVisits} visits, 토막 ${deepIds.size}개 · 수 ${pairs.length}): ` +
      `평균 차이 ${f2(mean(d))} · 평균 |차이| ${f2(mean(d.map(Math.abs)))} · 상관 ${f2(
        pearson(
          pairs.map((p) => p[0]),
          pairs.map((p) => p[1]),
        ),
      )}` +
      ` · 같은 구간 ${pct(
        pairs.map(([a, b]) => +(lossBin(a) === lossBin(b))),
        (x) => x === 1,
      )}%`,
  );
}

// ── 본 실행 견적 ────────────────────────────────────────────────────────────────────────
if (Number.isFinite(vps)) {
  const dph = Number(opt("dph", "0.35"));
  const turns = (MAIN_MOVES * (index.seg + 1)) / index.seg;
  const hours = (turns * index.visits) / vps / 3600;
  console.log(
    `\n본 실행 견적(잴 수 ${MAIN_MOVES.toLocaleString()} · ${index.visits} visits · 토막 ${index.seg}수): 분석 ${Math.round(turns).toLocaleString()}번 · ` +
      `${hours.toFixed(1)}시간 · 4090 한 대 $${dph}/h 로 약 $${(hours * dph + 0.1).toFixed(2)}`,
  );
}
