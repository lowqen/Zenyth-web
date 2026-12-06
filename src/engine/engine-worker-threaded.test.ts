import { beforeAll, describe, expect, it } from "vitest";
import type { FromWorker, ToWorker } from "./engine-types";

/**
 * 워커의 **멀티 변형** 경로 — 진짜 워커 모듈을 **비동기** 가짜 엔진에 물린다.
 *
 * 멀티 변형에서 엔진은 제 pthread 에서 돌고 `sendCommand` 는 즉시 돌아온다. 답은
 * 나중에(엔진 스레드 → 워커) 온다. 가짜도 그렇게 군다: 모든 답을 타이머 뒤에 내고,
 * 탐색은 예산이 다 되거나 `YXSTOP` 이 오면 좌표 한 줄로 끝낸다.
 *
 * 확인하는 것(동시성 무결성):
 *   - 기동 핸드셰이크(START → OK) — 답이 없으면 `fatal`(클라이언트가 단일로 물러선다)
 *   - 탐색이 도는 동안 `YXSTOP` 말고는 **아무 명령도 나가지 않는다**
 *   - 정지·새 요청은 `YXSTOP` → 좌표를 기다린 뒤에야 다음 명령
 *   - 무제한 분석이 스스로 끝나면 되묻지 않고 정지까지 그대로 둔다
 *   - 시간제 착수는 비동기 좌표를 대국으로 올린다
 *   - 좌표 뒤 첫 명령은 동기화(ZSYNC) 답 뒤에 — 버려지면 다시 보내고 가장 최근 번호의 답만 인정
 */

type Handler = (ev: { data: ToWorker }) => void;
const g = globalThis as unknown as Record<string, unknown>;
const posted: FromWorker[] = [];
/** 엔진이 받은 명령(머리 줄)과, 그때 엔진이 탐색 중이었는가. */
const sent: { head: string; busy: boolean; at: number; dropped?: boolean }[] = [];
/** 가짜 엔진이 동기화에 답한 때와 번호. */
const echoes: { id: number; at: number }[] = [];
/** 가짜 엔진이 좌표 줄을 낸 시각들. */
const coordAt: number[] = [];

/** 가짜 엔진의 손잡이 — 시험마다 성질을 바꾼다. */
const fake = {
  /** START 에 답하지 않는다(멀티가 뜨지 못한 모양). */
  silent: false,
  /** 탐색이 스스로 끝나기까지(ms). 예산(timeout_turn)이 더 짧으면 그쪽. */
  searchMs: 10_000,
  running: false,
  turn: 1_000_000,
  out: (_l: string) => {},
  /** 다음 탐색 명령을 **삼킨다**(입력 경합으로 사라진 모양). */
  swallowNext: false,
  /** 좌표 뒤 이만큼(ms) 들어온 명령은 버린다 — Rapfi 가 `thinking` 을 끄기 전의 틈. */
  dropMs: 0,
  /** 다음 동기화들을 어떻게 다룰지(차례로 하나씩 씀): 숫자는 답의 지연(ms), "drop" 은 버림. 비면 3ms 에 답. */
  syncPlan: [] as (number | "drop")[],
  /** 동기화에 아예 답하지 않는다(그 답을 모르는 엔진). */
  noSync: false,
  timer: null as ReturnType<typeof setTimeout> | null,
  tick: null as ReturnType<typeof setInterval> | null,
};

const later = (f: () => void, ms = 3) => setTimeout(f, ms);

function finishSearch() {
  if (!fake.running) return;
  fake.running = false;
  if (fake.timer) clearTimeout(fake.timer);
  if (fake.tick) clearInterval(fake.tick);
  later(() => {
    fake.out("MESSAGE Speed 1000 | Depth 5-5 | Eval 0 | Node 1000 | Time 10ms");
    fake.out("7,8");
    coordAt.push(performance.now());
  });
}

function startSearch() {
  fake.running = true;
  let nodes = 0;
  fake.tick = setInterval(() => {
    nodes += 100;
    fake.out(`INFO TOTALNODES ${nodes}`);
  }, 20);
  fake.timer = setTimeout(finishSearch, Math.min(fake.searchMs, fake.turn));
}

