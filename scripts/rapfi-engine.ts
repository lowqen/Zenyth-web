/**
 * 워크스페이스의 `Rapfi-engine/` 폴더(배포 빌드 모음)에서 **이 기계가 돌릴 수 있는 가장 빠른** pbrain 을 고른다.
 * 봇 점검(`bot-probe.ts`)과 B1h 기보 분석 · 아레나의 네이티브 실행이 쓴다(docs/봇-대국-설계.md §5).
 *
 * 순서: avx512vnni → avx512 → avxvnni → avx2 → sse(맥은 apple-silicon 하나). 리눅스는 `/proc/cpuinfo` 플래그로 먼저 거르고,
 * 어느 OS 든 후보를 **실제로 띄워 짧은 탐색 하나**를 끝내는지 본다 — 명령어 집합이 없는 CPU 에서 exe 는 출력 없이 죽거나
 * (2026-12-06 Celeron N4500 의 avx2 판) 탐색 중에 죽는다. 고른 실행 파일의 SHA-256 을 결과 파일에 남겨 잣대를 고정한다.
 *
 * 폴더: 인자 → 환경 변수 `RAPFI_ENGINE_DIR` → 저장소 옆 `../Rapfi-engine`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../bench/sprt/engine.mjs";

export const ISA_ORDER = ["avx512vnni", "avx512", "avxvnni", "avx2", "sse"] as const;
export type Isa = (typeof ISA_ORDER)[number] | "apple-silicon";

export interface RapfiPick {
  exe: string;
  dir: string;
  isa: Isa;
  sha256: string;
}

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function defaultEngineDir(arg?: string): string {
  return resolve(arg ?? process.env.RAPFI_ENGINE_DIR ?? join(REPO, "..", "Rapfi-engine"));
}

export function exeName(isa: Isa, platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "pbrain-rapfi-macos-apple-silicon";
  if (platform === "win32") return `pbrain-rapfi-windows-${isa}.exe`;
  return `pbrain-rapfi-linux-clang-${isa}`;
}

/** 리눅스 CPU 플래그로 걸러 낸 후보(다른 OS 는 전부 — 띄워 보고 가린다). */
export function isaCandidates(flags: ReadonlySet<string> | null): Isa[] {
  if (!flags) return [...ISA_ORDER];
  const has = (...f: string[]) => f.every((x) => flags.has(x));
  return ISA_ORDER.filter((isa) => {
    switch (isa) {
      case "avx512vnni":
        return has("avx512f", "avx512bw", "avx512_vnni");
      case "avx512":
        return has("avx512f", "avx512bw");
      case "avxvnni":
        return has("avx2", "avx_vnni");
      case "avx2":
        return has("avx2", "bmi2");
      case "sse":
        return true;
    }
  });
}

function linuxFlags(): Set<string> | null {
  if (process.platform !== "linux" || !existsSync("/proc/cpuinfo")) return null;
  const line = readFileSync("/proc/cpuinfo", "utf8")
    .split("\n")
    .find((l) => l.startsWith("flags"));
  return line ? new Set(line.split(":")[1]!.trim().split(/\s+/)) : null;
}

/** 띄워서 작은 탐색 하나를 끝내면 true. */
async function runs(exe: string): Promise<boolean> {
  const e = new Engine({ name: "probe", cmd: exe, cwd: dirname(exe), startTimeoutMs: 15_000 });
  try {
    await e.start({ boardSize: 15, rule: 4 });
    await e.send("INFO MAX_NODE 2000");
    const reply = e.waitFor((l) => /^\d+\s*,\s*\d+$/.test(l), 15_000, "probe");
    reply.catch(() => {});
    await e.send("YXBOARD\n7,7,1\n8,8,2\nDONE");
    await e.send("YXNBEST 2");
    await reply;
    return true;
  } catch {
    return false;
  } finally {
    await e.stop().catch(() => {});
  }
}

export async function pickRapfiEngine(dirArg?: string): Promise<RapfiPick> {
  const dir = defaultEngineDir(dirArg);
  const order: Isa[] =
    process.platform === "darwin" ? ["apple-silicon"] : isaCandidates(linuxFlags());
  for (const isa of order) {
    const exe = join(dir, exeName(isa));
    if (!existsSync(exe) || !statSync(exe).isFile()) continue;
    if (!(await runs(exe))) continue;
    const sha256 = createHash("sha256").update(readFileSync(exe)).digest("hex");
    return { exe, dir, isa, sha256 };
  }
  throw new Error(`${dir} 에 이 기계에서 도는 Rapfi pbrain 이 없어요`);
}
