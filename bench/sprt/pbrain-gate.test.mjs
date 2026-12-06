/**
 * 명령 관문(pbrain-gate.mjs) 시험 — 가짜 시계로 돈다.
 *   node --test bench/sprt/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PbrainGate } from "./pbrain-gate.mjs";

/** 가짜 시계 — setTimer/clearTimer 를 주입하고 advance(ms) 로 흘린다 */
function clock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    pending: () => timers.size,
  };
}

function setup(opts = {}) {
  const c = clock();
  const sent = [];
  const fatal = [];
  const gate = new PbrainGate({
    send: (cmd) => sent.push(cmd),
    onFatal: (r) => fatal.push(r),
    setTimer: c.setTimer,
    clearTimer: c.clearTimer,
    ...opts,
  });
  const feed = (...lines) => lines.forEach((l) => gate.input(l));
  return { c, sent, fatal, gate, feed };
}

test("여러 줄 블록(BOARD … DONE)은 모아서 한 번에 넘긴다", () => {
  const { sent, feed } = setup();
  feed("INFO TIMEOUT_TURN 500", "BOARD", "7,7,1", "8,8,2");
  assert.deepEqual(sent, ["INFO TIMEOUT_TURN 500"]); // 블록은 아직
  feed("DONE");
  assert.deepEqual(sent, ["INFO TIMEOUT_TURN 500", "BOARD\n7,7,1\n8,8,2\nDONE"]);
});

test("탐색 중에는 줄 세우고, 좌표 뒤 동기화 답이 와야 순서대로 넘긴다", () => {
  const { c, sent, gate, feed } = setup();
  feed("BOARD", "7,7,1", "DONE");
  assert.equal(gate.state, "searching");
  feed("RESTART", "INFO TIMEOUT_TURN 500");
  assert.equal(sent.length, 1, "탐색 중 명령이 새면 안 된다");
  gate.output("MESSAGE Depth 10");
  assert.equal(gate.output("6,8"), true, "좌표는 러너에게 넘긴다");
  assert.equal(gate.state, "syncing");
  assert.deepEqual(sent.slice(1), ["INFO ZSYNCG1"]);
  c.advance(1000);
  assert.equal(
    sent.filter((x) => !x.startsWith("INFO ZSYNC")).length,
    1,
    "답 없이 넘기면 엔진이 버릴 수 있다",
  );
  const last = sent.at(-1);
  assert.equal(
    gate.output(`MESSAGE Unknown Info Parameter: ${last.slice(5)}`),
    false,
    "동기화 답은 숨긴다",
  );
  assert.deepEqual(sent.slice(-2), ["RESTART", "INFO TIMEOUT_TURN 500"]);
  assert.equal(gate.state, "idle");
});

test("다시 보낸 뒤에는 가장 최근 번호의 답만 인정한다 — 앞 번호의 늦은 답은 무시", () => {
  const { c, sent, gate, feed } = setup({ resendMs: 30 });
  feed("BOARD", "7,7,1", "DONE", "RESTART");
  gate.output("6,8");
  c.advance(30); // 첫 동기화가 버려졌다고 보고 다시 보냄
  assert.deepEqual(sent.slice(1), ["INFO ZSYNCG1", "INFO ZSYNCG2"]);
  gate.output("MESSAGE Unknown Info Parameter: ZSYNCG1");
  assert.equal(gate.state, "syncing", "앞 번호의 답으로 끝내면 안 된다");
  gate.output("MESSAGE Unknown Info Parameter: ZSYNCG2");
  assert.equal(gate.state, "idle");
  assert.equal(sent.at(-1), "RESTART");
});

test("러너 쪽(꼬리표 없는) 동기화 답은 숨기지 않고 넘긴다 — 관문 위의 Engine.sync 가 받게", () => {
  const { sent, gate, feed } = setup();
  feed("BOARD", "7,7,1", "DONE", "INFO ZSYNC1");
  gate.output("6,8");
  assert.equal(gate.output("MESSAGE Unknown Info Parameter: ZSYNC1"), true, "러너의 답");
  assert.equal(gate.state, "syncing", "러너의 답으로 관문이 끝나면 안 된다");
  assert.equal(gate.output("MESSAGE Unknown Info Parameter: ZSYNCG1"), false);
  assert.equal(sent.at(-1), "INFO ZSYNC1");
});

test("동기화 답이 끝내 없으면 onFatal — 매달리지 않는다", () => {
  const { c, fatal, gate, feed } = setup({ resendMs: 30, syncTimeoutMs: 300 });
  feed("BOARD", "7,7,1", "DONE");
  gate.output("6,8");
  c.advance(299);
  assert.equal(fatal.length, 0);
  c.advance(1);
  assert.equal(fatal.length, 1);
  assert.match(fatal[0], /ZSYNC/);
});

