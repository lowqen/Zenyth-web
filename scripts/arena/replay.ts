/**
 * 4단계 P0(docs/봇-대국-설계.md §8 «4단계: 판단 규칙»): 옛 아레나 판을 같은 판 번호(같은 씨앗) · 지금 코드로 다시 둬서
 * 수순이 같은지 본다. 처음 갈린 수를 둔 봇을 «바뀐 봇»으로 센다(그 앞까지는 두 봇 모두 같은 수를 뒀다).
 *
 *   pnpm exec tsx scripts/arena/replay.ts --games work/arena/levels-3,work/arena/scale --per-bot 3 [--engines 8] \
 *     [--only <이름,…>] [--out work/arena/replay.json]
 *
 * 지금 정의로 만들 수 없는 봇(정의를 바꾼 명단 봇)이 낀 판은 건너뛴다. 대국 엔진은 아레나와 같은 배포 WASM 이다.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativePort } from "../bot-native-port";
import { arenaBot } from "./anchors";
import { playGame, type GameResult } from "./game";
import { pool, wasmEngine } from "./pool";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const perBot = Number(opt("per-bot", "3"));
const slots = Number(opt("engines", "0")) || availableParallelism();
const only = opt("only") ? new Set(opt("only").split(",")) : null;

const usable = (n: string) => {
  try {
    arenaBot(n);
    return true;
  } catch {
    return false;
  }
};

const all = new Map<number, GameResult>();
for (const d of opt("games").split(",").filter(Boolean)) {
  const dir = resolve(d);
  if (!existsSync(dir)) throw new Error(`폴더가 없어요: ${dir}`);
  for (const f of readdirSync(dir, { recursive: true }) as string[])
    if (/games-\d+\.jsonl$/.test(f))
      for (const l of readFileSync(join(dir, f), "utf8").split("\n"))
        if (l) {
          const g = JSON.parse(l) as GameResult;
          all.set(g.id, g);
        }
}
const games = [...all.values()]
  .filter((g) => usable(g.black) && usable(g.white))
  .sort((a, b) => a.id - b.id);

// 봇마다 판 `perBot` 개(번호 순, 고르게 퍼지게 띄엄띄엄).
const picked = new Map<number, GameResult>();
const names = [...new Set(games.flatMap((g) => [g.black, g.white]))].filter(
  (n) => !only || only.has(n),
);
for (const n of names) {
  const mine = games.filter((g) => g.black === n || g.white === n);
  const step = Math.max(1, Math.floor(mine.length / perBot));
  for (let i = 0, k = 0; i < mine.length && k < perBot; i += step, k++)
    picked.set(mine[i]!.id, mine[i]!);
}
const todo = [...picked.values()];
console.log(
  `옛 판 ${games.length}판 중 ${todo.length}판을 다시 둬요(봇 ${names.length}개, 엔진 ${slots}개)`,
);

interface Row {
  id: number;
  black: string;
  white: string;
  same: boolean;
  /** 처음 갈린 수 번호(0부터)와 그 수를 둔 봇. */
  ply?: number;
  by?: string;
}
const rows: Row[] = [];
const t0 = Date.now();
await pool(
  slots,
  todo,
  () => wasmEngine(ROOT),
  async (e, g) => {
    const r = await playGame(g, nativePort(e));
    let ply = -1;
    const n = Math.max(r.moves.length, g.moves.length);
    for (let i = 0; i < n; i++)
      if (r.moves[i] !== g.moves[i]) {
        ply = i;
        break;
      }
    rows.push(
      ply < 0
        ? { id: g.id, black: g.black, white: g.white, same: true }
        : {
            id: g.id,
            black: g.black,
            white: g.white,
            same: false,
            ply,
            by: ply % 2 ? g.white : g.black,
          },
    );
  },
);

const report = names
  .map((n) => {
    const mine = rows.filter((r) => r.black === n || r.white === n);
    const changed = rows.filter((r) => r.by === n);
    return {
      bot: n,
      games: mine.length,
      same: mine.filter((r) => r.same).length,
      changedByThisBot: changed.length,
      firstPly: changed.length ? Math.min(...changed.map((r) => r.ply!)) : null,
    };
  })
  .sort((a, b) => a.bot.localeCompare(b.bot, "en", { numeric: true }));
for (const r of report)
  console.log(
    `${r.bot.padEnd(28)} 판 ${String(r.games).padStart(3)} · 같음 ${String(r.same).padStart(3)} · 이 봇이 먼저 갈림 ${r.changedByThisBot}${r.firstPly !== null ? ` (가장 이른 수 ${r.firstPly + 1})` : ""}`,
  );
console.log(`${((Date.now() - t0) / 60_000).toFixed(1)}분`);
const out = opt("out");
if (out) writeFileSync(resolve(out), JSON.stringify({ rows, report }, null, 1));
process.exit(0);
