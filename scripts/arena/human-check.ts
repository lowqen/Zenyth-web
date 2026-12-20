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
 *   --adaptive  `adaptive-sim.ts` 의 `adaptive-*.jsonl`: 연속 판의 판마다 점수
 *
 * 판정(봇 목표가 사람 자료 범위 1,450~2,850 안일 때만, 밖이면 «참고»):
 *   단계 손실   초반 · 중반 · 후반 × 균형 개시(늘) · 자유 렌주 · 타라구치-10(국면 100개 이상일 때)의 평균 손실 닮은
 *              레이팅 95% 범위가 목표 ±150 과 겹쳐요
 *   중반 터짐   같은 방법(균형 개시)
 *   숨은 위협   같은 방법(모든 개시를 합쳐)
 * 모든 봇:
 *   되풀이      자유 렌주에서 두 번 넘게 만난 같은 수순(20수 안)에서 같은 수를 둔 비율 75% 이하(25단계 빼고)
 *   기기 시간   A16 환산(초당 3.3만 노드) 한 수 95% 값 2.5초 이하
 * 단계 묶음(1~8 · 9~12 · 13~16 · 17~20 · 21~25):
 *   타라구치-10 흑 이점(목표 레이팅 차를 뺀 Elo) 95% 범위가 사람 같은 레이팅대 값 ±50 과 겹쳐요(`human-stats.json`
 *   `blackAdvantage`). 자유 렌주 비김 비율은 사람 고전 규칙의 같은 대 값과 함께 «참고»로만 찍어요.
 * 적응형(범위 안의 고정 상대): 첫 판 봇 점수 25~75%, 셋째 판부터 40~60%(95% 범위가 걸치면 통과). 상대 세기를 모르고
 *   범위 가운데에서 시작한 첫 판(«처음»)에 상대가 범위 끝 단계면 «참고»예요(사용자 결정 2026-12-20: 판이 기운 뒤에야
 *   끝 단계에 닿고, 그 단계는 상대와 같은 세기라 되찾을 수 없어요 — 규칙 셋을 견줘도 그대로였어요).
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import humanStats from "../../content/bots/human-stats.json";
import { ADAPTIVE } from "../../src/core/bots/adaptive";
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
  /** 셋째 판부터(지난 판으로 시작 단계를 정한 뒤). */
  adaptiveLater: [0.4, 0.6] as const,
  /** 타라구치-10 흑 이점(레이팅 차를 뺀 Elo)의 허용 폭: 사람 같은 레이팅대 값 ±. */
  t10BlackTol: 50,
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
const pushAt = <T>(m: Map<string, T[]>, k: string, x: T) => {
  const xs = m.get(k);
  if (xs) xs.push(x);
  else m.set(k, [x]);
};
const put = (bot: string, c: Check) => pushAt(checks, bot, c);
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
    pass: bot === "max" || bot === "best" ? null : same <= RULES.repeatMax,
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
    pushAt(secs, bot, row[8] / RULES.a16NodesPerSec);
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

// 4b. 단계 묶음: 타라구치-10 흑 이점 · 자유 렌주 비김
const HUMAN_BLACK = (
  humanStats as unknown as {
    blackAdvantage: {
      rule: string;
      bands: { from: number | null; to: number | null; advantage: number; draws: number }[];
    }[];
  }
).blackAdvantage;
const humanBand = (rule: string, r: number) =>
  HUMAN_BLACK.find((x) => x.rule === rule)!.bands.find(
    (b) => (b.from ?? -1e9) <= r && r < (b.to ?? 1e9),
  )!;
const GROUPS: [number, number][] = [
  [1, 8],
  [9, 12],
  [13, 16],
  [17, 20],
  [21, 25],
];
const levelOfBot = (bot: string) => LEVELS.find((x) => x.bot === bot)?.level ?? null;
const targetOf = (bot: string) =>
  who(bot).target ?? LEVELS.find((x) => x.bot === bot)?.target ?? 3000;