beforeAll(async () => {
  g.self = g;
  g.postMessage = (m: FromWorker) => posted.push(m);
  g.importScripts = () => undefined;
  g.Rapfi = async (opts: { onReceiveStdout: (line: string) => void }) => {
    fake.out = (l) => opts.onReceiveStdout(l);
    return {
      sendCommand(data: string) {
        const head = data.split("\n")[0]!;
        const at = performance.now();
        if (at - (coordAt.at(-1) ?? -Infinity) < fake.dropMs) {
          sent.push({ head, busy: fake.running, at, dropped: true });
          return;
        }
        sent.push({ head, busy: fake.running, at });
        const z = /^INFO ZSYNC(\d+)$/.exec(head);
        if (z) {
          const plan = fake.syncPlan.shift() ?? 3;
          if (fake.noSync || plan === "drop") return;
          const id = Number(z[1]);
          later(() => {
            echoes.push({ id, at: performance.now() });
            fake.out(`MESSAGE Unknown Info Parameter: ZSYNC${id}`);
          }, plan);
          return;
        }
        if (head.startsWith("START") && !fake.silent) later(() => fake.out("OK"));
        if (head === "ABOUT") later(() => fake.out('name="Rapfi", version="mt-test"'));
        if (head === "yxshowinfo") later(() => fake.out("MESSAGE INFO MAX_THREAD_NUM 256"));
        const t = /^INFO timeout_turn (\d+)/.exec(head);
        if (t) fake.turn = Number(t[1]);
        if (head.startsWith("YXNBEST") || head === "BEGIN" || head === "BOARD") {
          if (fake.swallowNext) fake.swallowNext = false;
          else startSearch();
        }
        if (head === "YXSTOP") finishSearch();
      },
      terminate() {},
    };
  };
  await import("./engine-worker");
});

const send = (m: ToWorker) => (g.onmessage as Handler)({ data: m });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, timeoutMs = 3000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error("기다리다 시간이 다 됐습니다");
    await sleep(5);
  }
}
const of = <T extends FromWorker["type"]>(type: T) =>
  posted.filter((m): m is Extract<FromWorker, { type: T }> => m.type === type);
const done = (id: number) => of("searchDone").find((m) => m.id === id);
const boot = (handshakeMs = 2_000): ToWorker => ({
  type: "boot",
  engineBaseUrl: "/engine/",
  variant: "multi-simd128",
  sliceMs: 500,
  size: 15,
  handshakeMs,
});
const analyze = (id: number, totalMs = Infinity): ToWorker => ({
  type: "search",
  mode: "analyze",
  setup: [{ kind: "yxboard", stones: [] }],
  repeat: [{ kind: "yxnbest", n: 5 }],
  totalMs,
  id,
});
/** 이 시점 이후 탐색 중에 나간 명령 중 YXSTOP 이 아닌 것. */
const busyViolations = (from: number) =>
  sent.slice(from).filter((s) => s.busy && s.head !== "YXSTOP");

