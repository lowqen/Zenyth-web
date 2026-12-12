/**
 * 대국 스모크 — 진짜 엔진으로 **봇과 실제로 둔다**(B3 «봇과 대국» 검수, 예전 W4 대국 스모크의 자리).
 *
 *   pnpm build && pnpm exec tsx scripts/game-smoke.ts
 *   SMOKE_BASE_URL=https://… pnpm exec tsx scripts/game-smoke.ts   # 배포본 검사
 *
 * `engine-smoke.ts` 가 「분석이 흐른다」를 보는 데 비해 이쪽은 **봇 대국**을 본다: 봇이 답하는가, 힌트 ·
 * 무르기가 도는가, 기권이 판을 닫고 기록을 남기는가, 첫 수 이후 교환 · 타라구치-10 개시가 끝까지 도는가, 새로고침이
 * 판을 잇고 걷은 도전 판이 기권으로 남는가, 대국을 마친 뒤 보드 분석이 대국의 찌꺼기 없이 도는가.
 *
 * 왜 단위 시험으로 안 되는가 — `play.test.ts` 는 엔진의 답을 **우리가** 만든다(가짜 포트). 그러면 「우리가
 * 상상한 엔진」만 검증된다. 여기서는 엔진 워커 · 자물쇠(`owner: "bot"`) · 봇 전용 질의가 실제로 맞물리는지가 답이다.
 *
 * 2026-12-12 보드의 [대국] 탭(사람 대 엔진, 최대 세기 · 착수 시간 · 「지금 두기」)을 봇 대국으로 옮기며 그 탭의
 * 검사(무제한 대기 · 착수 시간 직접 입력 · 탭 격리)는 걷었다. Rapfi 가 `yxswap2step*` · `yxsoosorvstep*` 를
 * 모른다는 옛 발견(W4)은 `docs/engineering-notes.md` §5 에 남아 있다.
 */
import { chromium, type Page } from "playwright";
import { DIST, serveDist } from "./serve-dist.ts";
import { ISOLATE, expectedVariant, hasEngine } from "./isolation.ts";
import { watchBrowser } from "./csp-watch.ts";

const PORT = Number(process.env.SMOKE_PORT ?? 4182);

const REMOTE = process.env.SMOKE_BASE_URL?.replace(/\/$/, "") ?? "";
const BASE = REMOTE || `http://localhost:${PORT}`;

if (!REMOTE && !hasEngine(DIST)) {
  console.log("엔진 산출물이 없어 건너뜁니다 (dist/engine/).");
  process.exit(0);
}
if (REMOTE) console.log(`원격 검사: ${REMOTE}`);

const failures: string[] = [];
const fail = (m: string) => {
  console.error(`  ✗ ${m}`);
  failures.push(m);
  process.exitCode = 1;
};
const ok = (m: string) => console.log(`  ✓ ${m}`);

// ── 실패했을 때 «어디서 무엇을» ──────────────────────────────────────

/** 지금 도는 단계(「1. 자유 렌주」 …). */
let step = "기동";
/** 마지막으로 한 손짓 — 무엇을 기다리다 멈췄는지. */
let lastAction = "";

function section(title: string) {
  step = title.trim();
  console.log(title);
}

/** Playwright 오류에서 «무엇을 기다렸나»(콜 로그의 `waiting for …`)를 꺼낸다. */
function waitedFor(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : String(e);
  const m = /waiting for (.+)/.exec(msg);
  return m ? m[1]!.trim() : null;
}

/** `what` 을 하는 손짓 — 시간이 다 되면 무엇을 얼마나 기다렸는지 말하는 오류로 바꾼다. */
async function act<T>(what: string, fn: () => Promise<T>): Promise<T> {
  lastAction = what;
  try {
    return await fn();
  } catch (e) {
    const first = e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e);
    const target = waitedFor(e);
    throw new Error(`${what} — ${first}${target ? ` (기다린 대상: ${target})` : ""}`, { cause: e });
  }
}

/**
 * 정지 뒤 엔진이 «대기»로 돌아오기까지. 멀티 엔진이 정지에 5초 안에 답하지 않으면 앱이 단일 엔진으로 다시
 * 띄운다(`recoverToSingle`) — 느린 2코어에서 재기동만 ~15초다. 여기서는 «돌아오는가»만 본다.
 */
