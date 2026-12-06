import { beforeAll, describe, expect, it } from "vitest";
import type { FromWorker, ToWorker } from "./engine-types";

/**
 * 멀티 변형의 예열 — 비동기 가짜 엔진. 예열도 탐색이라 멀티의 규칙을 그대로 지켜야 한다:
 *   - 좌표가 오기 전에는 다른 명령을 내지 않는다
 *   - 좌표 뒤 **동기화**(ZSYNC 답)를 받아야 다음 명령(해시 비우기)
 *   - 예열 명령이 삼켜지면(입력 경합) 기동 실패 — 클라이언트가 다음 변형으로 물러선다
 */

type Handler = (ev: { data: ToWorker }) => void;
const g = globalThis as unknown as Record<string, unknown>;
const posted: FromWorker[] = [];
const sent: { head: string; busy: boolean; at: number }[] = [];
const fake = { running: false, swallow: false, coordAt: 0, echoAt: 0, out: (_l: string) => {} };

beforeAll(async () => {
  g.self = g;
  g.postMessage = (m: FromWorker) => posted.push(m);
  g.importScripts = () => undefined;
  g.Rapfi = async (opts: { onReceiveStdout: (line: string) => void }) => {
    fake.out = (l) => opts.onReceiveStdout(l);
    return {
      sendCommand(data: string) {
        const head = data.split("\n")[0]!;
        sent.push({ head, busy: fake.running, at: performance.now() });
        if (head.startsWith("START")) setTimeout(() => fake.out("OK"), 3);
        if (head === "ABOUT") setTimeout(() => fake.out('name="Rapfi", version="mt"'), 3);
        const z = /^INFO ZSYNC(\d+)$/.exec(head);
        if (z)
          setTimeout(() => {
            fake.echoAt = performance.now();
            fake.out(`MESSAGE Unknown Info Parameter: ZSYNC${z[1]}`);
          }, 3);
        if (head.startsWith("YXNBEST")) {
          if (fake.swallow) return; // 입력 경합으로 사라진 탐색
          fake.running = true;
          setTimeout(() => fake.out("MESSAGE mix9svq nnue: load weight"), 5);
          setTimeout(() => {
            fake.out("INFO PV 0");
            fake.out("INFO DEPTH 7");
            fake.out("INFO PV DONE");
            fake.running = false;
            fake.coordAt = performance.now();
            fake.out("9,5");
          }, 60);
        }
      },
      terminate() {},
    };
  };
  await import("./engine-worker");
});

const send = (m: ToWorker) => (g.onmessage as Handler)({ data: m });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, timeoutMs = 8000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error("기다리다 시간이 다 됐습니다");
    await sleep(5);
  }
}
const of = <T extends FromWorker["type"]>(type: T) =>
  posted.filter((m): m is Extract<FromWorker, { type: T }> => m.type === type);
const boot: ToWorker = {
  type: "boot",
  engineBaseUrl: "/engine/",
  variant: "multi-simd128-relaxed",
  sliceMs: 500,
  size: 15,
  handshakeMs: 2000,
  warmupMs: 120,
  settings: [
    { kind: "info", key: "hash_size", value: 65536 },
    { kind: "info", key: "thread_num", value: 4 },
  ],
};

describe("멀티 변형의 예열", () => {
  it("좌표를 기다리고, 동기화 답 뒤에 해시를 비우고, 그다음에 「떴다」", async () => {
    send(boot);
    await until(() => of("booted").length > 0);
    const b = of("booted")[0]!;
    expect(b.threaded).toBe(true);
    expect(b.warmupMs).toBeGreaterThanOrEqual(60);
    expect(b.weights.source).toBe("glue"); // 공유 가중치 없이 띄웠다
    // 탐색 중에 나간 명령이 없다(YXSTOP 도 필요 없었다).
    expect(sent.filter((s) => s.busy)).toEqual([]);
    const clear = sent.find((s) => s.head === "YXHASHCLEAR")!;
    const sync = sent.find((s) => s.head.startsWith("INFO ZSYNC"))!;
    expect(sync.at).toBeGreaterThanOrEqual(fake.coordAt); // 좌표 뒤에 동기화
    expect(clear.at).toBeGreaterThanOrEqual(fake.echoAt); // 그 답 뒤에 해시 비우기
    expect(of("snapshot")).toHaveLength(0);
  });

  it("thread_num·hash_size 는 START 뒤·예열 탐색 전에 — 예열이 푼 가중치를 버리지 않게", () => {
    const heads = sent.map((s) => s.head);
    const start = heads.indexOf("START 15");
    const threads = heads.indexOf("INFO thread_num 4");
    const hash = heads.indexOf("INFO hash_size 65536");
    const warm = heads.indexOf("YXNBEST 1");
    expect(threads).toBeGreaterThan(start);
    expect(hash).toBeGreaterThan(start);
    expect(Math.max(threads, hash)).toBeLessThan(warm);
    // 엔진이 놀 때 나갔다 — 탐색과 입력을 다투지 않는다.
    expect(sent[threads]!.busy).toBe(false);
    expect(heads.filter((h) => h.startsWith("INFO thread_num"))).toHaveLength(1);
  });

  it("예열 탐색이 삼켜지면(입력 경합) 기동 실패 — 다음 변형으로 물러설 신호", async () => {
    posted.length = 0;
    fake.swallow = true;
    send(boot);
    await until(() => of("fatal").length > 0);
    expect(of("fatal")[0]!.message).toContain("예열");
    expect(of("booted")).toHaveLength(0);
  }, 12_000);
});
