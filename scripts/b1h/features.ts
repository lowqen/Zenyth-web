/**
 * B1h 국면 특징표 — `extract.ts` 가 쓰고 `depth-bias.ts` · `stats.ts` 가 읽는다. work/ 아래에만 둔다(git 에 올리지 않는다).
 * 열(column) 배열을 이어 붙인 이진 파일 하나(`features.bin`)와 머리말(`features.json`)이다.
 */
import { closeSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { B1hPlan } from "./common";

/** 값 없음. */
export const NONE = -32768;
export const NBEST = 6;

export const THREAT = { none: 0, four: 1, openThree: 2, splitThree: 3 } as const;
export const FLAG = {
  diagonal: 1,
  multi: 2,
  near: 4,
  openFour: 8,
  blockedMe: 16,
  neutral: 32,
  ownFive: 64,
  ownFour: 128,
} as const;

type Typed = Uint8Array | Int8Array | Int16Array | Int32Array | Float32Array;

/** 국면 열. 값(v · ch · q)은 모두 둘 차례 쪽의 `rawValue`(승패 수순은 ±(20000 − 10n)). */
export interface PosCols {
  game: Int32Array;
  ply: Uint8Array;
  /** 1차 훑기(1만 노드)의 최선 값. */
  q: Int16Array;
  /** 본 채점 후보 수(0 = 1차에서 결판난 국면) · 그 값 6칸 · 깊이. */
  nc: Uint8Array;
  v: Int16Array;
  depth: Uint8Array;
  /** 둔 수의 후보 번호(-1 = 후보 밖) · 둔 뒤 국면으로 잰 둔 수의 값(없으면 NONE). */
  pi: Int8Array;
  ch: Int16Array;
  threat: Uint8Array;
  flags: Uint8Array;
}

/** 판 열. 흑 · 백의 선수는 `disp_id` 에 붙인 번호다. */
export interface GameCols {
  id: Int32Array;
  rule: Int32Array;
  tournament: Int32Array;
  day: Int32Array;
  black: Int32Array;
  white: Int32Array;
  res: Uint8Array;
  len: Uint8Array;
  rb: Float32Array;
  sb: Float32Array;
  rw: Float32Array;
  sw: Float32Array;
  /** 한 수당 소비 시간(분, 흑백 합계 ÷ 수). 없으면 -1. */
  minPerMove: Float32Array;
}

export interface Features {
  rif: B1hPlan["rif"];
  params: B1hPlan["params"];
  engine: string;
  nPos: number;
  nGames: number;
  players: number;
  pos: PosCols;
  games: GameCols;
}

const CTOR = { Uint8Array, Int8Array, Int16Array, Int32Array, Float32Array };

export function writeFeatures(dir: string, f: Features): void {
  const head: { group: "pos" | "games"; name: string; type: string; n: number }[] = [];
  const fd = openSync(join(dir, "features.bin"), "w");
  for (const group of ["pos", "games"] as const)
    for (const [name, a] of Object.entries(f[group]) as [string, Typed][]) {
      head.push({ group, name, type: a.constructor.name, n: a.length });
      const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
      for (let at = 0; at < b.length;) at += writeSync(fd, b, at, b.length - at);
    }
  closeSync(fd);
  writeFileSync(
    join(dir, "features.json"),
    JSON.stringify({ ...f, pos: undefined, games: undefined, cols: head }, null, 1),
  );
}

export function readFeatures(dir: string): Features {
  const f = readGroups(dir, ["pos", "games"]);
  return f as Features;
}

/**
 * 판 열(`games`)만 읽는다. 국면 열(304만 국면 × 26바이트 ≈ 80MB)은 건너뛴다. 판의 레이팅만 쓰는 스크립트
 * (`t10-offers.ts`)가 쓴다.
 */
export function readGameFeatures(dir: string): Omit<Features, "pos"> {
  const f: Partial<Features> = readGroups(dir, ["games"]);
  delete f.pos;
  return f as Omit<Features, "pos">;
}

function readGroups(dir: string, want: readonly ("pos" | "games")[]) {
  const { cols, ...meta } = JSON.parse(readFileSync(join(dir, "features.json"), "utf8")) as Omit<
    Features,
    "pos" | "games"
  > & { cols: { group: "pos" | "games"; name: string; type: keyof typeof CTOR; n: number }[] };
  const fd = openSync(join(dir, "features.bin"), "r");
  const out = { pos: {}, games: {} } as Record<"pos" | "games", Record<string, Typed>>;
  let offset = 0;
  for (const c of cols) {
    const bytes = c.n * CTOR[c.type].BYTES_PER_ELEMENT;
    if (want.includes(c.group)) {
      const a = new CTOR[c.type](c.n);
      const b = Buffer.from(a.buffer);
      for (let at = 0; at < b.length;) {
        const k = readSync(fd, b, at, b.length - at, offset + at);
        if (k === 0) throw new Error("features.bin 이 잘렸어요");
        at += k;
      }
      out[c.group][c.name] = a;
    }
    offset += bytes;
  }
  closeSync(fd);
  return { ...meta, pos: out.pos as unknown as PosCols, games: out.games as unknown as GameCols };
}
