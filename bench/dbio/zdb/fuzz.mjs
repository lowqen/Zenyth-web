// 정답 표(Map)와 나란히 무작위로 고치고 · 지우고 · 저장하고 · 접고 · 다시 열어 늘 같은지 본다.
//   node fuzz.mjs <zdb.wasm> [씨앗 수=30] [첫 씨앗=1]
import { loadZdb } from "./load.mjs";

const [, , wasm, seeds = "30", first = "1"] = process.argv;
const fail = (s, why) => {
  throw new Error(`씨앗 ${s}: ${why}`);
};
function parse(b) {
  const m = new Map();
  let p = 4;
  for (let i = b.readUInt32LE(0); i > 0; i--) {
    const kl = b.readUInt16LE(p);
    const k = b.subarray(p + 2, p + 2 + kl);
    p += 2 + kl;
    const rl = b.readUInt16LE(p);
    if (k[1]) {
      if (m.has(k.toString("hex"))) throw new Error("내보낸 키가 겹쳐요");
      m.set(k.toString("hex"), b.toString("hex", p + 2, p + 2 + rl));
    }
    p += 2 + rl;
  }
  if (p !== b.length) throw new Error("내보낸 길이가 달라요");
  return m;
}
const write = (m) => {
  const a = [Buffer.alloc(4)];
  a[0].writeUInt32LE(m.size);
  for (const [k, r] of m)
    for (const h of [k, r]) {
      const b = Buffer.from(h, "hex");
      const l = Buffer.alloc(2);
      l.writeUInt16LE(b.length);
      a.push(l, b);
    }
  return Buffer.concat(a);
};
const same = (a, b) => a.size === b.size && [...a].every(([k, r]) => b.get(k) === r);
let ops = 0;
for (let s = +first; s < +first + +seeds; s++) {
  let x = (s * 2654435761) >>> 0 || 1;
  const R = (n) => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) % n;
  };
  const tx = [
    (a, b) => [a, b],
    (a, b, m) => [b, m - a],
    (a, b, m) => [m - a, m - b],
    (a, b, m) => [m - b, a],
    (a, b, m) => [a, m - b],
    (a, b, m) => [m - a, b],
    (a, b) => [b, a],
    (a, b, m) => [m - b, m - a],
  ];
  const key = (rule, w, moves) => {
    // 엔진과 같은 정규화: 흑 · 백을 저마다 늘어놓은 바이트가 가장 작은 대칭
    let best = null;
    for (const f of tx) {
      const c = [[], []];
      moves.forEach(([a, b], i) => c[i & 1].push(f(a, b, w - 1)));
      const k = Buffer.from([
        rule,
        w,
        w,
        ...c.flatMap((l) => l.sort((p, q) => p[0] - q[0] || p[1] - q[1]).flat()),
      ]);
      if (!best || Buffer.compare(k, best) < 0) best = k;
    }
    return best;
  };
  const model = new Map();
  const lines = [];
  const z = await loadZdb(wasm);
  z.e.emptyDb();
  let file = (z.e.file(), z.out());
  let journal = Buffer.alloc(0);
  const randomKey = () => {
    const c = R(40);
    if (c === 0) return Buffer.from([2, 15, 15, R(15), R(15), 0xff, 0xff]); // 패스
    if (c === 1) return Buffer.from([R(3), 20, 20, R(20), R(20), R(20), R(20)]); // 16줄 넘는 판
    if (c === 2) return Buffer.from([0x22, 15, 15, 1, 0, R(15), R(15)]); // V2 확장 키
    let line = lines.length && R(5) ? lines[R(lines.length)] : null;
    if (!line) line = { rule: R(3), w: R(4) ? 15 : [3, 5, 13, 16][R(4)], mv: [] };
    line = { ...line, mv: line.mv.slice(0, R(line.mv.length + 1) + 3) };
    for (let i = 0; i < 1 + R(3); i++) {
      const p = [R(line.w), R(line.w)];
      if (!line.mv.some((q) => q[0] === p[0] && q[1] === p[1])) line.mv.push(p);
    }
    lines.push(line);
    return key(line.rule, line.w, line.mv);
  };
  const randomRec = () => {
    const c = R(20);
    if (c === 0) return Buffer.alloc(0);
    const label = c < 8 ? 119 : c < 15 ? 108 : [255, 0, 100, 33, 120][R(5)];
    const b = Buffer.alloc(5);
    b[0] = label;
    if (R(4)) {
      b.writeInt16LE(R(3) ? (label === 119 ? -1 : 1) * (30000 - R(60)) : R(65536) - 32768, 1);
      b.writeInt16LE(R(9) ? R(160) : R(65536) - 32768, 3);
    }
    return R(6) ? b : Buffer.concat([b, Buffer.from("글".repeat(1 + R(R(20) ? 9 : 9000)))]);
  };
  const check = (why) => {
    if (z.e.size() !== model.size) fail(s, `${why}: 크기 ${z.e.size()} ≠ ${model.size}`);
    if (!z.exportDb().length) fail(s, `${why}: 훑은 수가 달라요`);
    if (!same(parse(z.exportDb()), model)) fail(s, `${why}: 내용이 달라요`);
  };
  const save = () => {
    const b = z.batch();
    z.e.committed();
    journal = Buffer.concat([journal, b]);
  };
  for (let step = 0; step < 24; step++) {
    const n = 1 + R(120);
    const delRate = R(5) === 0 ? 2 : 12;
    for (let i = 0; i < n; i++, ops++) {
      if (model.size && R(delRate) === 0) {
        const all = [...model.keys()];
        const k = all[R(all.length)];
        if (!z.del(Buffer.from(k, "hex"))) fail(s, "지우기 실패");
        model.delete(k);
        if (z.get(Buffer.from(k, "hex"))) fail(s, "지운 국면이 남아 있어요");
      } else {
        const k = randomKey();
        const r = randomRec();
        if (!z.set(k, r)) fail(s, "쓰기 실패");
        model.set(k.toString("hex"), r.toString("hex"));
        if (z.get(k)?.toString("hex") !== r.toString("hex"))
          fail(s, "쓴 기록이 달라요 " + k.toString("hex"));
      }
    }
    const act = R(6);
    if (act < 2) check("고친 뒤");
    else if (act === 2) save();
    else if (act === 3) {
      save();
      const c = z.compact(R(2) ? 1 : 9);
      if (!c.length) fail(s, "접기 실패");
      z.e.adopt();
      ((file = c), (journal = Buffer.alloc(0)));
      check("접은 뒤");
    } else if (act === 4) {
      save();
      const torn = Buffer.concat([journal, Buffer.from([0x4a, 0x42, 0x4c, 0x4b, 9, 0, 0, 0, 1])]); // 찢긴 꼬리
      if (z.open(file, torn)) fail(s, "다시 열기 실패");
      if (journal.length && z.e.validJournal() !== journal.length) fail(s, "저널 길이가 달라요");
      check("다시 연 뒤");
    } else {
      save();
      const legacy = write(model);
      const c = z.import(legacy, 3);
      if (!c.length) fail(s, "옮기기 실패: " + z.error());
      if (z.open(c)) fail(s, "옮긴 파일을 못 열어요");
      ((file = c), (journal = Buffer.alloc(0)));
      check("옮긴 뒤");
    }
  }
  // 저널이 어디서 끊겨도 그 앞까지의 묶음은 살아야 한다
  save();
  for (let i = 0; i < 12 && journal.length > 16; i++) {
    const cut = 16 + R(journal.length - 16);
    if (z.open(file, journal.subarray(0, cut))) fail(s, "끊긴 저널을 못 열어요");
    if (z.e.validJournal() > cut) fail(s, "끊긴 저널 길이");
  }
  // 본 파일은 한 비트만 달라도, 어디서 잘려도 열리지 않아야 한다
  for (let i = 0; i < 20; i++) {
    const c = Buffer.from(i % 3 ? file : file.subarray(0, R(file.length)));
    if (i % 3) c[R(c.length)] ^= 1 << R(8);
    if (z.open(c) === 0) fail(s, "깨진 파일이 열렸어요");
  }
}
console.log(`통과: 씨앗 ${seeds}개, 고치기 ${ops}번`);
