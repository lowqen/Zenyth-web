/**
 * 시험의 기다림 도우미. 실제 타이머로 돈다(가짜 시계를 쓰는 시험은 `vi.useFakeTimers` 를 직접 쓴다).
 */

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 짧게 한 번 쉰다 — 가짜 워커의 기동 답(5ms)과 스토어의 다음 마이크로태스크가 지나가게. */
export const tick = (ms = 20) => sleep(ms);

/** `cond` 가 참이 될 때까지 `stepMs` 마다 본다. `timeoutMs` 를 넘기면 던진다. */
export async function until(cond: () => boolean, timeoutMs = 3000, stepMs = 5): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error("기다리다 시간이 다 됐습니다");
    await sleep(stepMs);
  }
}
