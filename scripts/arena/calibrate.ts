/**
 * 기준 사람 대국 파일을 모아 척도의 영점을 맞춘다(docs/봇-대국-설계.md §4.6). 계산은 `calibration.ts`.
 *
 *   pnpm exec tsx scripts/arena/calibrate.ts <zenyth-reference.json …> [--write]
 *   pnpm exec tsx scripts/arena/calibrate.ts --sim [--shift 60] [--people 15] [--games 20]
 *
 * 판은 지금 봇 정의(판본)와 배포 엔진이 같은 것만 쓴다. 결과는 교정값 · 실효 판수 · 한 사람 빼고 맞추기의 오차다.
 * `--write` 는 `content/bots/arena-calibration.json` 을 고친다 — 앱은 그 값을 봇 표시 레이팅과 내 레이팅 추정에 더한다
 * (`calibrated`). 커밋 전에 사람이 결과를 본다. `--sim` 은 참값을 아는 가짜 참가자로 이 계산을 확인한다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LEVELS_ENGINE_SHA } from "../../src/core/bots/levels";
import { CALIBRATION } from "../../src/core/bots/my-rating";
import { parseReferenceExport } from "../../src/core/bots/reference";
import { RATED_BOTS, botInfo } from "../../src/core/bots/roster";
import { seededRng } from "../../src/core/bots/rng";
import { CAL_DEFAULTS, fitCalibration, leaveOneOut, type Participant } from "./calibration";

const args = process.argv.slice(2);
const has = (k: string) => args.includes(`--${k}`);
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v && !v.startsWith("--") ? v : undefined;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = join(ROOT, "content/bots/arena-calibration.json");
const DAY = 86_400_000;

if (CALIBRATION.participants > 0)
  console.log(
    `주의: 지금 앱에 교정(참가자 ${CALIBRATION.participants}명)이 들어 있어요. 봇 레이팅은 교정 전 값으로 읽어요.`,
  );
/** 교정 전 표시 레이팅. */
const raw = (r: number) =>
  (r - CALIBRATION.shift + (CALIBRATION.slope - 1) * CALIBRATION.pivot) / CALIBRATION.slope;

function fromFiles(files: string[]): Participant[] {
  const out: Participant[] = [];
  for (const f of files) {
    const x = parseReferenceExport(JSON.parse(readFileSync(f, "utf8")));
    let skipped = 0;
    const games = x.games.flatMap((g) => {
      const b = botInfo(g.botId);
      if (!b || b.adaptive || b.version !== g.botVersion || g.engineSha !== LEVELS_ENGINE_SHA) {
        skipped++;
        return [];
      }
      return [{ bot: raw(b.rating), score: g.score }];
    });
    const dates = x.games.map((g) => g.date).sort((a, b) => a - b);
    const mid = dates[Math.floor(dates.length / 2)] ?? Date.now();
    const last = x.participant.lastOfficial ? Date.parse(x.participant.lastOfficial) : NaN;
    const daysSince = Number.isFinite(last) ? Math.max(0, (mid - last) / DAY) : 0;
    console.log(
      `${f}: 레이팅 ${x.participant.rating} ± ${x.participant.uncertainty ?? "?"}, 판 ${games.length}` +
        (skipped ? ` (봇 판본 · 엔진이 달라 뺀 판 ${skipped})` : ""),
    );
    if (games.length)
      out.push({
        rating: x.participant.rating,
        uncertainty: x.participant.uncertainty,
        daysSince,
        games,
      });
  }
  return out;
}

/** 참값(δ)을 아는 가짜 참가자. 사람마다 «앱과 대회의 차이»(τ)와 공개 레이팅의 잡음을 넣는다. */
function simulate(a: { shift: number; people: number; games: number; seed: number }) {
  const rng = seededRng(a.seed);
  const normal = () => {
    const u = Math.max(1e-12, rng.next());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng.next());
  };
  const levels = RATED_BOTS.filter((b) => b.family.startsWith("engine:") && b.rating >= 1400);
  const ps: Participant[] = [];
  for (let j = 0; j < a.people; j++) {
    const truth = 1500 + rng.next() * 1200;
    const u = 40 + rng.next() * 40;
    const app = truth + normal() * CAL_DEFAULTS.tau;
    const near = levels
      .slice()
      .sort((x, y) => Math.abs(x.rating - truth) - Math.abs(y.rating - truth))
      .slice(0, 3);
    const games = Array.from({ length: a.games }, (_, k) => {
      const bot = near[k % near.length]!.rating;
      const p = 1 / (1 + 10 ** (-(app - (bot + a.shift)) / 400));
      return { bot, score: rng.next() < p ? 1 : 0 };
    });
    ps.push({
      rating: Math.round(truth + normal() * u),
      uncertainty: Math.round(u),
      daysSince: 0,
      games,
    });
  }
  return ps;
}

function report(ps: Participant[]) {
  const f = fitCalibration(ps);
  const loo = ps.length >= 2 ? leaveOneOut(ps) : null;
  console.log(
    `참가자 ${f.participants}명 · 판 ${f.games} · 실효 ${f.effectiveGames.toFixed(1)}판\n` +
      `교정 δ = ${f.shift.toFixed(1)} ± ${f.shiftSe.toFixed(1)}(1σ)` +
      (f.slopeSe !== null
        ? `, 기울기 ${f.slope.toFixed(3)} ± ${f.slopeSe.toFixed(3)}`
        : ", 기울기는 고치지 않음(퍼짐 600 미만)"),
  );
  if (loo)
    console.log(
      `한 사람 빼고 맞추기: RMSE ${loo.rmse.toFixed(0)} · 평균 절대 ${loo.meanAbs.toFixed(0)} · 치우침 ${loo.bias.toFixed(0)}`,
    );
  return { f, loo };
}

if (has("sim")) {
  const shift = Number(opt("shift") ?? 60);
  const { f } = report(
    simulate({
      shift,
      people: Number(opt("people") ?? 15),
      games: Number(opt("games") ?? 20),
      seed: Number(opt("seed") ?? 1),
    }),
  );
  console.log(`참값 δ ${shift}, 차이 ${(f.shift - shift).toFixed(1)}`);
} else {
  const files = args.filter((a) => !a.startsWith("--"));
  if (!files.length) throw new Error("기준 대국 파일을 주세요(또는 --sim)");
  const ps = fromFiles(files);
  if (!ps.length) throw new Error("쓸 수 있는 판이 없어요");
  const { f, loo } = report(ps);
  if (has("write")) {
    const out = {
      method: "docs/봇-대국-설계.md §4.6 추가 교정, scripts/arena/calibrate.ts",
      note: "기준 사람 대국으로 맞춘 영점이에요. 표시 = 레이팅 + shift + (slope − 1) × (레이팅 − pivot).",
      participants: f.participants,
      games: f.games,
      effectiveGames: Math.round(f.effectiveGames * 10) / 10,
      shift: Math.round(f.shift * 10) / 10,
      shiftSe: Math.round(f.shiftSe * 10) / 10,
      slope: Math.round(f.slope * 10000) / 10000,
      slopeSe: f.slopeSe === null ? null : Math.round(f.slopeSe * 10000) / 10000,
      pivot: CAL_DEFAULTS.pivot,
      loo: loo && {
        rmse: Math.round(loo.rmse),
        meanAbs: Math.round(loo.meanAbs),
        bias: Math.round(loo.bias),
      },
    };
    writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
    console.log(`썼어요: ${OUT}`);
  }
}
