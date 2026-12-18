/**
 * 봇 초반 스모크(docs/봇-대국-설계.md §8 «초반 착수 버그»). 자유 렌주에서 사람이 흑으로 h8 · 붙이는 3수 · 모양
 * 점수 5수를 두고, 봇(백)의 2 · 4 · 6수가 흑 돌에 붙었는지, 크게 잃지 않는지 **진짜 엔진**으로 본다.
 * 아레나는 5수 뒤에서 시작해 1 ~ 4수를 재지 않으니, 그 구멍을 이 스모크가 막는다.
 *
 *   pnpm exec tsx scripts/bot-opening-smoke.ts [--engine-dir dist/engine] [--native [exe|폴더]] [--games 2]
 *
 * 기본은 앱과 같은 WASM 엔진(`bench/sprt/wasm-pbrain.mjs`, 단일 스레드)이고, `dist/engine` · `public/engine` 에
 * 가중치가 없으면 건너뛴다. 대상은 엔진 단계 1 ~ 25 · 적응형 봇(범위 가운데 단계) · 명단 봇이다.
 * 검사(지각 실수 수는 보지 않는다):
 *   - 2수: 입문 포함 모든 봇(`미로` 빼고)이 흑 첫 돌에서 체비쇼프 1(직접 · 간접 붙임).
 *   - 엔진 봇(M · H)이 고른 4 · 6수: 흑 돌에서 체비쇼프 `whiteDist`(1) 안(엉뚱한 구석 금지, 모든 단계). 손실은 단계의
 *     초반 한도(`skill.openGuard`, 없으면 `OPENING_GUARD.maxLoss`)가 «늘 지킴»(keep 0)일 때만 ≤ 한도 + `NOISE` 로 본다 —
 *     낮은 단계는 사람처럼 초반에도 손실을 내도록 한도를 넓히거나 일부를 그냥 둔다(2026-12-14 전수 조사 B).
 *   - 북 · 5수 표의 수: 돌에서 2칸 안이고 손실 ≤ `bookMaxLoss` + `NOISE`.
 * 손실은 봇 값이 아니라 **두고 다시 읽은 값**이다: 그 국면의 엔진 후보 6개와 봇의 수를 각각 두고 `CHECK_NODES` 로
 * 읽어, 가장 좋은 것과의 차(승률 로짓). 결과 요약과 실패만 찍는다.
 */
import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../bench/sprt/engine.mjs";
import { ADAPTIVE, adaptiveDefinition } from "../src/core/bots/adaptive";
import type { BotDefinition } from "../src/core/bots/definition";
import {
  candidatesOf,
  placementsFor,
  type EnginePort,
  type EngineSearchResult,
} from "../src/core/bots/engine-port";
import { Grid, colorToMove } from "../src/core/bots/grid";
import { heuristicCandidates } from "../src/core/bots/heuristic";
import { ENGINE_LEVELS } from "../src/core/bots/levels";
import {
  OPENING_GUARD,
  chooseMove,
  newBotGameState,
  openingGuardOn,
  openingNear,
  secondMoveGuardOn,
} from "../src/core/bots/policy";
import { ROSTER } from "../src/core/bots/roster";
import { seededRng } from "../src/core/bots/rng";
import { EV_SCALE, rawValue } from "../src/core/bots/values";
import { lowerLabel, type Move } from "../src/core/model/move";
import { nativePort } from "./bot-native-port";
import { pickRapfiEngine } from "./rapfi-engine";

const SIZE = 15;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const GAMES = Number(opt("games") ?? 2);
/** 손실을 다시 읽는 노드. */
const CHECK_NODES = 16_000;
/**
 * 손실 문턱의 잡음 여유(로짓). 같은 노드로 두고 읽어도 대칭인 두 수(h8 뒤 g8 · i8)가 0.6 남짓 어긋난다 — 봇이 읽은
 * 값(`OPENING_GUARD.nodes`)과 여기서 읽은 값이 다른 만큼을 실패로 치지 않는다.
 */
