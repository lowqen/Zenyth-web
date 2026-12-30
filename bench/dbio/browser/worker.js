// 엔진 하나를 띄워 DB 한 벌을 연다 · 저장한다 · IndexedDB 에 넣는다. 단계마다 새 워커라 메모리가 섞이지 않는다.
const wait = (r) =>
  new Promise((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
async function idb() {
  const r = indexedDB.open("zdb-bench", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("f");
  return wait(r);
}
async function put(entries) {
  const db = await idb();
  const tx = db.transaction("f", "readwrite", { durability: "strict" });
  for (const [k, v] of entries) {
    if (v) tx.objectStore("f").put(v, k);
    else tx.objectStore("f").delete(k);
  }
  await new Promise(
    (ok, no) => (
      (tx.oncomplete = ok),
      (tx.onerror = () => no(tx.error)),
      (tx.onabort = () => no(tx.error))
    ),
  );
  db.close();
}
async function get(k) {
  const db = await idb();
  const v = await wait(db.transaction("f").objectStore("f").get(k));
  db.close();
  return v;
}

onmessage = async ({ data: { engine, variant, phase, file } }) => {
  const out = { engine, phase };
  const timed = async (name, f) => {
    const t = performance.now();
    const v = await f();
    out[name] = Math.round(performance.now() - t);
    return v;
  };
  try {
    const pkg = await (await fetch(`/${engine}/rapfi.data`)).arrayBuffer();
    let mem = null;
    const Memory = WebAssembly.Memory;
    WebAssembly.Memory = function (d) {
      return (mem = new Memory(d));
    };
    importScripts(`/${engine}/rapfi-${variant}.js`);
    let lines = [];
    const m = await self.Rapfi({
      arguments: [],
      locateFile: (p) => `/${engine}/${p}`,
      getPreloadedPackage: () => pkg,
      onReceiveStdout: (l) => lines.push(l),
      onReceiveStderr: (l) => lines.push(l),
    });
    const run = (c) => {
      lines = [];
      m.sendCommand(c);
      const bad = lines.find((l) => /^ERROR/.test(l));
      if (bad) throw new Error(bad);
      return lines;
    };
    const heap = () => Math.round(mem.buffer.byteLength / 1e6);
    for (const c of ["INFO RULE 4", "START 15", "INFO HASH_SIZE 16384", "INFO THREAD_NUM 1"])
      run(c);
    out.heapBoot = heap();
    const load = async (name, source) => {
      const blob = await source();
      if (blob) m.FS.writeFile(name, new Uint8Array(await blob.arrayBuffer()));
    };
    const save = async (sync) => {
      const entries = [];
      for (const f of ["a.db", "a.db.journal"]) {
        const has = m.FS.readdir("/").includes(f);
        if (f === "a.db" && !sync) continue;
        entries.push([`${engine}/${f}`, has ? new Blob([m.FS.readFile(`/${f}`)]) : null]);
      }
      await put(entries);
    };
    if (phase === "convert") await load("/a.db", async () => file);
    else {
      await timed("readStore", async () => {
        await load("/a.db", () => get(`${engine}/a.db`));
        await load("/a.db.journal", () => get(`${engine}/a.db.journal`));
      });
    }
    run("INFO USEDATABASE 1");
    await timed("open", async () => run("YXSETDATABASE /a.db"));
    out.heapOpen = heap();
    if (phase === "convert") {
      run("YXEDITTVDDATABASE 7 -1 1 1\n7,7\nDONE");
      await timed("fullSave", async () => run("YXCOMPACTDATABASE"));
      out.size = m.FS.stat("/a.db").size;
      await timed("fullStore", () => save(true));
    } else {
      let i = 0;
      const once = async () => {
        run(`YXEDITTVDDATABASE 7 -1 ${i} ${++i}\n7,7\n7,8\nDONE`);
        const t = performance.now();
        run("YXSAVEDATABASE");
        const u = performance.now();
        await save(false);
        return [u - t, performance.now() - u];
      };
      const all = [];
      for (let k = 0; k < 9; k++) all.push(await once());
      const med = (j) => Math.round(all.map((x) => x[j]).sort((a, b) => a - b)[4] * 10) / 10;
      out.save = med(0);
      out.saveStore = med(1);
      const t = performance.now();
      for (let k = 0; k < 200; k++) run("YXQUERYDATABASEALL\n7,7\nDONE");
      out.query = Math.round((performance.now() - t) / 2) / 100;
    }
    out.heapEnd = heap();
  } catch (e) {
    out.error = String(e?.message ?? e);
  }
  postMessage(out);
};
