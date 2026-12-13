/**
 * 봇이 판을 터뜨린 수(3M 채점으로 팽팽한 국면 → 승률 5% 아래)를 **봇 자신의 탐색**(같은 WASM 엔진 · 그 봇의 노드 ·
 * 후보 수)으로 다시 읽어, 봇이 그 수를 어떻게 봤는지 가른다(2026-12-13 체감 진단).
 *
 *   보고 고름: 봇의 후보에 있고 봇 눈에도 2 로짓 넘게 나빴다(Regan 선택이 뽑음).
 *   작게 봄: 봇 눈에 0.5~2 로짓.
 *   못 봄: 봇 눈에 0.5 로짓 안(얕게 읽은 실수).
 *   후보 밖: 봇의 후보에 없다(지각 실수 · 가드 · 북 등 다른 길).
 *
 *   pnpm exec tsx scripts/arena/bot-view.ts --games work/arena/s4a --scores work/arena/s4a \
 *     [--bots 1500g,1749g,1851g,1957g] [--from 16 --to 60] [--per-bot 60]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { placementsFor } from "../../src/core/bots/engine-port";
import { EV_SCALE, rawValue } from "../../src/core/bots/values";
import { fromKey, moveKey } from "../../src/core/model/move";
import type { SearchRec } from "../b1h/common";
import { nativePort } from "../bot-native-port";
import { arenaBot } from "./anchors";
import type { GameResult } from "./game";
import { wasmEngine } from "./pool";
import type { ScoreRec } from "./run";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const BOTS = opt("bots", "1500g,1749g,1851g,1957g").split(",");
const [FROM, TO] = [Number(opt("from", "16")), Number(opt("to", "60"))];
const PER = Number(opt("per-bot", "60"));
const CLAMP = 1000;
const clamp = (v: number) => Math.max(-CLAMP, Math.min(CLAMP, v));
const pct = (v: number) => 1 / (1 + Math.exp(-clamp(v) / EV_SCALE));
const raw = ([k, ev, mate]: SearchRec["c"][number]) => rawValue({ move: fromKey(k, 15), ev, mate });

const read = <T>(dir: string, re: RegExp): T[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => re.test(f.split(/[\\/]/).pop()!))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    );
const games = new Map(
  read<GameResult>(resolve(opt("games")), /^games-\d+\.jsonl$/).map((g) => [g.id, g]),
);
const scores = read<ScoreRec>(resolve(opt("scores")), /^scores-\d+\.jsonl$/);

const bursts = new Map<string, { g: GameResult; i: number; d: number }[]>(BOTS.map((b) => [b, []]));
for (const s of scores) {
  const g = games.get(s.id)!;
  for (const p of s.p) {
    if (p.i < FROM || p.i >= TO || !p.f || p.f.c.length < 2) continue;
    const bot = p.i % 2 === 0 ? g.black : g.white;
    const list = bursts.get(bot);
    if (!list || list.length >= PER) continue;
    const played = g.moves[p.i]!;
    const at = p.f.c.find((c) => c[0] === played);
    const own = at ? raw(at) : p.ch?.c.length ? -raw(p.ch.c[0]!) : null;
    if (own === null) continue;
    const best = Math.max(...p.f.c.map(raw));
    if (pct(best) < 0.25 || pct(best) > 0.75 || pct(own) > 0.05) continue;
    list.push({ g, i: p.i, d: (clamp(best) - clamp(own)) / EV_SCALE });
  }
}

const engine = wasmEngine(resolve("."));
await engine.start({ boardSize: 15, rule: 4 });
const port = nativePort(engine);
console.log("봇        터짐  보고 고름  작게 봄  못 봄  후보 밖   (봇 노드 · 후보 수)");
for (const [bot, list] of bursts) {
  const sk = arenaBot(bot).skill!;
  const n = [0, 0, 0, 0];
  for (const { g, i } of list) {
    const moves = g.moves.slice(0, i).map((k) => fromKey(k, 15));
    const r = await port.search(placementsFor(moves), { nodes: sk.nodes, nbest: sk.nbest });
    const vals = r.candidates.map((c) => ({ k: moveKey(c.move, 15), v: clamp(rawValue(c)) }));
    const me = vals.find((c) => c.k === g.moves[i]);
    if (!me) n[3]!++;
    else {
      const d = (Math.max(...vals.map((c) => c.v)) - me.v) / EV_SCALE;
      n[d >= 2 ? 0 : d >= 0.5 ? 1 : 2]!++;
    }
  }
  const p = (x: number) =>
    `${x}(${list.length ? Math.round((100 * x) / list.length) : 0}%)`.padStart(8);
  console.log(
    `${bot.padEnd(9)} ${String(list.length).padStart(4)}  ${n.map(p).join("  ")}   (${sk.nodes} · ${sk.nbest})`,
  );
}
await engine.stop();
process.exit(0);