const NOISE = 0.6;

const lab = (p: Move) => lowerLabel(p, SIZE);
const dist = (p: Move, ms: readonly Move[]) =>
  Math.min(...ms.map((q) => Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y))));

/** 사람 흑의 3수: 백 2수에 따라 붙이기 · 반대쪽 · 대각(게임마다 돌려 가며). */
function human3(w: Move, g: number): Move {
  const sx = Math.sign(w.x - 7) || 1;
  const sy = Math.sign(w.y - 7) || 1;
  const opts = [
    { x: 7 + sx, y: 7 },
    { x: 7, y: 7 - sy },
    { x: 7 - sx, y: 7 - sy },
  ];
  const free = opts.filter((p) => !(p.x === w.x && p.y === w.y));
  return free[g % free.length]!;
}

async function engineFor(): Promise<Engine | null> {
  if (args.includes("--native")) {
    const a = opt("native");
    const exe =
      a && !a.startsWith("--") && existsSync(a) && statSync(a).isFile()
        ? resolve(a)
        : (await pickRapfiEngine(a && !a.startsWith("--") ? a : undefined)).exe;
    console.log(`엔진  네이티브 ${exe}`);
    return new Engine({ name: "rapfi", cmd: exe, cwd: dirname(exe) });
  }
  const dirs = [opt("engine-dir"), "dist/engine", "public/engine"].filter(Boolean) as string[];
  const dir = dirs.map((d) => resolve(ROOT, d)).find((d) => existsSync(join(d, "rapfi.data")));
  if (!dir) return null;
  console.log(`엔진  WASM single-simd128 (${dir})`);
  return new Engine({
    name: "wasm",
    cmd: process.execPath,
    args: [join(ROOT, "bench/sprt/wasm-pbrain.mjs"), "--dir", dir, "--variant", "single-simd128"],
    cwd: ROOT,
    startTimeoutMs: 120_000,
  });
}

