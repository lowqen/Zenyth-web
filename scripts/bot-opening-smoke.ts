/**
 * 봇 초반 스모크(docs/봇-대국-설계.md §8 «초반 착수 버그»). 자유 렌주에서 사람이 흑으로 h8 · 붙이는 3수 · 모양
 * 점수 5수를 두고, 봇(백)의 2 · 4 · 6수가 돌에서 동떨어지거나 크게 잃는 수가 아닌지 **진짜 엔진**으로 본다.
 * 아레나는 5수 뒤에서 시작해 1 ~ 4수를 재지 않으니, 그 구멍을 이 스모크가 막는다.
 *
 *   pnpm exec tsx scripts/bot-opening-smoke.ts [--engine-dir dist/engine] [--native [exe|폴더]] [--games 2]
 *
 * 기본은 앱과 같은 WASM 엔진(`bench/sprt/wasm-pbrain.mjs`, 단일 스레드)이고, `dist/engine` · `public/engine` 에
 * 가중치가 없으면 건너뛴다. 대상은 엔진 단계 1 ~ 25 · 적응형 봇(범위 가운데 단계) · 명단 봇이다.
 * 검사(입문 L 과 드문 수를 즐기는 북 봇은 거리 · 손실을 보지 않는다):
 *   - 돌에서 체비쇼프 거리 `OPENING_GUARD.maxDist` 안
 *   - 엔진 선택이면 그 수의 손실 ≤ `maxLoss`, 북 · 표의 수면 다시 읽은 손실 ≤ `bookMaxLoss` + 1(노드가 달라 여유)
 * 결과 요약과 실패만 찍는다.
 */
import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../bench/sprt/engine.mjs";
import { ADAPTIVE, adaptiveDefinition } from "../src/core/bots/adaptive";
import type { BotDefinition } from "../src/core/bots/definition";
import { candidatesOf, placementsFor } from "../src/core/bots/engine-port";
import { Grid, colorToMove } from "../src/core/bots/grid";
import { heuristicCandidates } from "../src/core/bots/heuristic";
import { ENGINE_LEVELS } from "../src/core/bots/levels";
import {
  OPENING_GUARD,
  chooseMove,
  newBotGameState,
  openingGuardOn,
} from "../src/core/bots/policy";
import { ROSTER } from "../src/core/bots/roster";
import { seededRng } from "../src/core/bots/rng";
import { EV_SCALE, rawValue } from "../src/core/bots/values";
import type { Move } from "../src/core/model/move";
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
/** 북 · 표 수를 다시 읽는 노드(봇마다 다른 노드라 손실 문턱에 1 로짓 여유를 둔다). */
const CHECK_NODES = 20_000;

const lab = (p: Move) => `${String.fromCharCode(97 + p.x)}${SIZE - p.y}`;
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
  const port = nativePort(engine);
  const bots: BotDefinition[] = [
    ...ENGINE_LEVELS.map((l) => l.bot),
    ...ADAPTIVE.map((a) =>
      adaptiveDefinition(a, a.levels[0] + Math.floor((a.levels[1] - a.levels[0]) / 2)),
    ),
    ...ROSTER,
  ];
  const fails: string[] = [];
  let checked = 0;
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
          const guarded = openingGuardOn(bot, moves.length) && d.lapse === null;
          if (guarded) {
            checked++;
            const where = `${bot.id} ${moves.map(lab).join(" ")} → ${lab(d.move)}(${d.reason})`;
            const dd = dist(d.move, moves);
            if (dd > OPENING_GUARD.maxDist) fails.push(`${where}: 돌에서 ${dd}칸`);
            if (d.reason === "select" && d.considered.length > 0) {
              const best = Math.max(...d.considered.map((c) => c.value));
              const mine = d.considered.find((c) => c.move.x === d.move.x && c.move.y === d.move.y);
              const loss = mine ? (best - mine.value) / EV_SCALE : 0;
              if (loss > OPENING_GUARD.maxLoss + 1e-9)
                fails.push(`${where}: 손실 ${loss.toFixed(2)}`);
            } else if (d.reason === "book") {
              const r0 = await port.search(placementsFor(moves), { nodes: CHECK_NODES, nbest: 8 });
              const r1 = await port.search(placementsFor([...moves, d.move]), {
                nodes: CHECK_NODES,
                nbest: 1,
              });
              const best = Math.max(...candidatesOf(r0).map(rawValue));
              const reply = candidatesOf(r1)[0];
              const loss = reply ? (best + rawValue(reply)) / EV_SCALE : 0;
              if (loss > OPENING_GUARD.bookMaxLoss + 1)
                fails.push(`${where}: 북 · 표 수 손실 ${loss.toFixed(2)}`);
            }
          }
          moves.push(d.move);
        }
      }
    }
  } finally {
    await engine.stop();
  }
  const sec = Math.round((Date.now() - t0) / 1000);
  console.log(`봇 ${bots.length}개 × ${GAMES}판, 가드 대상 수 ${checked}개 검사(${sec}초)`);
  if (fails.length > 0) {
    for (const f of fails) console.error(`실패  ${f}`);
    process.exitCode = 1;
  } else console.log("봇 초반 스모크 통과");
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