const STOP_SETTLE_MS = 60_000;
/** 봇 한 수 — 사람처럼 쉬는 시간(수 초)과 노드 상한 탐색을 합쳐도 넉넉히. */
const BOT_MS = 90_000;

const waitSel = (selector: string, what: string, timeout: number) =>
  act(`${what} 대기(${timeout}ms)`, () => page.locator(selector).first().waitFor({ timeout }));

/**
 * 화면의 BEST 를 읽고 **같은 순간에** 툴바의 ⏸(엔진 멈춤)를 누른다 — 페이지 안에서 한 번에. 둘로 나누면 그 사이에
 * 새 스냅샷이 와서 BEST 가 바뀐다(deploy 37334478792).
 */
const STOP_AND_READ_BEST = `(() => {
  const bestEl = document.querySelector('[data-k="summary-best"]');
  const best = bestEl ? bestEl.textContent.trim() : "";
  const stop = document.querySelector('button[aria-label="엔진 멈춤"]');
  if (!stop) throw new Error("툴바의 「엔진 멈춤」 버튼이 없습니다");
  stop.click();
  return best;
})()`;

const server = REMOTE ? null : await serveDist(PORT);
const browser = watchBrowser(await chromium.launch());
// 화면 문구를 한국어로 고정한다 — 앱은 브라우저 언어가 한국어가 아니면 영어로 뜬다(W10).
const page: Page = await browser.newPage({
  viewport: { width: 1440, height: 1000 },
  locale: "ko-KR",
});
const pageErrors: string[] = [];
page.on("pageerror", (e) => pageErrors.push("[pageerror] " + (e.stack ?? String(e))));
page.on("console", (m) => {
  if (m.type() === "error") pageErrors.push("[console] " + m.text());
});

// ── 화면 사이를 오가는 손 ────────────────────────────────────────────

type Screen = "board" | "play";

async function goto(screen: Screen) {
  const marker = screen === "board" ? ".boardscreen" : ".playscreen";
  if (await page.locator(marker).count()) return;
  const href = screen === "board" ? "/board" : "/play";
  await act(`레일 «${href}» 누르기`, () =>
    page.locator(`.rail__link[href="${href}"]`).click({ timeout: 15_000 }),
  );
  await waitSel(marker, `${href} 화면`, 10_000);
  await page.locator(".board__view").waitFor({ timeout: 5_000 });
  await page.waitForTimeout(150);
}

// ── 판을 다루는 손 ───────────────────────────────────────────────────

/** 보드는 15×15 에 여백 0.75칸이라 한 변이 15.5 step 이다. */
const STEP_DIV = 15.5;

/**
 * 보드 좌표 (x, y) 를 누른다. y 는 화면에서 아래로 자란다(뒤집히는 것은 사람이 읽는 표기뿐). 누르기 전에 그 점이
 * 정말 판인지 본다 — 스크롤 뒤 윗줄이 고정 상단 바 밑에 깔려 상단 바가 클릭을 받은 적이 있다.
 */
async function tap(x: number, y: number) {
  const board = page.locator(".board__view");
  for (let attempt = 0; attempt < 3; attempt++) {
    const view = await board.boundingBox();
    if (!view) throw new Error("판이 화면에 없습니다");
    const s = view.width / STEP_DIV;
    const px = view.x + s * (0.75 + x);
    const py = view.y + s * (0.75 + y);
    const onBoard = (await page.evaluate(
      `(() => { var e = document.elementFromPoint(${px}, ${py});
                return !!e && !!e.closest(".board__view"); })()`,
    )) as boolean;
    if (onBoard) {
      lastAction = `판 (${x},${y}) 누르기`;
      await page.mouse.click(px, py);
      await page.waitForTimeout(150);
      return;
    }
    await page.evaluate(
      `(() => { var c = document.querySelector(".shell__content"); if (!c) return;
                var r = c.getBoundingClientRect();
                c.scrollBy(0, ${py} - (r.top + r.height / 2)); })()`,
    );
    await page.waitForTimeout(100);
  }
  throw new Error(`판의 (${x},${y}) 가 다른 요소에 가려져 누를 수 없습니다`);
}

/** 판의 돌 수 — 캔버스의 aria-label 이 말한다(보드 · 봇 대국 모두). */
const stoneCount = async (): Promise<number> => {
  const aria = (await page.locator("canvas[role=img]").first().getAttribute("aria-label")) ?? "";
  return Number(/돌 (\d+)개/.exec(aria)?.[1] ?? -1);
};