async function main() {
  const engine = await engineFor();
  if (!engine) {
    console.log(
      "엔진 가중치(rapfi.data)가 없어 건너뜁니다. engine-release.yml 산출물이 dist/engine 에 있어야 해요.",
    );
    return;
  }
  await engine.start({ boardSize: SIZE, rule: 4 });
  // 같은 질의는 묶는다. 엔진은 수마다 해시를 비우고 노드 상한으로 끝나 같은 질의에 같은 답을 내니(`bot-native-port.ts`),
  // 봇마다 되풀이되는 초반 국면(h8 뒤 2수 등)과 가드의 다시 읽기를 한 번만 묻는다.
  const raw = nativePort(engine);
  const memo = new Map<string, Promise<EngineSearchResult>>();
  const port: EnginePort = {
    search: (stones, opts) => {
      const key = `${opts.nodes}/${opts.nbest}/${stones.map((p) => `${p.own ? "o" : "x"}${p.move.x},${p.move.y}`).join(" ")}`;
      let r = memo.get(key);
      if (!r) memo.set(key, (r = raw.search(stones, opts)));
      return r;
    },
    forbidden: (moves) => raw.forbidden(moves),
  };
  const bots: BotDefinition[] = [
    ...ENGINE_LEVELS.map((l) => l.bot),
    ...ADAPTIVE.map((a) =>
      adaptiveDefinition(a, a.levels[0] + Math.floor((a.levels[1] - a.levels[0]) / 2)),
    ),
    ...ROSTER,
  ];
  const fails: string[] = [];
  let checked = 0;
  let second = 0;
  let worst = 0;
  let lossSum = 0;
  /** 두고 읽은 값(둔 쪽 기준). 같은 국면이 봇마다 되풀이돼 묶어 둔다. */
  const placed = new Map<string, number>();
  const valueAfter = async (moves: readonly Move[], m: Move): Promise<number> => {
    const key = [...moves, m].map(lab).join(" ");
    let v = placed.get(key);
    if (v === undefined) {
      const r = await port.search(placementsFor([...moves, m]), { nodes: CHECK_NODES, nbest: 1 });
      const reply = candidatesOf(r)[0];
      v = reply ? -rawValue(reply) : 0;
      placed.set(key, v);
    }
    return v;
  };
  const refs = new Map<string, Move[]>();
  /** 그 국면의 엔진 후보 6개와 봇의 수 중 가장 좋은 것과의 차(로짓). */
  const lossOf = async (moves: readonly Move[], m: Move): Promise<number> => {
    const key = moves.map(lab).join(" ");
    let ref = refs.get(key);
    if (!ref) {
      const r = await port.search(placementsFor(moves), { nodes: CHECK_NODES, nbest: 6 });
      ref = candidatesOf(r).map((c) => c.move);
      refs.set(key, ref);
    }
    let best = -Infinity;
    for (const x of [...ref, m]) best = Math.max(best, await valueAfter(moves, x));
    return Math.min(99, (best - (await valueAfter(moves, m))) / EV_SCALE);
  };
  const t0 = Date.now();
  try {
    for (const bot of bots) {
      for (let g = 0; g < GAMES; g++) {
        const moves: Move[] = [{ x: 7, y: 7 }];
        let state = newBotGameState();
        const rng = seededRng(9001 + g * 31 + bot.id.length);
        for (let ply = 1; ply < 6; ply++) {
          if (ply % 2 === 0) {
            // 사람 흑.
            if (ply === 2) moves.push(human3(moves[1]!, g));
            else {
              const grid = Grid.fromMoves(moves, SIZE);
              moves.push(
                heuristicCandidates(grid, colorToMove(moves.length), { limit: 1 })[0]!.move,
              );
            }
            continue;
          }
          const d = await chooseMove({ moves, bot, rng, engine: port, state });
          state = d.state;
          moves.push(d.move);
          if (d.lapse !== null) continue;
          const before = moves.slice(0, -1);
          const where = `${bot.id} ${before.map(lab).join(" ")} → ${lab(d.move)}(${d.reason})`;
          if (secondMoveGuardOn(bot, before.length)) {
            second++;
            if (dist(d.move, before) !== 1) fails.push(`${where}: 2수가 흑 첫 돌에 붙지 않음`);
          }
          if (!openingGuardOn(bot, before.length)) continue;
          checked++;
          const engineMove = d.reason === "select";
          if (engineMove ? !openingNear(before, d.move) : dist(d.move, before) > 2)
            fails.push(`${where}: 돌에서 ${dist(d.move, before)}칸`);
          const loss = await lossOf(before, d.move);
          const og = bot.skill.openGuard;
          const limit =
            (engineMove ? (og?.maxLoss ?? OPENING_GUARD.maxLoss) : OPENING_GUARD.bookMaxLoss) +
            NOISE;
          worst = Math.max(worst, loss);
          lossSum += loss;
          if (loss > limit && !(engineMove && (og?.keep ?? 0) > 0))
            fails.push(`${where}: 손실 ${loss.toFixed(2)} > ${limit.toFixed(1)}`);
        }
      }
    }
  } finally {
    await engine.stop();
  }
  const sec = Math.round((Date.now() - t0) / 1000);
  console.log(
    `봇 ${bots.length}개 × ${GAMES}판, 2수 ${second}개 · 가드 대상 수 ${checked}개 검사` +
      ` (손실 평균 ${(lossSum / Math.max(1, checked)).toFixed(2)} · 최대 ${worst.toFixed(2)}, ${sec}초)`,
  );
  if (fails.length > 0) {
    for (const f of fails) console.error(`실패  ${f}`);
    process.exitCode = 1;
  } else console.log("봇 초반 스모크 통과");
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
