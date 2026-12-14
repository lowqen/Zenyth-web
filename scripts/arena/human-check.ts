/**
 * 사람 닮음 점검(docs/봇-전수조사-2026-12-14.md §3 «목표»). 전수 조사 · 4단계 최종 아레나의 결과 파일을 읽어 봇마다
 * 통과 · 실패를 판정해요. 기준은 결과를 보기 전에 정한 아래 값이고, 바꾸면 «규칙 변경»으로 문서에 적어요.
 *
 *   pnpm exec tsx scripts/arena/human-check.ts --profile p.json --hidden h.json --games <판 · 수 기록 폴더>
 *     [--adaptive <적응형 폴더>] [--out check.json]
 *
 *   --profile   `profile.ts --json` (단계 · 개시별 평균 손실 · 터짐의 닮은 레이팅과 95%)
 *   --hidden    `hidden.ts --all --out` (숨은 위협 놓침의 닮은 레이팅과 95%)
 *   --games     `games-*.jsonl` 와 `trace-*.jsonl`(`run.ts --trace`): 되풀이 · 기기 시간
 *   --adaptive  `adaptive-sim.ts` 의 `adaptive-*.jsonl`: 첫 판 점수
 *
 * 판정(봇 목표가 사람 자료 범위 1,450~2,850 안일 때만, 밖이면 «참고»):
 *   단계 손실   초반 · 중반 · 후반 × 균형 개시(늘) · 자유 렌주 · 타라구치-10(국면 100개 이상일 때)의 평균 손실 닮은
 *              레이팅 95% 범위가 목표 ±150 과 겹쳐요
 *   중반 터짐   같은 방법(균형 개시)
 *   숨은 위협   같은 방법(모든 개시를 합쳐)
 * 모든 봇:
 *   되풀이      자유 렌주에서 두 번 넘게 만난 같은 수순(20수 안)에서 같은 수를 둔 비율 75% 이하(25단계 빼고)
 *   기기 시간   A16 환산(초당 3.3만 노드) 한 수 95% 값 2.5초 이하
 * 적응형: 고정 상대와 첫 판 점수 25~75%.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROSTER } from "../../src/core/bots/roster";
import type { GameResult, TraceRow } from "./game";
import { LEVELS } from "./levels";

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};

export const RULES = {
  tol: 150,
  humanLo: 1450,
  humanHi: 2850,
  minPositions: 100,
  repeatMax: 0.75,
  repeatMinPositions: 10,
  a16NodesPerSec: 33_000,
  timeP95: 2.5,
  adaptiveFirst: [0.25, 0.75] as const,
} as const;

const WNAME = ["초반", "중반", "후반"] as const;
const KINDS = ["bal", "free", "t10"] as const;

const lines = <T>(dir: string, re: RegExp): T[] =>
  (readdirSync(resolve(dir), { recursive: true }) as string[])
    .filter((f) => re.test(f.split(/[\\/]/).pop()!))
    .flatMap((f) =>
      readFileSync(join(resolve(dir), f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );

/** 아레나 이름 → 보여 줄 이름 · 목표(25단계는 null) · 정렬. */
function who(bot: string): { name: string; target: number | null; sort: number } {
  const l = LEVELS.find((x) => x.bot === bot);
  if (l) return { name: `${l.level}단계`, target: l.target, sort: l.level };
  const id = bot.startsWith("bot:") ? bot.slice(4).split("@")[0]! : bot;
  const r = ROSTER.find((x) => x.id === id);
  return r
    ? { name: id, target: r.target, sort: 100 + r.target / 10_000 }
    : { name: bot, target: null, sort: 200 };
}

interface Check {
  rule: string;
  pass: boolean | null;
  value: string;
}
const checks = new Map<string, Check[]>();
const put = (bot: string, c: Check) => checks.set(bot, [...(checks.get(bot) ?? []), c]);
const overlaps = (ci: readonly number[], t: number) =>
  ci[0]! <= t + RULES.tol && ci[1]! >= t - RULES.tol;
const judged = (t: number | null): t is number =>
  t !== null && t >= RULES.humanLo && t <= RULES.humanHi;
const r0 = (x: number) => (Number.isFinite(x) ? Math.round(x).toString() : "—");

// 1. 단계 손실 · 중반 터짐
const profile = JSON.parse(readFileSync(resolve(opt("profile")!), "utf8")) as Record<
  string,
  {
    n: number;
    implied: { loss: number; burst: number };
    lossCi: [number, number];
    burstCi?: [number, number];
  }
>;
const bots = new Set<string>();
for (const key of Object.keys(profile)) bots.add(key.split("|")[1]!);
for (const bot of bots) {
  const t = who(bot).target;
  for (const kind of KINDS)
    WNAME.forEach((w, i) => {
      const p = profile[`${kind}|${bot}|${i}`];
      const rule = `${kind} ${w} 손실`;
      if (!p || p.n < RULES.minPositions) {
        if (kind === "bal") put(bot, { rule, pass: null, value: `국면 ${p?.n ?? 0}` });
        return;
      }
      const v = `${r0(p.implied.loss)}[${r0(p.lossCi[0])}~${r0(p.lossCi[1])}]`;
      put(bot, { rule, pass: judged(t) ? overlaps(p.lossCi, t) : null, value: v });
      if (kind === "bal" && i === 1 && p.burstCi && Number.isFinite(p.implied.burst))
        put(bot, {
          rule: "bal 중반 터짐",
          pass: judged(t) ? overlaps(p.burstCi, t) : null,
          value: `${r0(p.implied.burst)}[${r0(p.burstCi[0])}~${r0(p.burstCi[1])}]`,
        });
    });
}