/** 돌 수가 `n` 이 될 때까지. */
async function waitStones(n: number, timeoutMs = BOT_MS, why = "") {
  lastAction = `돌 ${n}개 대기(${timeoutMs}ms) ${why}`;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await stoneCount()) === n) return Date.now() - t0;
    await page.waitForTimeout(200);
  }
  throw new Error(`돌 ${n}개를 기다렸으나 ${await stoneCount()}개 ${why}`);
}

/** 봇 대국의 저장(localStorage) — 수순 · 협상 상태를 화면 글이 아니라 값으로 읽는다. */
interface SavedPlay {
  game: {
    moves: { x: number; y: number }[];
    humanBlack: boolean;
    botId: string;
    t10: { decided: number; option: 1 | 2 | null; offers: { x: number; y: number }[] } | null;
    result: { winner: "black" | "white" | null; end: string } | null;
    swaps: unknown[];
  } | null;
}
const saved = async (): Promise<SavedPlay> =>
  (await page.evaluate(
    `JSON.parse(localStorage.getItem("zenyth.play.v1") ?? '{"game":null}')`,
  )) as SavedPlay;

/** 봇 대국 기록(IndexedDB `botGames`)의 끝 — 넣은 차례대로. */
const botGameEnds = async (): Promise<string[]> =>
  (await page.evaluate(`(async () => {
    const open = indexedDB.open("rapfiweb");
    const d = await new Promise((ok, no) => { open.onsuccess = () => ok(open.result); open.onerror = () => no(open.error); });
    if (!d.objectStoreNames.contains("botGames")) return [];
    const tx = d.transaction("botGames", "readonly");
    const req = tx.objectStore("botGames").getAll();
    return await new Promise((ok) => { req.onsuccess = () => ok(req.result.map((r) => r.end)); });
  })()`)) as string[];

/** 지금 떠 있는 봇 대국의 물음(swap · t10choice · t10offer · t10pick). 없으면 null. */
async function askKind(): Promise<string | null> {
  const el = page.locator('[data-k="play-ask"]');
  return (await el.count()) ? el.first().getAttribute("data-ask") : null;
}

/** 이름으로 단추를 누른다(봇 대국 화면 · 보드 어디든). */
async function click(name: string) {
  const btn = page.getByRole("button", { name, exact: true });
  await act(`「${name}」 버튼 누르기`, () => btn.first().click({ timeout: 20_000 }));
  await page.waitForTimeout(150);
}

/** 고르기 패널의 한 칸(라디오)을 누른다 — `group` 은 라디오 묶음의 이름. */
async function choose(group: string, name: string) {
  const r = page.getByRole("radiogroup", { name: group }).getByRole("radio", { name, exact: true });
  await act(`«${group}» 에서 「${name}」 고르기`, () => r.click({ timeout: 10_000 }));
}

/** 봇 대국 고르기 → [플레이]. 다른 작업이 엔진을 쥐고 있으면 패널이 «멈추고 시작»을 내민다. */
async function startGame(opts: {
  rule: string;
  color?: string;
  opening?: string;
  first?: string;
  mode: string;
}) {
  await goto("play");
  await waitSel('[data-k="play-setup"]', "고르기 패널", 10_000);
  await choose("규칙", opts.rule);
  if (opts.color) await choose("내 색", opts.color);
  if (opts.opening) await choose("개시", opts.opening);
  if (opts.first) await choose("처음 흑을 쥘 쪽", opts.first);
  await choose("모드", opts.mode);
  await act("[플레이] 누르기", () =>
    page.locator('[data-k="play-start"]').click({ timeout: 10_000 }),
  );
  await waitSel('[data-k="play-game"]', "대국 시작", 10_000);
}

/** 대국을 그만둔다 — 다음 판을 고르기 위해(도전 모드에서 협상 뒤 내 수가 둘 이상이면 기권으로 남는다). */
async function quit() {
  if (!(await page.locator('[data-k="play-game"]').count())) return;
  if (await page.locator('[data-k="play-result"]').count()) {
    await click("다른 봇 고르기");
    return;
  }
  await click("그만두기");
  await page
    .locator(".panel--notice")
    .getByRole("button", { name: "그만두기", exact: true })
    .click();
  await waitSel('[data-k="play-setup"]', "그만둔 뒤 고르기 패널", 10_000);
}

