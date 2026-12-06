/**
 * 정석 사실을 GitHub Actions 에서(`.github/workflows/joseki-facts.yml`) — 실행을 걸고, 기다리고, 받은 사실 파일을 초안
 * 옆에 두고, 해설 검사(`--check-only`)까지 한 번에.
 *
 *   pnpm joseki:ci content/joseki/drafts/<id>.json [--runners 4] [--depth 35] [--simd avx2]
 *
 * 초안은 저장소에 push 되어 있어야 한다(러너가 main 을 체크아웃한다) — 커밋 안 된 변경이 있거나 push 전이면 멈춘다.
 * gh CLI 로그인이 필요하다.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, existsSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1]! : d;
};
const run = (cmd: string, args: string[]) =>
  execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const given = argv.find((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--"));
if (!given) {
  console.log("쓰는 법: pnpm joseki:ci content/joseki/drafts/<id>.json [--runners 4] [--depth 35]");
  process.exit(1);
}
const draft = relative(ROOT, resolve(given)).replace(/\\/g, "/");
if (!/^content\/joseki\/drafts\/[a-z0-9-]+\.json$/.test(draft))
  throw new Error(`초안 경로가 아닙니다: ${draft}`);
const id = basename(draft, ".json");

// 러너는 origin/main 을 본다 — 초안이 커밋 · push 되어 있어야 같은 수순을 푼다.
if (run("git", ["status", "--porcelain", "--", draft, draft.replace(/\.json$/, ".spec.json")]))
  throw new Error(`${draft} 에 커밋 안 된 변경이 있습니다 — 커밋 · push 뒤에 다시`);
run("git", ["fetch", "-q", "origin", "main"]);
if (run("git", ["rev-list", "--count", "origin/main..HEAD"]) !== "0")
  throw new Error("push 안 된 커밋이 있습니다 — git push 뒤에 다시");

const since = new Date(Date.now() - 5_000).toISOString();
run("gh", [
  "workflow",
  "run",
  "joseki-facts.yml",
  "-f",
  `draft=${draft}`,
  "-f",
  `depth=${opt("depth", "35")}`,
  "-f",
  `runners=${opt("runners", "4")}`,
  "-f",
  `simd=${opt("simd", "avx2")}`,
]);
let runId = "";
for (let i = 0; i < 30 && !runId; i++) {
  await sleep(3_000);
  const list = JSON.parse(
    run("gh", [
      "run",
      "list",
      "-w",
      "joseki-facts.yml",
      "-L",
      "5",
      "--json",
      "databaseId,createdAt,event",
    ]),
  ) as { databaseId: number; createdAt: string; event: string }[];
  runId = String(
    list.find((r) => r.event === "workflow_dispatch" && r.createdAt >= since)?.databaseId ?? "",
  );
}
if (!runId) throw new Error("실행을 찾지 못했습니다 — gh run list -w joseki-facts.yml 로 보세요");
console.log(`실행 ${runId} — https://github.com/lowqen/Zenyth-web/actions/runs/${runId}`);

const t0 = Date.now();
const watch = spawnSync("gh", ["run", "watch", runId, "--exit-status", "--interval", "30"], {
  cwd: ROOT,
  stdio: ["ignore", "ignore", "inherit"],
});
console.log(
  `끝 · ${Math.round((Date.now() - t0) / 1000)}초 · ${watch.status === 0 ? "성공" : "실패"}`,
);

const tmp = mkdtempSync(join(tmpdir(), "joseki-ci-"));
try {
  run("gh", ["run", "download", runId, "-n", `facts-${id}`, "-D", tmp]);
  const got = join(tmp, `${id}.facts.json`);
  const out = join(ROOT, dirname(draft), `${id}.facts.json`);
  if (!existsSync(got)) throw new Error("받은 사실 파일이 없습니다");
  try {
    renameSync(got, out);
  } catch {
    copyFileSync(got, out); // 다른 드라이브의 임시 폴더
  }
  console.log(`사실 → ${relative(ROOT, out).replace(/\\/g, "/")}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
const check = spawnSync(
  process.execPath,
  [
    join(ROOT, "node_modules/tsx/dist/cli.mjs"),
    join(ROOT, "scripts/joseki-facts.ts"),
    draft,
    "--check-only",
  ],
  { cwd: ROOT, stdio: "inherit" },
);
process.exit(watch.status === 0 ? (check.status ?? 1) : 1);
