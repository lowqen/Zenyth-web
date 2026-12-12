/**
 * 봇 오프닝 지식(공식 정석 수순 · 5수 유불리 표)을 원본에서 다시 뽑아 `content/bots/` 에 쓴다(docs/봇-대국-설계.md §3.3).
 * 원본(`public/joseki/curriculum.json` · `src/core/opening/data/opening_evals.txt`)을 고친 뒤에 돌린다 — 안 돌리면
 * `src/core/bots/b4.test.ts` 가 어긋남을 잡는다.
 *
 *   pnpm exec tsx scripts/bots-opening-data.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { fiveRowsFrom, josekiLinesFrom } from "../src/core/bots/opening-data";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const write = async (p: string, v: unknown) => {
  const text = await format(JSON.stringify(v), { parser: "json" });
  writeFileSync(join(ROOT, p), text);
};

const curriculum = JSON.parse(read("public/joseki/curriculum.json")) as { version: string };
const lines = josekiLinesFrom(curriculum);
await write("content/bots/joseki-book.json", {
  method: "docs/봇-대국-설계.md §3.3, scripts/bots-opening-data.ts",
  source: "public/joseki/curriculum.json",
  version: curriculum.version,
  note: "레슨 나무의 수순(칸 번호 y·15+x). ? · ?? · ?! 가 붙은 수 앞에서 끊었어요.",
  lines,
});
const rows = fiveRowsFrom(read("src/core/opening/data/opening_evals.txt"));
await write("content/bots/five-table.json", {
  method: "docs/봇-대국-설계.md §3.3, scripts/bots-opening-data.ts",
  source: "src/core/opening/data/opening_evals.txt",
  note: "흑 5수 유불리(흑 기준 −5 ~ +5). 대표 수순이고, 찾을 때는 국면 키(8대칭)로 접어요.",
  rows,
});
console.log(`정석 수순 ${lines.length}줄 · 5수 표 ${rows.length}줄`);