describe("엔진 워커 — 멀티 변형", () => {
  it("핸드셰이크(START → OK)가 없으면 fatal — 클라이언트가 단일로 물러설 신호", async () => {
    fake.silent = true;
    send(boot(150));
    await until(() => of("fatal").length > 0);
    expect(of("fatal")[0]!.message).toContain("핸드셰이크");
    expect(of("booted")).toHaveLength(0);
    fake.silent = false;
  });

  it("기동하면 threaded 와 엔진이 알린 상한을 올린다", async () => {
    send(boot());
    await until(() => of("booted").length > 0);
    expect(of("booted")[0]).toMatchObject({ threaded: true, maxThreads: 256 });
  });

  it("무제한 분석은 조각 없이 한 번 걸고, 정지하면 YXSTOP → 좌표 뒤에 끝난다", async () => {
    const from = sent.length;
    send(analyze(1));
    await sleep(300);
    expect(done(1)).toBeUndefined();
    const heads = sent.slice(from).map((s) => s.head);
    // 조각이 아니라 한 번: 사실상 끝나지 않는 예산 하나와 탐색 명령 하나.
    expect(heads.filter((h) => h.startsWith("YXNBEST"))).toHaveLength(1);
    expect(heads).toContain("INFO timeout_turn 1000000000");

    const t0 = Date.now();
    send({ type: "stop" });
    await until(() => done(1) !== undefined);
    expect(Date.now() - t0).toBeLessThan(200); // 조각 경계(500ms)를 기다리지 않는다
    expect(done(1)!.reason).toBe("stopped");
    expect(busyViolations(from)).toEqual([]);
  });

  it("새 요청은 도는 탐색을 YXSTOP 으로 세우고, 좌표가 온 뒤에야 제 명령을 낸다", async () => {
    const from = sent.length;
    send(analyze(2));
    await sleep(100);
    send(analyze(3)); // 국면이 바뀐 분석
    await until(() => done(2) !== undefined);
    expect(done(2)!.reason).toBe("stopped");
    await sleep(100);
    expect(done(3)).toBeUndefined(); // 3 은 돌고 있다
    // **탐색 중에 나간 명령은 YXSTOP 뿐** — 3 의 YXBOARD·YXNBEST 는 2 의 좌표 뒤다.
    expect(busyViolations(from)).toEqual([]);
    send({ type: "stop" });
    await until(() => done(3) !== undefined);
    expect(busyViolations(from)).toEqual([]);
  });

  it("무제한 분석이 스스로 끝나도(증명·즉답) 되묻지 않고 정지까지 둔다", async () => {
    fake.searchMs = 20;
    const from = sent.length;
    send(analyze(4));
    await sleep(400);
    expect(done(4)).toBeUndefined(); // 끝나지 않는다 — 분석의 끝은 사용자가 정한다
    expect(sent.slice(from).filter((s) => s.head.startsWith("YXNBEST"))).toHaveLength(1);
    send({ type: "stop" });
    await until(() => done(4) !== undefined);
    expect(done(4)!.reason).toBe("stopped");
    fake.searchMs = 10_000;
  });

  it("유한 분석은 예산으로 끝나고 timeout 이다", async () => {
    send(analyze(5, 150));
    await until(() => done(5) !== undefined);
    expect(done(5)!.reason).toBe("timeout");
  });

  it("시간제 착수는 비동기로 오는 좌표를 대국에 올린다", async () => {
    const before = of("bestMove").length;
    send({ type: "move", commands: [{ kind: "begin" }], turnMs: 120, matchMs: 0, id: 6 });
    await until(() => done(6) !== undefined);
    expect(done(6)!.reason).toBe("finished");
    expect(of("bestMove").length).toBe(before + 1);
  });

  it("시간제 착수 중 정지(지금 두기·무르기)는 YXSTOP 으로 곧 끝낸다", async () => {
    const from = sent.length;
    const before = of("bestMove").length;
    send({ type: "move", commands: [{ kind: "begin" }], turnMs: 60_000, matchMs: 0, id: 7 });
    await sleep(80);
    send({ type: "stop" });
    await until(() => done(7) !== undefined, 1000);
    expect(of("bestMove").length).toBe(before + 1);
    expect(sent.slice(from).map((s) => s.head)).toContain("YXSTOP");
  });

  it("탐색이 없을 때 온 설정 명령은 곧바로 엔진에 닿는다(스레드 수 변경 자리)", async () => {
    const from = sent.length;
    send({ type: "send", commands: [{ kind: "info", key: "thread_num", value: 3 }] });
    await until(() => sent.slice(from).some((s) => s.head === "INFO thread_num 3"));
    expect(sent.slice(from).find((s) => s.head === "INFO thread_num 3")!.busy).toBe(false);
  });

  it("탐색 중에 온 스레드 수 변경은 탐색이 **끝난 뒤**에 닿는다", async () => {
    const from = sent.length;
    send(analyze(8));
    await sleep(80);
    send({ type: "send", commands: [{ kind: "info", key: "thread_num", value: 2 }] });
    await until(() => sent.slice(from).some((s) => s.head === "INFO thread_num 2"));
    // 도는 분석은 그 명령에 자리를 내주며 멈췄고, 명령은 엔진이 놀 때 나갔다.
    expect(done(8)!.reason).toBe("stopped");
    expect(busyViolations(from)).toEqual([]);
  });
});

