/**
 * 스모크 하네스 — 서버 · 브라우저 · 보고를 한 벌로.
 *
 * 예전에는 스모크마다 포트 · 실패 보고 · 서버와 브라우저 띄우기 · 페이지 오류 모으기를 따로 베껴 두어, 보고 모양이
 * 저마다 달랐고(«스모크 실패: …» · «  ✗ …» · 개수만 세기) 포트 기본값이 겹쳐 로컬에서 나란히 돌리면 부딪혔다.
 *
 *   const r = createReport("정석 스모크");
 *   const { base: BASE, browser, close } = await openSmoke({ overrides: CURRICULUM_FIXTURE });
 *   try { … r.check(…) … } catch (e) { r.crash(e) } finally { await close() }
 *   r.summary();
 *
 * 포트는 `SMOKE_PORT` 가 없으면 운영체제가 빈 것을 고른다(0). `SMOKE_BASE_URL` 은 `remote: true` 인 스모크만 받는다
 * (배포된 사이트를 바로 본다 — 서버를 띄우지 않는다).
 */
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { watchBrowser } from "./csp-watch.ts";
import { serveDist } from "./serve-dist.ts";

/** `SMOKE_BASE_URL`(끝의 / 없이) — 주면 배포된 사이트를 본다. `remote: true` 인 스모크만 쓴다. */
export const REMOTE_BASE = process.env.SMOKE_BASE_URL?.replace(/\/$/, "") ?? "";

export interface Report {
  /** 실패를 남긴다 — 스모크는 끝까지 돌고, 종료 코드는 1 이 된다. */
  fail(message: string): void;
  ok(message: string): void;
  check(cond: boolean, good: string, bad: string): void;
  /** 잡지 못한 예외를 실패로 남긴다(첫 줄만 — Playwright 호출 기록은 길다). */
  crash(e: unknown): string;
  readonly failures: readonly string[];
  /** 끝에 한 줄: «통과» 또는 «실패 N건». */
  summary(): void;
}

export function createReport(name: string): Report {
  const failures: string[] = [];
  const r: Report = {
    failures,
    fail(m) {
      console.error(`  ✗ ${m}`);
      failures.push(m);
      process.exitCode = 1;
    },
    ok(m) {
      console.log(`  ✓ ${m}`);
    },
    check(cond, good, bad) {
      if (cond) r.ok(good);
      else r.fail(bad);
    },
    crash(e) {
      const first = e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e);
      r.fail(first);
      return first;
    },
    summary() {
      if (failures.length) console.error(`\n${name} 실패 ${failures.length}건`);
      else console.log(`\n${name} 통과`);
    },
  };
  return r;
}

export interface Smoke {
  /** `http://localhost:<포트>` 또는 `SMOKE_BASE_URL`(끝의 / 없이). */
  base: string;
  /** 원격(배포 사이트)을 보는 중인가. */
  remote: boolean;
  /** CSP 감시가 붙은 브라우저(`csp-watch.ts`). */
  browser: Browser;
  close(): Promise<void>;
}

/** `dist/` 를 띄우고(원격이 아니면) 브라우저를 연다. 끝에 `close()` 한다. */
export async function openSmoke(
  opts: {
    overrides?: Readonly<Record<string, string>>;
    /** `SMOKE_BASE_URL` 을 받는다. */
    remote?: boolean;
    /** CSP 감시를 붙인다(기본). 골든 하네스는 화면만 본다. */
    watch?: boolean;
  } = {},
): Promise<Smoke> {
  const remoteUrl = opts.remote ? REMOTE_BASE : "";
  const server = remoteUrl
    ? null
    : await serveDist(Number(process.env.SMOKE_PORT ?? 0), opts.overrides);
  const base = remoteUrl || `http://localhost:${(server!.address() as AddressInfo).port}`;
  const launched = await chromium.launch();
  const browser = opts.watch === false ? launched : watchBrowser(launched);
  return {
    base,
    remote: remoteUrl !== "",
    browser,
    async close() {
      await browser.close();
      if (server) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}

/** 페이지의 잡히지 않은 오류를 모은다(돌려받은 배열에 쌓인다). */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

/**
 * 화면이 자리를 잡을 때까지 — 글꼴, 세그먼트의 선택 알약(useSlidingPill 의 data-pill="ready"), 돌고 있는
 * CSS 애니메이션 · 전환, 그리고 두 프레임. 색 · 배치를 재거나 화면을 찍기 전에 부른다.
 */
export async function settle(page: Page): Promise<void> {
  // 페이지 안에서 도는 함수라 이름 붙은 함수를 만들지 않는다 — tsx(esbuild)가 `__name(…)` 으로 감싸 브라우저에서
  // ReferenceError 가 난다.
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 60; i++) {
      const pending = document.querySelectorAll('.pilltrack:not([data-pill="ready"])');
      const unplaced = Array.from(pending).some((el) =>
        el.querySelector(
          ':scope > [aria-selected="true"], :scope > [aria-checked="true"], :scope > [aria-current="page"]',
        ),
      );
      // 무한 반복(스피너 등)은 끝나지 않으니 세지 않는다.
      const running = document
        .getAnimations()
        .some((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity);
      if (!unplaced && !running) break;
      await new Promise((r) => requestAnimationFrame(r));
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}
