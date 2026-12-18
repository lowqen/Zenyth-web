/**
 * 4단계 P4 흑백 이점(docs/봇-대국-설계.md §8 «4단계» P4, §4.5). 자유 렌주 · 첫 수 이후 교환 · 타라구치-10 판의 흑 점수를
 * 확정한 아레나 표(`arena-anchors.json`, 지금 환산식으로 표시 레이팅)에 대어 레이팅대마다 A 를 맞추고, 앱이 읽는
 * `content/bots/color-advantage.json` 을 쓴다.
 *
 *   pnpm exec tsx scripts/arena/p4.ts \
 *     --free work/survey/games/final-free,work/fix/games/fix-free \
 *     --swap work/survey/games/final-swap \
 *     --t10  work/fix/games/fix-t10 \
 *     [--out content/bots/color-advantage.json]
 *
 * 폴더는 버킷에서 내려받은 재조사(`survey-job.sh`) · final-fix(`fix-job.sh`) 결과 위치에 맞춘다. 폴더마다 그 아래의 `games-*.jsonl` 을 모두 읽는다. 타라구치-10 은 final-fix 에서 5수 정책이 바뀌어 `fix-t10` 만 쓴다
 * (`final-t10` 은 옛 정책). 자유 렌주 · 교환은 봇 이름이 정의라 `final-free` 의 옛 단계 봇도 그대로 쓸 수 있다.
 * 표에 없는 봇이 낀 판은 빼고 그 수를 찍는다. 똑같은 수순의 판은 한 번만 센다.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { advantageBands, dedupe, type AdvBand } from "./color-adv";
import type { GameResult } from "./game";
import { SCALE_LINE, toDisplay } from "./levels";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const read = (dir: string): GameResult[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.split(/[\\/]/).pop()!.startsWith("games-") && f.endsWith(".jsonl"))
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as GameResult),
    );

const anchors = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../content/bots/arena-anchors.json", import.meta.url)),
    "utf8",
  ),
) as { ratings: Record<string, { arena: number }> };
const display = (bot: string) => toDisplay(anchors.ratings[bot]!.arena);
const known = (g: GameResult) => g.black in anchors.ratings && g.white in anchors.ratings;

const KINDS = [
  { key: "free", flag: "free", openingName: "free", label: "자유 렌주" },
  { key: "swapFirst", flag: "swap", openingName: "swap-h2", label: "첫 수 이후 교환" },
  { key: "t10", flag: "t10", openingName: "t10", label: "타라구치-10" },
] as const;

const out: Record<
  string,
  { games: number; dropped: { unknownBot: number; duplicate: number }; bands: AdvBand[] }
> = {};
for (const k of KINDS) {
  const dirs = opt(k.flag).split(",").filter(Boolean);
  if (dirs.length === 0) throw new Error(`--${k.flag} 폴더가 필요해요`);
  const all = dirs.flatMap((d) => read(resolve(d))).filter((g) => g.openingName === k.openingName);
  const ok = all.filter(known);
  const games = dedupe(ok);
  const bands = advantageBands(games, display);
  out[k.key] = {
    games: games.length,
    dropped: { unknownBot: all.length - ok.length, duplicate: ok.length - games.length },
    bands,
  };
  console.log(
    `${k.label}: ${games.length}판 (표에 없는 봇 ${all.length - ok.length} · 같은 수순 ${ok.length - games.length} 뺌)`,
  );
  for (const b of bands)
    console.log(
      `  ${b.from}~${b.to === 9999 ? "" : b.to}  ${b.games}판  ` +
        (b.blackScore === null ? "" : `흑 점수 ${(100 * b.blackScore).toFixed(0)}%  `) +
        (b.measured === null
          ? b.bound === undefined
            ? "판 없음"
            : `A ${b.bound > 0 ? "≥" : "≤"} ${b.bound}`
          : `A = ${b.measured} ± ${b.ci95}`) +
        `  → 씀 ${b.use}`,
    );
}

const file = opt("out");
if (file) {
  writeFileSync(
    resolve(file),
    JSON.stringify(
      {
        method: "docs/봇-대국-설계.md §8 «4단계» P4, scripts/arena/p4.ts",
        status: "p4",
        note:
          "레이팅대는 두 봇 표시 레이팅의 평균. use 는 95% 범위가 0 을 걸치면 0, 아니면 잰 값(한쪽이 다 이겼으면 95% 경계). " +
          "봇끼리 협상한 값이라 사람이 교환을 판단하는 솜씨는 들어 있지 않다.",
        scale: SCALE_LINE,
        ...out,
      },
      null,
      1,
    ) + "\n",
  );
  console.log(`썼어요: ${file}`);
}
