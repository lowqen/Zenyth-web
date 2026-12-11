/**
 * B1h(RenjuNet 기보 채점) 공용 정의 — 계획(`plan.ts`) · 채점(`worker.ts` · `run.ts`) · ISA 검사(`isa-check.ts`)가 같이 쓴다.
 * docs/봇-대국-설계.md §5 · §8.
 *
 * 채점 한 국면(수 번호 i, 그 국면에서 사람이 둔 수 = moves[i]):
 *   q   1차 훑기(노드 QUICK_NODES, 후보 2) — 승패 수순이 보이거나 |ev| ≥ DECIDED_EV 또는 즉답이면 본 채점을 건너뛴다
 *   f   본 채점(노드 N, 후보 NBEST) — 다 끝난 반복의 후보만
 *   ch  둔 수를 둔 국면(노드 N, 후보 1) — 둔 수가 f 의 후보 밖일 때, 그리고 보정 표본(CAL)
 *   s   측정 잡음 표본(노드 2N) · dp 깊은 잣대 표본(노드 4N) · o 옛 배포판(0.43.01, 노드 N)
 * 표본 여부는 (판 id, 수 번호)의 해시로 정한다 — 이어 돌려도, 서버가 바뀌어도 같은 국면이 같은 표본에 든다.
 *
 * 결과 파일에는 판 id · 수 번호 · 엔진 후보와 값만 담는다. 사람이 둔 수순은 담지 않는다(원본 rif 와 PC 에서 합친다).
 */
import { BOT_ENGINE } from "../../src/core/bots/engine-port";
import { EV_SCALE } from "../../src/core/bots/values";

export const PLAN_VERSION = 1;

export interface B1hParams {
  nodes: number;
  nbest: number;
  quickNodes: number;
  /** |ev| 가 이 이상이면 «결판난 국면»(승률 99%, ln 99 × EV_SCALE). */
  decidedEv: number;
  /** 첫 다섯 수(개시 협상)는 빼고 이 수 번호부터. */
  minPly: number;
  /** 둔 뒤 국면이 기보 전체에서 이만큼 이상 나오면 «북 수»로 보고 뺀다. */
  bookMin: number;
  bookMaxPly: number;
  /** 표본 비율. */
  sigmaRate: number;
  deepRate: number;
  oldRate: number;
  calRate: number;
  /** 봇과 같은 엔진 설정(1 스레드 · 해시 16MB · 깊이 225 · caution 3 · VCT 스레드 0). */
  engine: typeof BOT_ENGINE;
}

export const DEFAULT_PARAMS: B1hParams = {
  nodes: 200_000,
  nbest: 6,
  quickNodes: 10_000,
  decidedEv: Math.round(Math.log(99) * EV_SCALE),
  minPly: 5,
  bookMin: 30,
  bookMaxPly: 20,
  sigmaRate: 0.05,
  deepRate: 0.02,
  oldRate: 0.05,
  calRate: 0.05,
  engine: BOT_ENGINE,
};

/** 계획 — 판 id 와 첫 채점 수 번호뿐(파생 값). */
export interface B1hPlan {
  version: number;
  rif: { file: string; date: string; sha256: string };
  created: string;
  params: B1hParams;
  games: number;
  positions: number;
  chunks: { id: number; games: [number, number][] }[];
}

/** 탐색 하나의 결과. 칸은 보드 인덱스(y × 15 + x), 값은 둘 차례 쪽. */
export interface SearchRec {
  /** 다 끝난 반복의 후보: [칸, ev, mate]. mate 0 은 엔진의 `-M0`(둘 수가 없어 이미 짐)이다 — 부호는 `mateSign`. */
  c: [number, number | null, number | null][];
  /** 그 반복의 깊이(없으면 0) · 엔진이 센 노드 · 엔진의 최종 수(-1 없음). */
  d: number;
  n: number;
  b: number;
  /** 즉답(탐색 없이 좌표만) — 5 · 막아야만 하는 수. */
  t?: 1;
}

export interface PosRec {
  i: number;
  q: SearchRec;
  f?: SearchRec;
  ch?: SearchRec;
  s?: SearchRec;
  dp?: SearchRec;
  o?: SearchRec;
}

export interface GameRec {
  g: number;
  v: number;
  p: PosRec[];
}

/** 32비트 섞기(murmur3 fmix) — 표본 정하기와 판 순서 섞기. */
export function mix32(a: number, b = 0): number {
  let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca6b)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** (판, 수 번호, 표본 종류) → [0, 1). 종류마다 독립. */
export const sampleU = (game: number, ply: number, salt: number): number =>
  mix32(mix32(game, ply), salt) / 4294967296;

export const SALT = { sigma: 1, deep: 2, old: 3, cal: 4, order: 5 } as const;

/** 1차 훑기만으로 «결판남 · 즉답»이면 true — 본 채점을 건너뛴다. */
export function decidedByQuick(q: SearchRec, p: B1hParams): boolean {
  if (q.t) return true;
  const top = q.c[0];
  if (!top) return true;
  if (top[2] !== null) return true;
  return top[1] !== null && Math.abs(top[1]) >= p.decidedEv;
}

/** cgroup 할당량(vCPU) — Vast 컨테이너는 `nproc` 에 호스트 코어가 다 보일 수 있다. 모르면 null. */
export async function cgroupCpus(): Promise<number | null> {
  const { readFile } = await import("node:fs/promises");
  try {
    const [q, per] = (await readFile("/sys/fs/cgroup/cpu.max", "utf8")).trim().split(/\s+/);
    if (q && q !== "max") return Math.floor(Number(q) / Number(per));
  } catch {
    /* cgroup v1 */
  }
  try {
    const q = Number((await readFile("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", "utf8")).trim());
    const per = Number((await readFile("/sys/fs/cgroup/cpu/cpu.cfs_period_us", "utf8")).trim());
    if (q > 0 && per > 0) return Math.floor(q / per);
  } catch {
    /* 없음 */
  }
  return null;
}
