/**
 * 기준 폰 확인(docs/봇-대국-설계.md §4.4 «같은지 확인»). 폰과 CI 가 `device` 대진표의 같은 판을 같은 씨앗으로 두고
 * 결과를 견준다. 수순이 다 같으면 레이팅도 같고, 갈린 판이 있으면 그 판들의 점수 차로 레이팅 차를 잰다.
 *
 *   pnpm exec tsx scripts/arena/device.ts plan                  화면이 읽는 대진 파일을 쓴다(단계를 바꾸면 다시)
 *   pnpm exec tsx scripts/arena/device.ts compare --phone <폰에서 내보낸 json> --ci <CI device 결과 폴더>
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sum } from "../b1h/bands";
import { arenaBot } from "./anchors";
import { gameSeeds, type GameResult } from "./game";
import { PLAN_FILE } from "./device-plan";
import { DEVICE_MATCHES, pairOf, plan } from "./plans";
import { WASM_FILE, sha } from "./pool";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};

export interface PhoneExport {
  variant: string | null;
  userAgent: string;
  games: { id: number; score: number; moves: number[]; ms: number }[];
}

if (args[0] === "plan") {
  const specs = plan("device");
  const names = [...new Set(specs.flatMap((g) => [g.black, g.white]))];
  writeFileSync(
    join(ROOT, PLAN_FILE),
    JSON.stringify(
      {
        note: "scripts/arena/device.ts plan 이 쓴다. 손으로 고치지 않는다",
        engine: sha(join(ROOT, WASM_FILE)),
        matches: DEVICE_MATCHES,
        bots: Object.fromEntries(names.map((n) => [n, arenaBot(n)])),
        games: specs.map((g) => ({
          id: g.id,
          black: g.black,
          white: g.white,
          opening: g.opening,
          seeds: gameSeeds(g.id),
        })),
      },
      null,
      1,
    ) + "\n",
  );
  console.log(`${specs.length}판 · 봇 ${names.length}개 → ${PLAN_FILE}`);
} else if (args[0] === "compare") {
  const phone = JSON.parse(readFileSync(resolve(opt("phone")!), "utf8")) as PhoneExport;
  const dir = resolve(opt("ci")!);
  const ci = new Map(
    (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => f.split(/[\\/]/).pop()!.startsWith("games-") && f.endsWith(".jsonl"))
      .flatMap((f) =>
        readFileSync(join(dir, f), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as GameResult),
      )
      .map((g) => [g.id, g]),
  );
  const specs = new Map(plan("device").map((g) => [g.id, g]));
  console.log(`폰: ${phone.variant ?? "?"} · ${phone.userAgent}`);
  const rows = phone.games.map((p) => {
    const c = ci.get(p.id);
    const s = specs.get(p.id);
    if (!c || !s) throw new Error(`CI 에 없는 판: ${p.id}`);
    // 첫 봇(대진표의 a) 쪽 점수: 흑이면 흑 점수, 백이면 1 − 흑 점수.
    const first = s.black < s.white ? s.black : s.white;
    const mine = (score: number) => (s.black === first ? score : 1 - score);
    const split = p.moves.findIndex((m, i) => m !== c.moves[i]);
    return {
      id: p.id,
      key: [s.black, s.white].sort().join(" · "),
      same: split < 0 && p.moves.length === c.moves.length,
      split: split < 0 ? Math.min(p.moves.length, c.moves.length) : split,
      phone: mine(p.score),
      ci: mine(c.score),
      pair: pairOf(p.id),
      ms: p.ms,
      plies: p.moves.length - s.opening.length,
    };
  });
  const groups = [...new Set(rows.map((r) => r.key))];
  /** 점수 차 → 레이팅 차(점수 0.5 근처의 기울기). 쌍 단위 오차. */
  const elo = (d: number) => (d * 400) / Math.LN10 / 0.25;
  for (const k of [...groups, "전체"]) {
    const rs = k === "전체" ? rows : rows.filter((r) => r.key === k);
    const diff = sum(rs.map((r) => r.phone - r.ci)) / rs.length;
    const pairs = new Map<number, number>();
    rs.forEach((r) => pairs.set(r.pair, (pairs.get(r.pair) ?? 0) + r.phone - r.ci));
    const per = [...pairs.values()].map((v) => v / 2);
    const mean = sum(per) / per.length;
    const se = Math.sqrt(
      sum(per.map((v) => (v - mean) ** 2)) / Math.max(1, per.length - 1) / per.length,
    );
    const msPerMove = sum(rs.map((r) => r.ms)) / Math.max(1, sum(rs.map((r) => r.plies)));
    console.log(
      `${k.padEnd(24)} ${rs.length}판 · 같은 수순 ${rs.filter((r) => r.same).length} · ` +
        `점수 차 ${diff >= 0 ? "+" : ""}${diff.toFixed(3)} (레이팅 ${elo(diff).toFixed(0)} ± ${(1.96 * elo(se)).toFixed(0)}) · 한 수 ${(msPerMove / 1000).toFixed(2)}초`,
    );
  }
  const split = rows.filter((r) => !r.same);
  if (split.length)
    console.log(
      `갈린 판의 갈린 수 번호: ${split
        .map((r) => r.split)
        .sort((a, b) => a - b)
        .join(", ")}`,
    );
} else {
  console.log("plan 또는 compare");
  process.exit(1);
}