describe("엔진 워커 — 멀티 변형의 입력 경합 방지", () => {
  const isSync = (h: string) => h.startsWith("INFO ZSYNC");
  const syncId = (h: string) => Number(h.slice("INFO ZSYNC".length));
  /** 좌표 뒤 처음 나간(버려지지 않은) 동기화 아닌 명령. */
  async function firstAfterCoord() {
    const coord = coordAt.at(-1)!;
    const ok = (s: (typeof sent)[number]) => s.at > coord && !isSync(s.head) && !s.dropped;
    await until(() => sent.some(ok));
    return { coord, next: sent.find(ok)! };
  }

  it("좌표 뒤 첫 명령은 동기화 답 뒤에 낸다 — 고정 대기 없이", async () => {
    send(analyze(20));
    await sleep(60);
    send(analyze(21)); // 국면이 바뀌어 곧바로 다음 분석 — 사고가 나던 자리
    await until(() => done(20) !== undefined);
    const { coord, next } = await firstAfterCoord();
    const syncs = sent.filter((s) => s.at > coord && s.at <= next.at && isSync(s.head));
    expect(syncs.length).toBeGreaterThanOrEqual(1);
    const echo = echoes.find((e) => e.id === syncId(syncs.at(-1)!.head))!;
    expect(echo.at).toBeLessThanOrEqual(next.at);
    // 동기화 줄은 콘솔에 남기지 않는다.
    await sleep(150);
    const lines = of("console").flatMap((m) => m.lines);
    expect(lines.some((l) => l.includes("ZSYNC"))).toBe(false);
    send({ type: "stop" });
    await until(() => done(21) !== undefined);
  });

  it("버려지는 틈이 길어도(100ms — 예전 고정 50ms 의 두 배) 동기화를 다시 보내 명령을 잃지 않는다", async () => {
    fake.dropMs = 100;
    const from = sent.length;
    send(analyze(30));
    await sleep(60);
    send(analyze(31));
    await until(() => done(30) !== undefined);
    const { coord, next } = await firstAfterCoord();
    expect(next.at - coord).toBeGreaterThanOrEqual(100);
    const after = sent.slice(from);
    expect(after.filter((s) => s.dropped && isSync(s.head)).length).toBeGreaterThan(0);
    expect(after.filter((s) => s.dropped && !isSync(s.head))).toEqual([]);
    send({ type: "stop" });
    await until(() => done(31) !== undefined);
    fake.dropMs = 0;
  });

  it("다시 보낸 뒤에는 가장 최근 번호의 답만 인정한다 — 앞 번호의 늦은 답은 무시", async () => {
    send(analyze(40));
    await sleep(60);
    // 좌표 뒤 첫 동기화는 늦게(45ms, 30ms 에 다시 보낸 뒤) 답하고, 두 번째는 버려지고, 세 번째는 곧 답한다.
    fake.syncPlan = [45, "drop", 3];
    send(analyze(41));
    await until(() => done(40) !== undefined);
    const { coord, next } = await firstAfterCoord();
    const ids = sent
      .filter((s) => s.at > coord && s.at <= next.at && isSync(s.head))
      .map((s) => syncId(s.head));
    expect(ids).toHaveLength(3);
    const stale = echoes.find((e) => e.id === ids[0])!;
    const latest = echoes.find((e) => e.id === ids[2])!;
    expect(stale.at).toBeLessThan(latest.at); // 앞 번호의 답이 먼저 왔지만
    expect(next.at).toBeGreaterThanOrEqual(latest.at); // 다음 명령은 마지막 번호의 답 뒤
    send({ type: "stop" });
    await until(() => done(41) !== undefined);
  });

  it("동기화에 끝내 답하지 않는 엔진이면 고정 대기로 물러서고 탐색은 이어 간다", async () => {
    send(analyze(50));
    await sleep(60);
    fake.noSync = true;
    send(analyze(51));
    await until(() => done(50) !== undefined);
    const coord = coordAt.at(-1)!;
    await until(() => sent.some((s) => s.head.startsWith("YXNBEST") && s.at > coord), 6_000);
    await sleep(150);
    const lines = of("console").flatMap((m) => m.lines);
    expect(lines.some((l) => l.includes("고정 대기로 물러섭니다"))).toBe(true);
    send({ type: "stop" });
    await until(() => done(51) !== undefined);
    fake.noSync = false;
  }, 10_000);

  it("탐색 명령이 삼켜져 한 줄도 오지 않으면 fatal — 클라이언트가 단일로 다시 띄운다", async () => {
    const fatals = of("fatal").length;
    fake.swallowNext = true;
    send(analyze(22));
    await until(() => of("fatal").length > fatals, 8_000);
    expect(of("fatal").at(-1)!.message).toContain("입력 경합");
  }, 10_000);
});
