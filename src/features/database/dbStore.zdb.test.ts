import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineCommand } from "../../engine/engine-types";
import { metaRecord, YxdbWriter } from "../../core/database/yxdbfile";
import { keyOfMoves } from "../../core/database/yxdbkey";
import { move } from "../../core/model/move";

/** 브라우저 소스의 DB 를 ZDB 로 옮겨 붙이는가 — 변환은 진짜 `zdb.wasm`, 엔진 FS 는 흉내. */
const h = vi.hoisted(() => ({
  calls: [] as string[],
  lines: [] as string[],
  jobs: [] as string[],
  during: null as (() => Promise<void>) | null,
}));

vi.mock("../../engine/engine-state", async (orig) => ({
  ...(await orig<typeof import("../../engine/engine-state")>()),
  engineFs: vi.fn(async (op: string, path: string) => {
    h.calls.push(`${op} ${path}`);
    return op === "write" ? { ok: true, sig: `sig:${path}` } : { ok: true };
  }),
}));
vi.mock("../library/libraryWorker", async () => {
  const { runJob } = await import("../library/libraryJobs");
  const zdb = () =>
    WebAssembly.compile(readFileSync(new URL("../../core/database/zdb/zdb.wasm", import.meta.url)));
  return {
    runLibraryJob: (job: Parameters<typeof runJob>[0]) => {
      h.jobs.push(job.kind);
      const run = async () => {
        await h.during?.();
        return runJob(job, { isCancelled: () => false, onProgress: () => undefined }, { zdb });
      };
      return { promise: run(), cancel: () => undefined };
    },
  };
});

const { setDbPortForTest, useDbStore } = await import("./dbStore");
const { useEngineStore } = await import("../../engine/engine-state");
const { db } = await import("../../data/db");
const { fingerprintOf, journalOf } = await import("../../data/library");
const { createEntry, getEntry, resetLibraryForTest, updateEntry } =
  await import("../library/library");

function yixindb(value = 1): Blob {
  const recs = [
    metaRecord(),
    { key: keyOfMoves(2, 15, []), value: new Uint8Array(0) },
    { key: keyOfMoves(2, 15, [move(7, 7)]), value: new Uint8Array([0x77, value, 0, 3, 0]) },
  ];
  const out: Uint8Array[] = [];
  const w = new YxdbWriter(recs.length, (c) => out.push(c.slice()));
  for (const { key, value: v } of recs) {
    const b = new Uint8Array([...key, ...v]);
    w.record(b, 0, key.length, key.length, v.length);
  }
  w.finish();
  return new Blob(out as BlobPart[]);
}
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const head = async (name: string) => {
  const r = await db()!.dbfiles.get(name);
  return r ? String.fromCharCode(...(await bytesOf(r.data)).slice(0, 4)) : null;
};

let id = "";
let FILE = "";
beforeEach(async () => {
  await db()!.dbfiles.clear();
  await db()!.libraryMeta.clear();
  resetLibraryForTest();
  const e = (await createEntry("내 DB"))!;
  id = e.id;
  FILE = e.file;
  h.calls.length = h.lines.length = h.jobs.length = 0;
  h.during = null;
  let listener: ((l: string) => void) | null = null;
  setDbPortForTest({
    send: (cmd: EngineCommand) => {
      if (cmd.kind === "dbPosition") setTimeout(() => listener?.("DATABASE ONE 0 0 0 0"), 0);
    },
    listen: (fn) => {
      listener = fn;
      return () => (listener = null);
    },
  });
  useEngineStore.setState({
    status: "ready",
    analyzing: false,
    owner: null,
    send: (...cmds) => {
      for (const c of cmds) if (c.kind === "raw") h.lines.push(c.line);
    },
  });
});
afterEach(() => {
  setDbPortForTest(null);
  useEngineStore.setState({ status: "idle" });
});
const attach = () => useDbStore.getState().attach();
const put = (data: Blob, name = FILE) => db()!.dbfiles.put({ name, data, savedAt: 5 });

describe("ZDB 로 붙이기", () => {
  it("옛 파일은 옮겨서 붙고, 통계와 바꾼 시각은 그대로다. 내려받기는 원본과 같은 yixindb", async () => {
    const src = yixindb();
    await put(src);
    const stats = { records: 2 } as never;
    await updateEntry(id, { stats, fingerprint: await fingerprintOf(src, 5) });

    expect(await attach()).toBeNull();
    expect(await head(FILE)).toBe("ZDB1");
    expect(h.calls).toContain("write rapfi.zdb");
    expect(h.lines).toEqual(["YXSETDATABASE rapfi.zdb"]);
    const row = await db()!.dbfiles.get(FILE);
    const e = (await getEntry(id))!;
    expect(row?.savedAt).toBe(5);
    expect(e.stats).toEqual(stats);
    expect(e.fingerprint).toEqual(await fingerprintOf(row!.data, 5));

    useDbStore.setState({ status: "off" });
    const r = await useDbStore.getState().exportFile();
    expect("file" in r && (await bytesOf(r.file))).toEqual(await bytesOf(src));
    // 다시 붙일 때는 옮기지 않는다
    h.jobs.length = 0;
    await attach();
    expect(h.jobs).toEqual([]);
  });

  it("새 DB 는 ZDB 로 시작한다", async () => {
    expect(await attach()).toBeNull();
    expect(h.lines).toEqual(["YXSETDATABASE rapfi.zdb"]);
  });

  it("접히지 않은 저널 · 읽기 전용 · 옮길 수 없는 파일은 옛 형식 그대로 붙는다", async () => {
    await put(yixindb());
    await put(new Blob([new Uint8Array(80)]), journalOf(FILE));
    expect(await attach()).toBeNull();
    expect(h.jobs).toEqual([]);
    expect(h.lines).toEqual(["YXSETDATABASE rapfi.db"]);
    expect(h.calls).toContain("write rapfi.db.journal");

    await db()!.dbfiles.delete(journalOf(FILE));
    useDbStore.setState((s) => ({ status: "off", settings: { ...s.settings, readonly: true } }));
    await attach();
    expect(h.jobs).toEqual([]);

    const broken = new Blob([new Uint8Array(500).fill(9)]);
    await put(broken);
    useDbStore.setState((s) => ({ status: "off", settings: { ...s.settings, readonly: false } }));
    await attach();
    expect(h.jobs).toEqual(["toZdb"]);
    expect(await bytesOf((await db()!.dbfiles.get(FILE))!.data)).toEqual(await bytesOf(broken));
    // 같은 파일은 다시 해 보지 않는다
    useDbStore.setState({ status: "off" });
    await attach();
    expect(h.jobs).toEqual(["toZdb"]);
  });

  it("옮기는 사이 파일이 바뀌면 바뀐 파일을 덮지 않는다", async () => {
    await put(yixindb(1));
    const next = yixindb(9);
    h.during = async () => {
      await db()!.dbfiles.put({ name: FILE, data: next, savedAt: 6 });
    };
    await attach();
    expect(await bytesOf((await db()!.dbfiles.get(FILE))!.data)).toEqual(await bytesOf(next));
    expect(h.lines).toEqual(["YXSETDATABASE rapfi.db"]);
  });
});