const groupChecks: { group: string; rule: string; pass: boolean | null; value: string }[] = [];
for (const [lo, hi] of GROUPS) {
  const inG = (bot: string) => {
    const l = levelOfBot(bot);
    return l !== null && l >= lo && l <= hi;
  };
  const group = `${lo}~${hi}단계`;
  const t10 = games.filter((g) => g.openingName === "t10" && inG(g.black) && inG(g.white));
  if (t10.length >= 30) {
    // 흑 점수 − 레이팅 차로 기대한 점수, 50% 근처 기울기(ln10 / 1600 점수/Elo)로 Elo 로 바꾼다.
    const res = t10.map((g) => {
      const d = targetOf(g.black) - targetOf(g.white);
      return g.score - 1 / (1 + 10 ** (-d / 400));
    });
    const k = Math.log(10) / 1600;
    const mean = res.reduce((a, b) => a + b, 0) / res.length;
    const sd = Math.sqrt(res.reduce((a, b) => a + (b - mean) ** 2, 0) / (res.length - 1));
    const adv = mean / k;
    const se = sd / Math.sqrt(res.length) / k;
    const mid = (targetOf(t10[0]!.black) + targetOf(t10[0]!.white)) / 2;
    const h = humanBand("Taraguchi-10", Math.min(2850, mid)).advantage;
    groupChecks.push({
      group,
      rule: "타라구치-10 흑 이점",
      pass: adv + 1.96 * se >= h - RULES.t10BlackTol && adv - 1.96 * se <= h + RULES.t10BlackTol,
      value: `${r0(adv)}±${r0(1.96 * se)}(사람 ${h}, ${t10.length}판)`,
    });
  }
  const free = games.filter((g) => g.openingName === "free" && inG(g.black) && inG(g.white));
  if (free.length >= 30) {
    const draws = free.filter((g) => g.score === 0.5).length / free.length;
    const mid = (targetOf(free[0]!.black) + targetOf(free[0]!.white)) / 2;
    const h = humanBand("Classic", Math.min(2850, mid)).draws;
    groupChecks.push({
      group,
      rule: "자유 렌주 비김(참고)",
      pass: null,
      value: `${(100 * draws).toFixed(0)}%(사람 고전 ${(100 * h).toFixed(0)}%, ${free.length}판)`,
    });
  }
}

// 5. 적응형
const adaptiveDir = opt("adaptive");
/** `pass` 가 null 이면 «참고»(판정 안 함). */
const adaptive: Record<string, { games: number; score: number; pass: boolean | null }> = {};
if (adaptiveDir) {
  const rows = lines<{ bot: string; opp: number; start: string; game?: number; botScore: number }>(
    adaptiveDir,
    /^adaptive-\d+\.jsonl$/,
  );
  const range = new Map(ADAPTIVE.map((b) => [b.id, b.levels]));
  const grp = new Map<string, number[]>();
  for (const r of rows) {
    const [lo, hi] = range.get(r.bot) ?? [0, 99];
    if (r.opp < lo || r.opp > hi) continue; // 범위 밖 상대는 참고만
    const k = `${r.bot}|${r.opp}|${r.start}|${(r.game ?? 0) === 0 ? "첫 판" : (r.game ?? 0) >= 2 ? "셋째 판부터" : "둘째 판"}`;
    pushAt(grp, k, r.botScore);
  }
  for (const [k, xs] of grp) {
    if (k.endsWith("둘째 판")) continue;
    const score = xs.reduce((s, x) => s + x, 0) / xs.length;
    const se = Math.sqrt(Math.max(0.05, score * (1 - score)) / xs.length);
    const [a, b] = k.endsWith("첫 판") ? RULES.adaptiveFirst : RULES.adaptiveLater;
    const [bot, opp, start] = k.split("|") as [string, string, string];
    const [lo, hi] = range.get(bot) ?? [0, 99];
    const atEnd = Number(opp) === lo || Number(opp) === hi;
    adaptive[k] = {
      games: xs.length,
      score,
      pass:
        k.endsWith("첫 판") && start === "fresh" && atEnd
          ? null
          : score + 1.96 * se >= a && score - 1.96 * se <= b,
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
for (const c of groupChecks)
  console.log(
    `${c.pass === false ? "✗" : c.pass ? "✓" : "·"} ${c.group.padEnd(10)} ${c.rule} ${c.value}`,
  );
const gBad = groupChecks.filter((c) => c.pass === false).length;
const aBad = Object.entries(adaptive).filter(([, v]) => v.pass === false);
const aRef = Object.entries(adaptive).filter(([, v]) => v.pass === null);
if (adaptiveDir)
  console.log(
    `적응형: ${Object.keys(adaptive).length}묶음 중 벗어남 ${aBad.length}` +
      (aBad.length
        ? ` · ${aBad.map(([k, v]) => `${k} ${(100 * v.score).toFixed(0)}%`).join(" · ")}`
        : "") +
      (aRef.length
        ? ` · 참고 ${aRef.length}(${aRef.map(([k, v]) => `${k} ${(100 * v.score).toFixed(0)}%`).join(" · ")})`
        : ""),
  );
console.log(`판정: 실패 ${fail + gBad + aBad.length} · 참고(판정 안 함) ${unjudged + aRef.length}`);
const out = opt("out");
if (out)
  writeFileSync(
    resolve(out),
    JSON.stringify(
      {
        method: "scripts/arena/human-check.ts",
        rules: RULES,
        fail: fail + gBad + aBad.length,
        bots: Object.fromEntries(order.map((b) => [b, { ...who(b), checks: checks.get(b) }])),
        groups: groupChecks,
        adaptive,
      },
      null,
      1,
    ) + "\n",
  );
process.exit(fail + gBad + aBad.length > 0 ? 1 : 0);
