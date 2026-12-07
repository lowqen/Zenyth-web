/** Node 에서 `.rif` 를 스트리밍으로 읽는다(앱 변환기와 같은 파서) — B1h 의 계획 · 채점 · 분석이 쓴다. */
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { RifStreamParser, type RifParseResult } from "../../src/core/rif/rif-parse";

export async function loadRif(
  path: string,
  opts: { extras?: boolean; sha?: boolean } = {},
): Promise<RifParseResult & { sha256?: string }> {
  const parser = new RifStreamParser(15, statSync(path).size, { extras: opts.extras ?? false });
  const hash = opts.sha ? createHash("sha256") : null;
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
    const b = chunk as Buffer;
    hash?.update(b);
    parser.pushBytes(new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
  }
  const r = parser.finish();
  return hash ? { ...r, sha256: hash.digest("hex") } : r;
}

/** 판 id → 대국 열 인덱스. */
export function gameIndex(r: RifParseResult): Map<number, number> {
  const m = new Map<number, number>();
  for (let i = 0; i < r.games.count; i++) m.set(r.games.id[i]!, i);
  return m;
}

/** 대국 열 인덱스 → 보드 인덱스 수순. */
export function gameCells(r: RifParseResult, i: number): Uint8Array {
  const g = r.games;
  return g.moves.subarray(g.moveStart[i]!, g.moveStart[i]! + g.moveLen[i]!);
}