test("줄 선 명령 중 탐색이 있으면 거기서 다시 탐색 중 — 뒤의 명령은 다음 좌표까지 기다린다", () => {
  const { sent, gate, feed } = setup();
  const ack = () => gate.output(`MESSAGE Unknown Info Parameter: ZSYNCG${gate.syncId}`);
  feed("BOARD", "7,7,1", "DONE");
  feed("INFO TIME_LEFT 1000", "BOARD", "7,7,1", "8,8,2", "DONE", "INFO TIMEOUT_TURN 300");
  gate.output("6,8");
  ack();
  assert.deepEqual(sent.slice(2), ["INFO TIME_LEFT 1000", "BOARD\n7,7,1\n8,8,2\nDONE"]);
  assert.equal(gate.state, "searching");
  assert.deepEqual(gate.queue, ["INFO TIMEOUT_TURN 300"]);
  gate.output("9,9");
  ack();
  assert.equal(sent.at(-1), "INFO TIMEOUT_TURN 300");
});

test("탐색 중에도 정지(YXSTOP · STOP)와 END 는 곧바로 넘긴다", () => {
  const { sent, feed } = setup();
  feed("TURN 7,7");
  feed("YXSTOP");
  feed("STOP");
  feed("END");
  assert.deepEqual(sent, ["TURN 7,7", "YXSTOP", "STOP", "END"]);
});

test("탐색 명령 뒤 한 줄도 안 오면 정해진 시간에 onFatal — 매달리지 않는다", () => {
  const { c, fatal, feed } = setup({ firstLineMs: 5000 });
  feed("BOARD", "7,7,1", "DONE");
  c.advance(4999);
  assert.equal(fatal.length, 0);
  c.advance(1);
  assert.equal(fatal.length, 1);
  assert.match(fatal[0], /5000ms 동안 엔진 출력이 없음.*BOARD/);
});

test("출력이 오면 감시가 풀린다 — 긴 탐색(줄은 오는데 좌표가 늦음)은 죽이지 않는다", () => {
  const { c, fatal, gate, feed } = setup({ firstLineMs: 5000 });
  feed("BEGIN");
  c.advance(100);
  gate.output("MESSAGE Depth 1");
  c.advance(60_000);
  assert.equal(fatal.length, 0);
  assert.equal(gate.state, "searching");
});

test("탐색이 아닌 명령에서 오는 좌표 꼴 줄은 상태를 바꾸지 않는다", () => {
  const { sent, gate, feed } = setup();
  feed("INFO RULE 4");
  gate.output("7,7");
  feed("ABOUT");
  assert.deepEqual(sent, ["INFO RULE 4", "ABOUT"]);
  assert.equal(gate.state, "idle");
});

test("close 는 타이머를 모두 치우고 그 뒤 입력 · 출력을 무시한다", () => {
  const { c, sent, fatal, gate, feed } = setup();
  feed("BOARD", "7,7,1", "DONE", "RESTART");
  gate.output("6,8");
  gate.close();
  assert.equal(c.pending(), 0);
  c.advance(10_000);
  feed("ABOUT");
  assert.deepEqual(sent, ["BOARD\n7,7,1\nDONE", "INFO ZSYNCG1"]);
  assert.equal(fatal.length, 0);
});

/**
 * 관문이 막으려는 사고의 모형 — Rapfi 는 좌표를 찍은 뒤 `thinking` 이 꺼질 때까지 들어온 명령을 버린다(zsync.mjs).
 * 좌표 줄 뒤 `dropMs` 안에 들어온 명령은 사라지고, 그 밖의 동기화 명령에는 답한다.
 */
function droppingEngine(c, dropMs) {
  let movedAt = -Infinity;
  let now = 0;
  const got = [];
  let gate = null;
  return {
    attach: (g) => (gate = g),
    tick: (ms) => {
      for (let t = 0; t < ms; t++) {
        now += 1;
        c.advance(1);
      }
    },
    receive: (cmd) => {
      if (now - movedAt < dropMs) return; // 버려짐
      const m = /^INFO (ZSYNC[A-Z]*\d+)$/.exec(cmd);
      if (m) return void gate.output(`MESSAGE Unknown Info Parameter: ${m[1]}`);
      got.push(cmd);
    },
    move() {
      movedAt = now;
      gate.output("6,8");
    },
    got,
  };
}

test("모형: 버려지는 틈이 길어도(200ms — 예전 고정 50ms 의 네 배) 줄 선 명령이 모두 닿는다", () => {
  for (const dropMs of [0, 5, 200]) {
    const c = clock();
    const eng = droppingEngine(c, dropMs);
    const gate = new PbrainGate({
      send: (cmd) => eng.receive(cmd),
      onFatal: () => assert.fail("onFatal"),
      setTimer: c.setTimer,
      clearTimer: c.clearTimer,
    });
    eng.attach(gate);
    for (let game = 0; game < 20; game++) {
      gate.input("BOARD");
      gate.input("7,7,1");
      gate.input("DONE");
      eng.tick(300);
      gate.input("RESTART"); // 러너는 좌표를 받자마자 다음 판을 준비한다 — 탐색 중이라 줄 선다
      eng.move();
      eng.tick(dropMs + 100);
    }
    const restarts = eng.got.filter((x) => x === "RESTART").length;
    assert.equal(restarts, 20, `버려지는 틈 ${dropMs}ms 에서 RESTART ${restarts}/20`);
  }
});