/**
 * 보드에서 분석을 켜고 `ms` 동안 읽힌 뒤 **정지로** 끈다. 분석은 무제한이 기본이라 스스로 «대기»로 돌아오지 않는다 —
 * 그 사이 저절로 멈췄다면 그것이 회귀다. 정지는 그 순간의 최선수를 둔다(기본) — 둔 수가 누르기 직전의 BEST 인지
 * 보고, 그 한 수를 물러 판을 되돌린다. 둔 수를 돌려준다.
 */
async function runAnalysis(ms: number): Promise<string> {
  await goto("board");
  const before = await stoneCount();
  await click("엔진 분석");
  await waitSel('.panel__badge[data-status="searching"]', "분석 시작(배지 searching)", 20_000);
  await page.waitForTimeout(ms);
  const still = await page.locator(".panel__badge").first().getAttribute("data-status");
  if (still !== "searching") fail(`무제한 분석이 ${ms}ms 안에 저절로 멈췄습니다 (${still})`);
  lastAction = "「엔진 멈춤」 누르기(최선수 읽기와 한 번에)";
  const best = (await page.evaluate(STOP_AND_READ_BEST)) as string;
  await waitSel(
    '.panel__badge[data-status="ready"]',
    "정지 뒤 엔진 대기(배지 ready)",
    STOP_SETTLE_MS,
  );
  await page.waitForTimeout(150);
  const placed = (await page.locator("dd[data-k=last]").innerText()).trim();
  if ((await stoneCount()) !== before + 1 || placed !== best)
    fail(
      `정지가 최선수(${best})를 두지 않았습니다 — 돌 ${before}→${await stoneCount()} · 마지막 ${placed}`,
    );
  await click("한 수 뒤로");
  if ((await stoneCount()) !== before)
    fail(`정지가 둔 수를 무르지 못했습니다 (${await stoneCount()})`);
  return placed;
}

/**
 * 분석 한 번이 건강했는가 — 조각마다 국면을 다시 세웠는가(YXBOARD ≥ YXNBEST), 어느 조각도 0ms 로 돌지 않았는가
 * (앞선 작업의 시간 예산이 남아 있으면 금세 0 이 된다 — 봇 대국은 노드로 끊지만 같은 엔진을 쓴다), 분석이 판을
 * 바꾸지 않았는가.
 */
async function analysisHealthy(label: string) {
  const before = await stoneCount();
  const placed = await runAnalysis(3_000);
  await page.waitForTimeout(300);
  const lines = (await page.evaluate(`window.__rapfiConsole()`)) as string[];
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i] === "> INFO timeout_match 0") {
      start = i;
      break;
    }
  }
  const win = start < 0 ? [] : lines.slice(start);
  const slices = win.filter((l) => l.startsWith("> YXNBEST")).length;
  const boards = win.filter((l) => l.startsWith("> YXBOARD")).length;
  const TIME = /MaxTime ([\d.]+)(ms|s|min|h)/;
  const zero = win.filter((l) => {
    const m = TIME.exec(l);
    return m !== null && m[2] === "ms" && Number(m[1]) < 50;
  });
  const after = await stoneCount();
  if (slices === 0) {
    fail(`${label}: 분석 명령을 찾지 못했습니다 (콘솔 ${lines.length}줄)`);
    console.error(
      lines
        .filter((l) => l.startsWith(">"))
        .slice(-25)
        .map((l) => `      ${l}`)
        .join("\n"),
    );
  } else if (boards < slices)
    fail(`${label}: 조각 ${slices}개에 국면은 ${boards}번 — 국면이 흘렀습니다`);
  else if (zero.length) fail(`${label}: ${zero.length}개 조각이 0ms 로 돌았습니다 — ${zero[0]}`);
  else if (after !== before)
    fail(`${label}: 분석 뒤 판이 돌아오지 않았습니다 (${before}→${after})`);
  else
    ok(
      `${label}: 조각 ${slices}개 · 조각마다 국면 재설정 · 0ms 조각 없음 · 정지 → 최선수 ${placed}`,
    );
}

/** 엔진 사고 — 멀티 엔진이 멈춰 단일로 다시 떴는가(`fallbackReason`)와 콘솔의 `!` 줄. */
async function engineIncidents(): Promise<string[]> {
  try {
    const lines = (await page.evaluate(`window.__rapfiConsole()`)) as string[];
    const e = (await page.evaluate(`window.__rapfiEngine()`)) as {
      variant: string;
      fallbackReason: string | null;
    };
    const out = lines.filter((l) => l.startsWith("!"));
    if (e.fallbackReason) out.push(`엔진 ${e.variant} — ${e.fallbackReason}`);
    return out;
  } catch {
    return [];
  }
}

