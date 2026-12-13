/**
 * 정책 지문(docs/봇-대국-설계.md §8 «4단계: 판단 규칙» P0). 봇의 `measured.defHash` 는 정의 칸만 해시해서, 정책 코드가
 * 봇의 수를 바꿔도(마무리 1단계의 초반 가드처럼) 아무것도 잡지 못했다. 그래서 엔진 단계 25 · 명단 봇마다 정해 둔 균형
 * 개시에서 자기 자신과 `PLIES` 수를 두고 그 수순을 `content/bots/policy-fingerprint.json` 에 남긴다. CI 가 같은지 본다 —
 * 달라지면 레이팅을 잰 정책과 지금 정책이 다르다는 뜻이니 아레나로 다시 잰다.
 *
 *   pnpm exec tsx scripts/arena/fingerprint.ts [--engine-dir dist/engine] [--write]
 *
 * 대국 엔진은 아레나와 같은 배포 WASM(단일 스레드)이고, 엔진 파일이 지문과 다르면 비교하지 않고 실패한다.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../../bench/sprt/engine.mjs";
import type { BotDefinition } from "../../src/core/bots/definition";
import { ENGINE_LEVELS } from "../../src/core/bots/levels";
import { playBotGame } from "../../src/core/bots/match";
import { ROSTER } from "../../src/core/bots/roster";
import { fromKey, moveKey } from "../../src/core/model/move";
import { nativePort } from "../bot-native-port";
import { pool, sha } from "./pool";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FILE = join(ROOT, "content/bots/policy-fingerprint.json");
const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const dir = resolve(opt("engine-dir", "public/engine"));
const wasm = join(dir, "rapfi-single-simd128.wasm");
if (!existsSync(wasm)) {
  console.log(`엔진이 없어 건너뛰어요: ${wasm}`);
  process.exit(0);
}
/** 아레나의 첫 균형 개시(`openings-balanced.json` 0번)를 칸 번호로. 초반 가드(6 · 8수)와 그 뒤 몇 수가 들어간다. */
const OPENING = (
  JSON.parse(readFileSync(join(ROOT, "bench/sprt/openings-balanced.json"), "utf8")) as {
    openings: { moves: [number, number][] }[];
  }
).openings[0]!.moves.map(([x, y]) => y * 15 + x);
const PLIES = 8;
const SEEDS = [11, 12] as const;

const bots: BotDefinition[] = [...ENGINE_LEVELS.map((l) => l.bot), ...ROSTER];
const engine = sha(wasm);
const got: Record<string, number[]> = {};
const t0 = Date.now();
await pool(
  Math.min(availableParallelism(), 8),
  bots,
  () =>
    new Engine({
      name: "fingerprint",
      cmd: process.execPath,
      args: [
        "--no-liftoff",
        join(ROOT, "bench/sprt/wasm-pbrain.mjs"),
        "--dir",
        dir,
        "--variant",
        "single-simd128",
      ],
      cwd: ROOT,
    }),
  async (e, bot) => {
    let n = 0;
    const r = await playBotGame({
      black: bot,
      white: bot,
      opening: OPENING.map((k) => fromKey(k, 15)),
      seeds: SEEDS,
      engine: nativePort(e),
      onMove: () => n++,
      stopped: () => n >= PLIES,
    });
    got[`${bot.id}@${bot.version}`] = r.moves.slice(OPENING.length).map((m) => moveKey(m, 15));
  },
);
const sorted = Object.fromEntries(
  Object.entries(got).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })),
);
const secs = ((Date.now() - t0) / 1000).toFixed(0);

if (args.includes("--write")) {
  writeFileSync(
    FILE,
    JSON.stringify(
      {
        method: "scripts/arena/fingerprint.ts",
        engine,
        opening: OPENING,
        plies: PLIES,
        bots: sorted,
      },
      null,
      1,
    ) + "\n",
  );
  console.log(`지문을 썼어요: 봇 ${bots.length}개 · ${secs}초`);
  process.exit(0);
}
const want = JSON.parse(readFileSync(FILE, "utf8")) as {
  engine: string;
  bots: Record<string, number[]>;
};
if (want.engine !== engine) {
  console.error(
    `엔진이 지문과 달라요(${want.engine.slice(0, 12)} → ${engine.slice(0, 12)}). 봇 레이팅을 다시 재야 해요.`,
  );
  process.exit(1);
}
const bad = [
  ...Object.keys(want.bots)
    .filter((k) => !(k in sorted))
    .map((k) => `${k}: 지금 봇 목록에 없어요`),
  ...Object.entries(sorted)
    .filter(([k, v]) => JSON.stringify(want.bots[k]) !== JSON.stringify(v))
    .map(([k]) => `${k}: ${k in want.bots ? "수순이 달라요" : "지문에 없어요"}`),
];
if (bad.length) {
  console.error(
    `정책 지문이 달라요(${bad.length}개). 봇의 수가 바뀌었으니 아레나로 다시 재고 판본을 올린 뒤 --write 로 새로 써요.\n  ` +
      bad.join("\n  "),
  );
  process.exit(1);
}
console.log(`정책 지문 일치: 봇 ${bots.length}개 · ${secs}초`);
process.exit(0);