// 2. 숨은 위협
const hidden = JSON.parse(readFileSync(resolve(opt("hidden")!), "utf8")) as {
  rows: { bot: string; hidden: number; ci: [number, number] }[];
};
for (const r of hidden.rows) {
  const t = who(r.bot).target;
  put(r.bot, {
    rule: "숨은 위협",
    pass: judged(t) ? overlaps(r.ci, t) : null,
    value: `${r.hidden}[${r.ci[0]}~${r.ci[1]}]`,
  });
}

// 3. 되풀이(자유 렌주)
const games = lines<GameResult>(opt("games")!, /^games-\d+\.jsonl$/);
const seen = new Map<string, Map<string, { n: number; moves: Set<number> }>>();
for (const g of games.filter((x) => x.openingName === "free"))
  for (let i = g.opening.length; i < Math.min(g.moves.length, 20); i++) {
    const bot = i % 2 === 0 ? g.black : g.white;
    const m = seen.get(bot) ?? new Map<string, { n: number; moves: Set<number> }>();
    seen.set(bot, m);
    const key = g.moves.slice(0, i).join(",");
    const s = m.get(key) ?? { n: 0, moves: new Set<number>() };
    m.set(key, s);
    s.n++;
    s.moves.add(g.moves[i]!);
  }
for (const [bot, m] of seen) {
  const rep = [...m.values()].filter((s) => s.n >= 2);
  if (rep.length < RULES.repeatMinPositions) continue;
  const same = rep.filter((s) => s.moves.size === 1).length / rep.length;
  put(bot, {
    rule: "자유 렌주 되풀이",
    pass: bot === "max" ? null : same <= RULES.repeatMax,
    value: `${(100 * same).toFixed(0)}%(${rep.length})`,
  });
}

// 4. 기기 시간
const traces = lines<{ id: number; t: TraceRow[] }>(opt("games")!, /^trace-\d+\.jsonl$/);
const byId = new Map(games.map((g) => [g.id, g]));
const secs = new Map<string, number[]>();
for (const { id, t } of traces) {
  const g = byId.get(id);
  if (!g) continue;
  for (const row of t) {
    const bot = row[0] % 2 === 0 ? g.black : g.white;
    secs.set(bot, [...(secs.get(bot) ?? []), row[8] / RULES.a16NodesPerSec]);
  }
}
for (const [bot, xs] of secs) {
  xs.sort((a, b) => a - b);
  const p95 = xs[Math.floor(0.95 * (xs.length - 1))]!;
  put(bot, {
    rule: "A16 한 수 95%",
    pass: p95 <= RULES.timeP95,
    value: `${p95.toFixed(1)}초(최대 ${xs.at(-1)!.toFixed(1)})`,
  });
}

// 5. 적응형
const adaptiveDir = opt("adaptive");
const adaptive: Record<string, { games: number; score: number; pass: boolean }> = {};
if (adaptiveDir) {
  const rows = lines<{ bot: string; opp: number; start: string; botScore: number }>(
    adaptiveDir,
    /^adaptive-\d+\.jsonl$/,
  );
  const grp = new Map<string, number[]>();
  for (const r of rows) {
    const k = `${r.bot}|${r.opp}|${r.start}`;
    grp.set(k, [...(grp.get(k) ?? []), r.botScore]);
  }
  for (const [k, xs] of grp) {
    const score = xs.reduce((s, x) => s + x, 0) / xs.length;
    adaptive[k] = {
      games: xs.length,
      score,
      pass: score >= RULES.adaptiveFirst[0] && score <= RULES.adaptiveFirst[1],
    };
  }
}

// 결과
const order = [...checks.keys()].sort((a, b) => who(a).sort - who(b).sort);
let fail = 0;
let unjudged = 0;
for (const bot of order) {
  const cs = checks.get(bot)!;
  const bad = cs.filter((c) => c.pass === false);
  fail += bad.length;
  unjudged += cs.filter((c) => c.pass === null).length;
  const w = who(bot);
  console.log(
    `${(bad.length ? "✗ " : "✓ ") + w.name.padEnd(12)} 목표 ${String(w.target ?? "—").padStart(4)}  ` +
      (bad.length ? bad.map((c) => `${c.rule} ${c.value}`).join(" · ") : "모두 통과(또는 참고)"),
  );
}
const aBad = Object.entries(adaptive).filter(([, v]) => !v.pass);
if (adaptiveDir)
  console.log(
    `적응형 첫 판: ${Object.keys(adaptive).length}묶음 중 벗어남 ${aBad.length}` +
      (aBad.length
        ? ` · ${aBad.map(([k, v]) => `${k} ${(100 * v.score).toFixed(0)}%`).join(" · ")}`
        : ""),
  );
console.log(`판정: 실패 ${fail + aBad.length} · 참고(판정 안 함) ${unjudged}`);
const out = opt("out");
if (out)
  writeFileSync(
    resolve(out),
    JSON.stringify(
      {
        method: "scripts/arena/human-check.ts",
        rules: RULES,
        fail: fail + aBad.length,
        bots: Object.fromEntries(order.map((b) => [b, { ...who(b), checks: checks.get(b) }])),
        adaptive,
      },
      null,
      1,
    ) + "\n",
  );
process.exit(fail + aBad.length > 0 ? 1 : 0);