async function dump(why: string, err?: unknown) {
  console.error(`\n──── 실패 지점: ${why} ────`);
  console.error(`단계: ${step}`);
  console.error(`마지막 손짓: ${lastAction || "(없음)"}`);
  const target = waitedFor(err);
  if (target) console.error(`기다리던 대상: ${target}`);
  try {
    const lines = (await page.evaluate(`window.__rapfiConsole()`)) as string[];
    console.error(`엔진 콘솔 (마지막 40줄):\n${lines.slice(-40).join("\n")}`);
    const incidents = await engineIncidents();
    if (incidents.length) console.error(`\n엔진 사고:\n${incidents.join("\n")}`);
  } catch {
    console.error("엔진 콘솔을 읽지 못했습니다.");
  }
  try {
    console.error(`\n떠 있는 물음: ${await askKind()}`);
    console.error(`돌 ${await stoneCount()}개`);
    const g = (await saved()).game;
    if (g)
      console.error(`봇 대국: ${g.botId} · 수 ${g.moves.length} · t10 ${JSON.stringify(g.t10)}`);
    const st = page.locator('[data-k="play-status"]');
    if (await st.count()) console.error(`대국 상태: ${await st.innerText()}`);
    const n = page.locator(".board-notice");
    console.error(`판 안내: ${(await n.count()) ? await n.innerText() : "(없음)"}`);
  } catch {
    /* 화면이 이미 무너졌으면 더 캘 것이 없다 */
  }
  if (pageErrors.length) console.error(`\n페이지 오류:\n${pageErrors.slice(-10).join("\n")}`);
  console.error("────────────────────────────\n");
}

/** 천원에서 가까운 빈칸부터 — `inZone` 이면 그 칸을 돌려준다(타라구치 영역 · 빈 판 자리 찾기). */
function nearest(
  moves: readonly { x: number; y: number }[],
  inZone: (x: number, y: number) => boolean,
): { x: number; y: number } {
  const taken = new Set(moves.map((m) => m.y * 15 + m.x));
  for (let r = 0; r < 8; r++)
    for (let y = 7 - r; y <= 7 + r; y++)
      for (let x = 7 - r; x <= 7 + r; x++) {
        if (Math.max(Math.abs(x - 7), Math.abs(y - 7)) !== r) continue;
        if (!taken.has(y * 15 + x) && inZone(x, y)) return { x, y };
      }
  throw new Error("둘 빈칸이 없습니다");
}
const zoneOk = (n: number) => (x: number, y: number) =>
  n > 5 || Math.max(Math.abs(x - 7), Math.abs(y - 7)) <= n - 1;

// ── 검수 ─────────────────────────────────────────────────────────────

