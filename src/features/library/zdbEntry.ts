import { isZdbFile } from "../../core/database/zdbfile";
import {
  BROWSER_SOURCE_ID,
  fingerprintOf,
  journalOf,
  type LibraryMetaRow,
} from "../../data/library";
import { browserSource } from "./browserSource";
import { updateEntry } from "./library";
import { runLibraryJob } from "./libraryWorker";

/**
 * 브라우저 소스의 DB 를 ZDB 로 두기(`core/database/zdbfile.ts`). 폴더의 `.db` 는 다른 프로그램도 쓰므로 건드리지
 * 않고, 내려받는 파일은 늘 yixindb 로 푼다.
 */

/** 이번 세션에 옮기지 못한 파일 — 붙일 때마다 다시 해 보지 않는다. */
const refused = new Set<string>();

/**
 * 붙이기 전에 항목을 ZDB 로 옮긴다. 워커가 원본의 모든 기록과 대조한 결과만, 그 사이 파일이 바뀌지 않았을 때만
 * 바꿔 넣는다. 옮기지 않았으면(폴더 · 이미 ZDB · 접히지 않은 저널 · 실패) false — 파일은 그대로다.
 */
export async function upgradeEntry(
  e: LibraryMetaRow,
  journalHeader: number,
  onStart?: () => void,
): Promise<boolean> {
  if (e.source !== BROWSER_SOURCE_ID) return false;
  const [base, seen, journal] = await Promise.all([
    browserSource.open(e.file),
    browserSource.mtime(e.file),
    browserSource.stat(journalOf(e.file)),
  ]);
  const key = `${e.file}:${base?.size}:${seen}`;
  if (!base || seen === null || refused.has(key) || (await isZdbFile(base))) return false;
  // 저널의 변경은 엔진이 접어야 한다 — 이번에는 옛 형식으로 붙고, 접어 저장한 다음에 옮긴다.
  if (journal && journal.size > journalHeader) return false;
  try {
    onStart?.();
    const { file } = await runLibraryJob({ kind: "toZdb", file: base }).promise;
    if (!file) {
      refused.add(key);
      return false;
    }
    if (!(await browserSource.swap(e.file, seen, file))) return false;
    // 기록은 같다 — 통계는 그대로 두고 정체만 간다.
    await updateEntry(e.id, { fingerprint: await fingerprintOf(file, seen) });
    return true;
  } catch {
    refused.add(key);
    return false;
  }
}

/** 내려받을 파일 — ZDB 면 다른 프로그램이 읽는 yixindb 로 푼다. 수백만 국면이면 1분쯤 걸려 진행을 알린다. */
export async function asYixindb(
  file: Blob,
  onProgress?: (fraction: number) => void,
): Promise<Blob> {
  if (!(await isZdbFile(file))) return file;
  return (await runLibraryJob({ kind: "toYixindb", file }, (p) => onProgress?.(p.fraction)).promise)
    .file;
}
