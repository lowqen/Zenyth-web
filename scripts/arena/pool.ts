/** 아레나 스크립트가 같이 쓰는 것 — 엔진 여러 개에 일 나누기, 이어 돌리는 줄 파일, 배포 WASM 엔진. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Engine } from "../../bench/sprt/engine.mjs";

export const WASM_FILE = "public/engine/rapfi-single-simd128.wasm";

/** 앱이 쓰는 배포 WASM 을 Node 에서. V8 은 최적화 단계만 쓴다(`run.ts` 머리말). */
export const wasmEngine = (root: string): Engine =>
  new Engine({
    name: "arena",
    cmd: process.execPath,
    args: ["--no-liftoff", join(root, "bench/sprt/wasm-pbrain.mjs"), "--variant", "single-simd128"],
    cwd: root,
  });

/** 끊긴 마지막 줄은 버린다. */
export function readLines<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  const rows: T[] = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    if (!l) continue;
    try {
      rows.push(JSON.parse(l) as T);
    } catch {
      /* 끊긴 줄 */
    }
  }
  writeFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  return rows;
}

export const sha = (file: string): string =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** 일을 엔진 `slots` 개로 나눠 돌린다. 엔진이 죽으면 새로 띄워 두 번까지 다시 한다. */
export async function pool<T>(
  slots: number,
  jobs: readonly T[],
  mk: () => Engine,
  work: (e: Engine, job: T) => Promise<void>,
): Promise<void> {
  const queue = [...jobs];
  const one = async () => {
    let e: Engine | null = null;
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
      for (let attempt = 0; ; attempt++) {
        try {
          if (!e) {
            e = mk();
            await e.start({ boardSize: 15, rule: 4 });
          }
          await work(e, job);
          break;
        } catch (err) {
          await e?.stop().catch(() => {});
          e = null;
          if (attempt >= 2) throw err;
          console.error(`  다시: ${String((err as Error).message)}`);
        }
      }
    }
    await e?.stop();
  };
  await Promise.all(Array.from({ length: Math.min(slots, jobs.length) }, one));
}
