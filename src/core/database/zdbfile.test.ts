import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareYxdbKeys, metaRecord, YxdbWriter } from "./yxdbfile";
import { convertToZdb, isZdbFile, zdbToYixindb } from "./zdbfile";

const load = () => WebAssembly.compile(readFileSync(new URL("./zdb/zdb.wasm", import.meta.url)));

interface Rec {
  key: Uint8Array;
  value: Uint8Array;
}
const cmp = (a: Rec, b: Rec) => compareYxdbKeys(a.key, 0, a.key.length, b.key, 0, b.key.length);

function fileOf(recs: readonly Rec[]): Blob {
  const out: Uint8Array[] = [];
  const w = new YxdbWriter(recs.length, (c) => out.push(c.slice()));
  for (const { key, value } of recs) {
    const b = new Uint8Array(key.length + value.length);
    b.set(key);
    b.set(value, key.length);
    w.record(b, 0, key.length, key.length, value.length);
  }
  w.finish();
  return new Blob(out as BlobPart[]);
}

/** 엔진이 쓴 것과 같은 꼴 — 대칭 가운데 가장 작은 키, 키 순서. 패스가 든 국면 · 13줄 · 글도 섞는다. */
function sample(n: number): Rec[] {
  let s = 7;
  const rnd = (k: number) => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) % k;
  const byKey = new Map<string, Rec>();
  for (let i = 0; i < n; i++) {
    const size = i % 9 === 0 ? 13 : 15;
    const cells = new Set<number>();
    for (let k = rnd(9); k > 0; k--) cells.add(rnd(size) * 16 + rnd(size));
    const st = [...cells];
    const nb = (st.length + 1) >> 1;
    const variants = Array.from({ length: 8 }, (_, t) => {
      const m = st.map((c) => {
        let [x, y] = [c >> 4, c & 15];
        if (t & 1) x = size - 1 - x;
        if (t & 2) y = size - 1 - y;
        return t & 4 ? y * 16 + x : x * 16 + y;
      });
      const num = (a: number, b: number) => a - b;
      return [...m.slice(0, nb).sort(num), ...m.slice(nb).sort(num)];
    });
    variants.sort((a, b) => a.map((v, j) => v - b[j]!).find((d) => d !== 0) ?? 0);
    const body = variants[0]!.flatMap((c) => [c >> 4, c & 15]);
    // 가끔 백의 패스 하나 — 흑 돌만 있는 국면
    const pass = st.length === 1 && i % 4 === 0 ? [255, 255] : [];
    const key = new Uint8Array([2, size, size, ...body, ...pass]);
    const text = i % 11 === 0 ? new TextEncoder().encode(`메모 ${i}`) : new Uint8Array(0);
    const value = new Uint8Array([[0x77, 0x6c, 0xff][i % 3]!, i & 255, i % 3, i % 40, 0, ...text]);
    byKey.set(key.join(), { key, value });
  }
  return [metaRecord(), ...[...byKey.values()].sort(cmp)];
}

describe("ZDB 옮기기", () => {
  it("옮겼다가 되돌리면 바이트까지 같다 — 나눠 훑어도", async () => {
    const src = fileOf(sample(3000));
    const z = await convertToZdb(src, load);
    expect(z && (await isZdbFile(z))).toBe(true);
    expect(await isZdbFile(src)).toBe(false);
    const want = new Uint8Array(await src.arrayBuffer());
    for (const budget of [96 << 20, 2000]) {
      const back = await zdbToYixindb(z!, { load, budget });
      expect(Buffer.compare(new Uint8Array(await back.arrayBuffer()), want)).toBe(0);
    }
  });

  it("빈 DB(메타데이터만)도 옮긴다", async () => {
    const src = fileOf([metaRecord()]);
    const back = await zdbToYixindb((await convertToZdb(src, load))!, { load });
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(
      new Uint8Array(await src.arrayBuffer()),
    );
  });

  it("옮길 수 없으면 null — 깨진 파일 · 글자표를 모르는 옛 글", async () => {
    const recs = sample(200);
    const bytes = new Uint8Array(await fileOf(recs).arrayBuffer());
    expect(await convertToZdb(new Blob([bytes.slice(0, -300)]), load)).toBeNull();
    // 글이 있는데 글자표 표시가 없는 옛 파일
    expect(await convertToZdb(fileOf(recs.slice(1)), load)).toBeNull();
  });

  it("UTF-8 표시가 있는 파일의 깨진 글자는 바이트 그대로 남는다", async () => {
    const recs = sample(200);
    const last = recs.at(-1)!;
    const src = fileOf([
      ...recs.slice(0, -1),
      { key: last.key, value: new Uint8Array([0x77, 0, 0, 0, 0, 0xb0, 0xa1]) },
    ]);
    const back = await zdbToYixindb((await convertToZdb(src, load))!, { load });
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(
      new Uint8Array(await src.arrayBuffer()),
    );
  });

  it("깨진 ZDB 는 오류", async () => {
    const z = new Uint8Array(await (await convertToZdb(fileOf(sample(500)), load))!.arrayBuffer());
    z[z.length >> 1]! ^= 0x55;
    await expect(zdbToYixindb(new Blob([z]), { load })).rejects.toThrow();
  });
});
