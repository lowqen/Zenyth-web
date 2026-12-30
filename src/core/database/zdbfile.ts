import wasmUrl from "./zdb/zdb.wasm?url";
import { YxdbCancelled, type BlobLike } from "./yxdbfile";
import { Lz4FrameEncoder } from "./lz4frame";
import { blobSpill } from "./yxdbmerge";

/**
 * ZDB — 앱 안(IndexedDB)에 두는 DB 형식. 엔진(분석)이 이름 `.zdb` 로 읽고 쓰며, 설계는 docs/db-새형식-설계.md.
 *
 * 다른 프로그램이 쓰는 파일(폴더의 `.db` · 내려받기)은 늘 yixindb 다. 이 모듈은 라이브러리 워커에서 둘 사이를
 * 옮긴다. 소스는 `bench/dbio/zdb/app.cpp`, 빌드는 같은 폴더의 `build-app.sh`.
 */

const MAGIC = "ZDB1";
/** 내보낼 때 한 번에 들고 정렬하는 양 — 넘는 만큼 파일을 다시 훑는다. */
const EXPORT_BUDGET = 96 << 20;

export type ZdbLoader = () => Promise<WebAssembly.Module>;

const fetchModule: ZdbLoader = async () => {
  const r = await fetch(wasmUrl);
  if (!r.ok) throw new Error(`zdb.wasm: HTTP ${r.status}`);
  return WebAssembly.compile(await r.arrayBuffer());
};

export async function isZdbFile(file: Blob): Promise<boolean> {
  if (file.size < 4) return false;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return String.fromCharCode(...head) === MAGIC;
}

interface ZdbExports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  al(n: number): number;
  fr(p: number): void;
  out(): number;
  outLen(): number;
  openDb(f: number, n: number, j: number, jn: number): number;
  convert(f: number, n: number, level: number): number;
  exportStart(): number;
  exportBytes(): number;
  exportNext(budget: number): number;
}

let compiled: Promise<WebAssembly.Module> | null = null;

/** 작업마다 새로 띄운다 — WASM 메모리는 줄지 않으므로 참조를 놓아야 돌려받는다. */
async function boot(load: ZdbLoader) {
  compiled ??= load().catch((e: unknown) => {
    compiled = null;
    throw e;
  });
  const none = () => 8; // WASI EBADF — 파일은 쓰지 않는다
  const inst = await WebAssembly.instantiate(await compiled, {
    wasi_snapshot_preview1: { fd_close: none, fd_seek: none, fd_write: none },
  });
  const e = inst.exports as unknown as ZdbExports;
  e._initialize();
  const put = async (file: BlobLike): Promise<number> => {
    const p = e.al(file.size + 1) >>> 0;
    if (!p) throw new RangeError("zdb: out of memory");
    let at = p;
    const reader = file.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      new Uint8Array(e.memory.buffer).set(value, at);
      at += value.length;
    }
    return p;
  };
  /** 다음 호출 전까지만 유효하다. */
  const out = () => new Uint8Array(e.memory.buffer, e.out() >>> 0, e.outLen() >>> 0);
  return { e, put, out };
}

/**
 * yixindb → ZDB. 만든 파일을 다시 열어 원본의 모든 기록과 대조한 뒤에만 돌려준다. 옮길 수 없으면(깨진 파일 ·
 * 글자표를 모르는 옛 글 · 대조가 다름 · 메모리 부족) null — 부르는 쪽은 지금 형식을 그대로 쓴다.
 */
export async function convertToZdb(
  file: Blob,
  load: ZdbLoader = fetchModule,
): Promise<Blob | null> {
  try {
    const z = await boot(load);
    const p = await z.put(file);
    if (z.e.convert(p, file.size, 9) !== 0) return null;
    return new Blob([z.out().slice()]);
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError || e instanceof RangeError) return null;
    throw e;
  }
}

/**
 * ZDB 를 풀린 yixindb 처럼 읽는다 — 엔진 키 순서의 레코드가 흘러나온다(`readYxdb` 가 그대로 받는다). `stream()`
 * 은 한 번에 하나만.
 */
export async function openZdb(
  file: BlobLike,
  load: ZdbLoader = fetchModule,
  budget = EXPORT_BUDGET,
): Promise<BlobLike> {
  const unreadable = () => new Error("ZDB 파일을 읽지 못했습니다");
  const z = await boot(load);
  const p = await z.put(file);
  if (z.e.openDb(p, file.size, 0, 0) !== 0) throw unreadable();
  z.e.fr(p);
  if (!z.e.exportStart()) throw unreadable();
  return {
    size: z.e.exportBytes(),
    stream: () => {
      z.e.exportStart();
      return new ReadableStream<Uint8Array>(
        {
          pull(c) {
            const n = z.e.exportNext(budget);
            if (n < 0) c.error(unreadable());
            else if (n === 0) c.close();
            else c.enqueue(z.out().slice());
          },
        },
        { highWaterMark: 0 },
      );
    },
  };
}

export interface ZdbExportOptions {
  load?: ZdbLoader;
  budget?: number;
  isCancelled?: () => boolean;
  onProgress?: (fraction: number) => void;
}

/** ZDB → 엔진 키 순서의 yixindb(LZ4). */
export async function zdbToYixindb(file: Blob, opts: ZdbExportOptions = {}): Promise<Blob> {
  const src = await openZdb(file, opts.load, opts.budget);
  const spill = blobSpill();
  const lz4 = new Lz4FrameEncoder((c) => spill.write(c));
  const reader = src.stream().getReader();
  let done = 0;
  for (;;) {
    if (opts.isCancelled?.()) throw new YxdbCancelled();
    const r = await reader.read();
    if (r.done) break;
    lz4.write(r.value);
    done += r.value.length;
    opts.onProgress?.(done / src.size);
    // 취소 메시지가 들어올 틈
    await new Promise((f) => setTimeout(f, 0));
  }
  lz4.finish();
  return spill.finish();
}