try {
  const t0 = Date.now();
  await page.goto(`${BASE}/board`, { waitUntil: "domcontentloaded" });
  await waitSel('[data-k="engine-indicator"][data-status="ready"]', "엔진 자동 기동", 180_000);
  console.log(`엔진 자동 기동 ${Date.now() - t0}ms`);
  const engineInfo = (await page.evaluate(`window.__rapfiEngine()`)) as {
    variant: string;
    appliedThreads: number | null;
    fallbackReason: string | null;
  };
  const wantVariant = expectedVariant(DIST);
  console.log(
    `엔진 변형 ${engineInfo.variant} · 스레드 ${engineInfo.appliedThreads} · 격리 ${ISOLATE}\n`,
  );
  if (engineInfo.variant !== wantVariant)
    fail(
      `${wantVariant} 가 떠야 하는데 ${engineInfo.variant} 입니다 (${engineInfo.fallbackReason ?? ""})`,
    );

  // ── 1. 자유 렌주 — 봇이 답하는가 ──────────────────────────────────
  section("1. 자유 렌주 — 내가 흑, 친선");
  await startGame({ rule: "렌주", color: "흑", opening: "자유", mode: "친선" });
  if ((await page.locator('[data-k="bot-head"]').count()) !== 1)
    fail("대국 화면에 봇 머리(이름 · 말풍선)가 없습니다");
  await tap(7, 7);
  await waitStones(1, 5_000, "(사람이 놓은 첫 수)");
  const t1 = await waitStones(2, BOT_MS, "(봇의 첫 답)");
  ok(`사람 → 봇: 봇이 ${t1}ms 만에 답했다`);
  {
    const g = (await saved()).game;
    if (!g || g.moves.length !== 2)
      fail(`저장된 봇 대국 수순이 둘이 아닙니다: ${JSON.stringify(g?.moves)}`);
    else ok(`봇 ${g.botId} 의 답 ${JSON.stringify(g.moves[1])}`);
  }
  // 대국 동안 봇이 엔진을 쥐고 있다(owner "bot") — 보드 분석 정지 · 리뷰가 끼어들지 않게.
  {
    const e = (await page.evaluate(`window.__rapfiEngine()`)) as { owner?: string | null };
    if (e.owner !== "bot") fail(`대국 중 엔진 주인이 bot 이 아닙니다: ${e.owner}`);
    else ok("대국 중 엔진 자물쇠는 봇의 것");
  }
  {
    const g = (await saved()).game!;
    const next = nearest(g.moves, () => true);
    await tap(next.x, next.y);
    await waitStones(3, 5_000, "(사람의 둘째 수)");
    await waitStones(4, BOT_MS, "(봇의 둘째 답)");
    ok("두 번째 왕복도 정상");
  }

  // 힌트 — 친선은 세 번. 엔진이 최선수를 판에 표시하고 남은 수가 준다.
  await click("힌트 3");
  await act("힌트 뒤 「힌트 2」", () =>
    page.getByRole("button", { name: "힌트 2", exact: true }).waitFor({ timeout: BOT_MS }),
  );
  ok("힌트: 한 번 쓰고 둘 남았다");
  // 무르기 — 봇의 답과 내 수를 함께 물러 내 차례로.
  await click("무르기 3");
  await waitStones(2, 10_000, "(무르기 뒤)");
  ok("무르기: 두 수를 물러 내 차례");

  // 기권 — 판이 닫히고 결과 카드 · 기록.
  await click("기권");
  await page.locator(".panel--notice").getByRole("button", { name: "기권", exact: true }).click();
  await waitSel('[data-k="play-result"]', "기권 뒤 결과 카드", 10_000);
  {
    const g = (await saved()).game;
    if (g?.result?.end !== "resigned" || g.result.winner !== "white")
      fail(`기권 결과가 백 승이 아닙니다: ${JSON.stringify(g?.result)}`);
    else ok("기권: 백(봇) 승으로 닫혔다");
  }
  const rows = (await botGameEnds()).length;
  if (rows < 1) fail(`기권한 판이 봇 대국 기록(botGames)에 남지 않았습니다: ${rows}`);
  else ok(`봇 대국 기록 ${rows}판`);
  await quit();

  // ── 2. 대국 뒤 보드 분석 ─────────────────────────────────────────
  section("\n2. 대국 뒤 보드 분석 — 봇의 질의가 남긴 찌꺼기가 없는가");
  await goto("board");
  await click("새 판");
  await tap(7, 7);
  await analysisHealthy("봇 대국 뒤 분석");

  // ── 3. 첫 수 이후 교환 · 새로고침 복원 · 걷은 판 기권 ─────────────────
  section("\n3. 첫 수 이후 교환 — 내가 흑으로 천원, 봇이 교환을 정한다 · 새로고침 · 걷으면 기권");
  await startGame({ rule: "렌주", color: "흑", opening: "첫 수 교환", mode: "도전" });
  await tap(7, 7);
  await waitStones(1, 5_000, "(첫 수)");
  // 천원은 바꿀 만한 첫 수다(데스크톱 swapAfterFirstMove) — 봇이 흑을 가져가고 2수는 내(백) 차례다.
  await act("봇의 교환 결정", () =>
    page.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem("zenyth.play.v1") ?? "null")?.game?.swapFirstDone === true,
      undefined,
      { timeout: BOT_MS },
    ),
  );
  {
    const g = (await saved()).game!;
    if (g.humanBlack || g.swaps.length !== 1)
      fail(`첫 수 교환: 천원 뒤 봇이 바꾸지 않았습니다 (${JSON.stringify(g.swaps)})`);
    else ok("첫 수 교환: 천원 뒤 봇이 흑을 가져갔다");
  }
  for (let k = 0; k < 2; k++) {
    const g = (await saved()).game!;
    const c = nearest(g.moves, () => true);
    await tap(c.x, c.y);
    await waitStones(g.moves.length + 2, BOT_MS, `(내 ${k + 1}수와 봇의 답)`);
  }
  {
    // 새로고침은 판을 걷는 것이 아니다 — 같은 판이 그대로 잇는다.
    const before = (await saved()).game!;
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitSel('[data-k="play-game"]', "새로고침 뒤 대국", 20_000);
    const n = await stoneCount();
    if (n !== before.moves.length)
      fail(`새로고침 뒤 돌이 ${n}개입니다 (전 ${before.moves.length}개)`);
    else ok(`새로고침: 진행 중인 판(${n}수)이 그대로 이어진다`);
  }
  {
    // 도전 모드에서 협상 뒤 내 수를 둘 둔 판을 걷으면 기권으로 남는다.
    const ends = await botGameEnds();
    await click("그만두기");
    const warn = await page.locator(".panel--notice").first().innerText();
    if (!warn.includes("기권으로 기록")) fail(`그만두기 확인이 기권을 알리지 않습니다: ${warn}`);
    await page
      .locator(".panel--notice")
      .getByRole("button", { name: "그만두기", exact: true })
      .click();
    await waitSel('[data-k="play-setup"]', "그만둔 뒤 고르기 패널", 10_000);
    await page.waitForTimeout(500);
    const after = await botGameEnds();
    if (after.length !== ends.length + 1 || after.at(-1) !== "abandoned")
      fail(`걷은 도전 판이 기권으로 남지 않았습니다: ${JSON.stringify(after)}`);
    else ok("걷은 판: 도전 모드 · 내 수 둘 뒤 그만두기가 기권(abandoned)으로 남았다");
  }

  // ── 4. 타라구치-10 — 영역 · 교환을 지나 6수까지 ─────────────────────
  section("\n4. 타라구치-10 — 처음 흑은 나, 교환은 모두 거절, 4수 뒤엔 5수 두기");
  await startGame({ rule: "타라구치-10", first: "나", mode: "도전" });
  {
    const t4 = Date.now();
    let guard = 0;
    while (guard++ < 60) {
      const g = (await saved()).game;
      if (!g) throw new Error("타라구치 대국이 저장되지 않았습니다");
      if (g.moves.length >= 6 || g.result) break;
      const ask = await askKind();
      if (ask === "swap") await click("그대로");
      else if (ask === "t10choice") await click("5수 두기");
      else if (ask === "t10pick") {
        const o = g.t10!.offers[0]!;
        await tap(o.x, o.y);
      } else if (ask === "t10offer") throw new Error("5수 두기를 골랐는데 후보를 내라고 합니다");
      else {
        const before = g.moves.length;
        const thinking = await page.locator('[data-k="play-status"][data-thinking]').count();
        if (!thinking) {
          const c = nearest(g.moves, zoneOk(before + 1));
          await tap(c.x, c.y);
        }
        // 내 수였으면 곧 하나 늘고, 봇 차례였으면 봇을 기다린다.
        await page.waitForTimeout(thinking ? 800 : 300);
      }
      if (Date.now() - t4 > 6 * BOT_MS) throw new Error("타라구치 개시가 끝나지 않습니다");
    }
    const g = (await saved()).game!;
    if (g.moves.length < 6) fail(`타라구치: 6수에 닿지 못했습니다 (${g.moves.length}수)`);
    else {
      const bad = g.moves.slice(0, 5).findIndex((m, i) => !zoneOk(i + 1)(m.x, m.y));
      if (bad >= 0) fail(`타라구치: ${bad + 1}수 ${JSON.stringify(g.moves[bad])} 가 영역 밖입니다`);
      else
        ok(
          `타라구치: 1~5수 모두 영역 안 · 4수 뒤 선택 ${g.t10?.option} · 교환 ${g.swaps.length}번 · 6수부터 보통 대국 (${Date.now() - t4}ms)`,
        );
    }
  }
  await quit();

  for (const l of await engineIncidents()) console.log(`  ! 엔진 사고(복구됨): ${l}`);
  if (pageErrors.length)
    fail(`페이지 오류 ${pageErrors.length}건:\n  ${pageErrors.slice(0, 5).join("\n  ")}`);
} catch (e) {
  const first = e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e);
  await dump(first, e);
  fail(`[${step}] ${first}`);
} finally {
  await browser.close();
  server?.close();
}

if (failures.length) console.log(`\n대국 스모크 실패 ${failures.length}건`);
else console.log("\n대국 스모크 통과");
