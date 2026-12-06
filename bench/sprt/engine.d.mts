/** `engine.mjs` 의 타입 — TS 스크립트(`scripts/joseki-facts.ts`)가 같은 엔진 프로세스 래퍼를 쓴다. */
export class EngineError extends Error {
  kind: "timeout" | "crash" | "protocol" | "spawn";
  constructor(kind: "timeout" | "crash" | "protocol" | "spawn", message: string);
}

export const LIVE: Set<Engine>;

export interface EngineSpec {
  name: string;
  cmd: string;
  args?: string[];
  cwd?: string;
  init?: string[];
  startTimeoutMs?: number;
  tailSize?: number;
  log?: (line: string) => void;
}

export class Engine {
  constructor(spec: EngineSpec);
  readonly name: string;
  readonly alive: boolean;
  about: string | null;
  exited: Promise<unknown> | null;
  start(opts?: {
    boardSize?: number;
    rule?: number;
    info?: string[];
    warmup?: boolean;
  }): Promise<this>;
  waitFor(match: (line: string) => boolean, timeoutMs: number, what: string): Promise<string>;
  send(text: string, drainTimeoutMs?: number): Promise<void>;
  newGame(timeoutMs?: number): Promise<void>;
  tap(fn: (line: string) => void): () => boolean;
  /** ZSYNC 핸드셰이크 — 다시 보낸 횟수를 돌려준다. */
  sync(opts?: { resendMs?: number; timeoutMs?: number }): Promise<number>;
  forbidden(moves: [number, number][], timeoutMs?: number): Promise<[number, number][]>;
  stop(graceMs?: number): Promise<void>;
  lastLines(n?: number): string[];
}
