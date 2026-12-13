/**
 * 사용자가 앱에서 봇과 둔 판(«내 레이팅» 내보내기, `zenyth-bot-games`)을 아레나 · B1h 와 같은 잣대로 채점하고 진단한다
 * (2026-12-13 체감 진단). 사람 수와 봇 수 모두 3M 노드로 재서
 *
 *  - 봇이 그 판에서 둔 큰 실수(δ ≥ 1 · 1.5 · 2, 한 방, 외길 놓침)를 아레나 · 사람 기보 비율과 견주고,
 *  - 사용자 수의 손실 분포로 사용자 레이팅(사람 닮음, 판 부트스트랩 95%)을 내고,
 *  - 판마다 승부를 가른 수(이기던 쪽이 처음으로 크게 잃은 수)를 보인다.
 *
 *   pnpm exec tsx scripts/arena/score-user.ts --in work/zenyth-bot-games.json --engine work/b1h/engine/pbrain-rapfi.exe \
 *     [--engines 2] [--nodes 3000000] [--out work/user-score.jsonl]
 *
 * 채점은 판마다 한 줄씩 덧붙여 이어 돌릴 수 있다. 판 파일은 사용자 자료라 커밋하지 않는다(`work/`).
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { Engine } from "../../bench/sprt/engine.mjs";
import { ENGINE_LEVELS } from "../../src/core/bots/levels";
import { ROSTER } from "../../src/core/bots/roster";
import { EV_SCALE, MATE_VALUE, rawValue } from "../../src/core/bots/values";
import { fromKey } from "../../src/core/model/move";
import type { BotGameRow } from "../../src/data/db";
import { sum } from "../b1h/bands";
import { DEFAULT_PARAMS, decidedByQuick, mix32, type PosRec, type SearchRec } from "../b1h/common";
import { querier } from "../b1h/query";
import { lossBin } from "../b1h/rating-from-loss";
import { human, jointEstimator } from "./human-loss";
import { PHASES, emptyHist, moveLoss, phaseOf } from "./loss";
import { pool, readLines } from "./pool";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const out = resolve(opt("out", "work/user-score.jsonl"));
const rows = (JSON.parse(readFileSync(resolve(opt("in")), "utf8")) as { games: BotGameRow[] })
  .games;
const P = { ...DEFAULT_PARAMS, nodes: Number(opt("nodes", "3000000")) };

interface Rec {
  k: number;
  p: PosRec[];
}
const done = new Map((existsSync(out) ? readLines<Rec>(out) : []).map((r) => [r.k, r]));
const todo = rows.map((g, k) => ({ g, k })).filter(({ k }) => !done.has(k));
if (todo.length) {
  const exe = resolve(opt("engine"));
  const t0 = Date.now();
  await pool(
    Number(opt("engines", String(Math.max(1, Math.floor(availableParallelism() / 2))))),
    todo,
    () => new Engine({ name: "score", cmd: exe, cwd: dirname(exe) }),
    async (e, { g, k }) => {
      const q = querier(e);
      const rec: Rec = { k, p: [] };
      for (let i = P.minPly; i < g.moves.length; i++) {
        const pre = g.moves.slice(0, i);
        const pr: PosRec = { i, q: await q.search(pre, P.quickNodes, 2) };
        if (!decidedByQuick(pr.q, P)) {
          pr.f = await q.search(pre, P.nodes, P.nbest);
          if (!pr.f.c.some((c) => c[0] === g.moves[i]))
            pr.ch = await q.search(g.moves.slice(0, i + 1), P.nodes, 1);
        }
        rec.p.push(pr);
      }
      appendFileSync(out, JSON.stringify(rec) + "\n");
      done.set(k, rec);
      console.log(`판 ${done.size}/${rows.length} · ${((Date.now() - t0) / 60_000).toFixed(1)}분`);
    },
  );
}

// ── 진단 ─────────────────────────────────────────────────────────────────────────────────
const LOST = -15_000;
const CLAMP = 1000;
const DECIDED = Math.log(19) * EV_SCALE;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const raw = ([k, ev, mate]: SearchRec["c"][number]) => rawValue({ move: fromKey(k, 15), ev, mate });
const killMoves = (v: number) => (v <= LOST ? Math.ceil((v + MATE_VALUE) / 20) : Infinity);
const winPct = (v: number) => Math.round(100 / (1 + Math.exp(-clamp(v) / EV_SCALE)));
const ratingOf = new Map<string, number>([
  ...ENGINE_LEVELS.map((l) => [l.bot.id, l.bot.rating ?? NaN] as [string, number]),
  ...ROSTER.map((b) => [b.id, b.rating ?? NaN] as [string, number]),
]);

interface Mv {
  game: number;
  ply: number;
  who: "me" | "bot";
  d: number | null;
  forced: boolean;
  kill: boolean;
  before: number;
  after: number;
  move: number;
}
const moves: Mv[] = [];
for (const [k, rec] of [...done].sort((a, b) => a[0] - b[0])) {
  const g = rows[k]!;
  const meBlack = g.humanColor === "black";
  for (const p of rec.p) {
    if (!p.f || p.f.c.length < 1) continue;
    const played = g.moves[p.i]!;
    const at = p.f.c.find((c) => c[0] === played);
    const own = at ? raw(at) : p.ch?.c.length ? -raw(p.ch.c[0]!) : null;
    if (own === null) continue;
    const vals = p.f.c.map(raw);
    const best = Math.max(...vals);
    const sorted = vals.map(clamp).sort((a, b) => b - a);
    const forced =
      sorted.length >= 2 &&
      Math.abs(sorted[0]!) < DECIDED &&
      (sorted[0]! - sorted[1]!) / EV_SCALE >= 2;
    moves.push({
      game: k,
      ply: p.i,
      who: (p.i % 2 === 0) === meBlack ? "me" : "bot",
      d: moveLoss(p, played, human.scoring.childOffset),
      forced,
      kill: best > LOST && killMoves(own) <= 4,
      before: best,
      after: own,
      move: played,
    });
    if (forced) moves.at(-1)!.d = (sorted[0]! - clamp(own)) / EV_SCALE;
  }
}

const TH = [1, 1.5, 2];
for (const who of ["bot", "me"] as const) {
  const m = moves.filter((x) => x.who === who && x.ply < 60);
  const reg = m.filter((x) => !x.forced && x.d !== null);
  const forced = m.filter((x) => x.forced);
  console.log(
    `${who === "bot" ? "봇" : "사용자"} 수(60수 앞): 보통 국면 ${reg.length} · δ≥${TH.join(" · ")} ` +
      TH.map(
        (t) => `${((100 * reg.filter((x) => x.d! >= t).length) / reg.length).toFixed(1)}%`,
      ).join(" · ") +
      ` · 한 방 ${((100 * m.filter((x) => x.kill).length) / Math.max(1, m.length)).toFixed(1)}%` +
      ` · 외길 ${forced.length}번 중 놓침 ${forced.filter((x) => x.d! >= 1).length}`,
  );
}

// 사용자 레이팅(사람 닮음): 사용자 수의 손실 분포, 판 부트스트랩.
const est = jointEstimator(900, 3300, 5);
const histOf = (games: number[]) => {
  const t = PHASES.map(emptyHist);
  for (const k of games)
    for (const x of moves)
      if (x.game === k && x.who === "me" && !x.forced && x.d !== null)
        t[phaseOf(x.ply)]![lossBin(x.d)]!++;
  return t;
};
const ks = [...done.keys()];
const me = est(histOf(ks));
const boots = Array.from({ length: 400 }, (_, r) => {
  let s = mix32(77, r);
  return est(histOf(ks.map(() => ks[(s = mix32(s, 1)) % ks.length]!)));
}).sort((a, b) => a - b);
console.log(
  `\n사용자 사람 닮음 레이팅 ${me} (판 부트스트랩 95% ${boots[10]}~${boots[389]}, 국면 ${sum(histOf(ks).map(sum))})`,
);

// 판마다: 결과, 큰 실수(δ ≥ 1.5 또는 외길 놓침), 승부를 가른 수.
console.log(
  "\n판  봇(레이팅)          규칙   내 색  결과  수   큰 실수(수 번호 · 누가 · δ · 둔 쪽 승률 전→후)",
);
for (const [k] of [...done].sort((a, b) => a[0] - b[0])) {
  const g = rows[k]!;
  const ms = moves.filter((x) => x.game === k);
  const big = ms.filter((x) => (x.d ?? 0) >= 1.5 || x.kill);
  console.log(
    `${String(k + 1).padStart(2)}  ${`${g.botId}@${g.botVersion}(${ratingOf.get(g.botId) ?? "?"})`.padEnd(20)} ${g.rule === "renju" ? "렌주 " : "T10 "}  ${g.humanColor === "black" ? "흑" : "백"}    ${g.score === 1 ? "승" : g.score === 0 ? "패" : "무"}${g.end === "abandoned" ? "(걷음)" : ""}  ${String(g.moves.length).padStart(3)}  ` +
      big
        .map(
          (x) =>
            `${x.ply + 1}수 ${x.who === "me" ? "나" : "봇"} ${x.d === null ? "?" : x.d.toFixed(1)}${x.forced ? "(외길)" : ""}${x.kill ? "(한방)" : ""} ${winPct(x.before)}→${winPct(x.after)}%`,
        )
        .join(", "),
  );
}
