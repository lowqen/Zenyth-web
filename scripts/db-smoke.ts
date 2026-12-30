/**
 * DB 스모크 — 진짜 엔진에 yixindb 를 붙이고 쓰고 저장하고, **새로고침 뒤 다시 읽는다**(W8 검수).
 *
 *   pnpm build && pnpm exec tsx scripts/db-smoke.ts
 *
 * 단위 시험(`yixindb.test.ts` · `dbChannel`)은 엔진의 답을 우리가 만든다. 여기서는 엔진이 실제로
 * 답하는지가 답이다 — FS 를 내보낸 엔진(w8)인가, `info usedatabase 1` 이 메모리 FS 의 파일을
 * 여는가, 고친 기록이 `DATABASE ONE` 으로 돌아오는가, 저장한 바이트가 IndexedDB 를 거쳐 새 엔진에
 * 다시 붙는가.
 */
import type { Page } from "playwright";
import { DIST } from "./serve-dist.ts";
import { hasEngine } from "./isolation.ts";
import { readFileSync } from "node:fs";
import { createReport, openSmoke } from "./smoke-harness.ts";

if (!hasEngine(DIST)) {
  console.log("엔진 산출물이 없어 건너뜁니다 (dist/engine/).");
  process.exit(0);
}

const report = createReport("DB 스모크");
const { fail, ok } = report;

interface DbView {
  status: string;
  message: string | null;
  stored: { size: number; savedAt: number } | null;
  active: { id: string; title: string } | null;
  moves: number | null;
  cells: { x: number; y: number; tag: string; text: string }[];
  comment: string | null;
  entry: { label: string | null; value: number; depth: number } | null;
  log: string[];
}
const dbView = (page: Page) => page.evaluate("window.__rapfiDb()") as Promise<DbView>;

async function until<T>(
  page: Page,
  what: string,
  read: () => Promise<T>,
  pass: (v: T) => boolean,
  ms = 60_000,
) {
  const t0 = Date.now();
  let last: T | undefined;
  while (Date.now() - t0 < ms) {
    last = await read();
    if (pass(last)) return last;
    await page.waitForTimeout(250);
  }
  throw new Error(`${what}: 시간 초과 — 마지막 값 ${JSON.stringify(last)}`);
}

/**
 * 「엔진 시작」을 **찾고 누르기를 페이지 안에서 한 번에.** 이 버튼은 엔진이 꺼져 있을 때만 있고
 * 자동 기동이 시작되는 순간 사라진다 — `count()` 와 `click()` 을 Playwright 왕복 둘로 나누면 그
 * 틈에 사라져 `click()` 이 없는 버튼을 30초 기다린다(예전 대국 스모크의 「지금 두기」와 같은 꼴).
 */
const PRESS_START = `(() => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "엔진 시작");
  if (!b || b.disabled) return false;
  b.click();
  return true;
})()`;

/** IndexedDB 에 든 첫 DB 파일의 앞 4바이트. */
const STORED_MAGIC = `(async () => {
  for (const { name } of await indexedDB.databases()) {
    const d = await new Promise((r, j) => { const q = indexedDB.open(name); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
    try {
      if (![...d.objectStoreNames].includes("dbfiles")) continue;
      const rows = await new Promise((r, j) => { const q = d.transaction("dbfiles").objectStore("dbfiles").getAll(); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
      const f = rows.find((x) => x.name.startsWith("lib/") && !x.name.endsWith(".journal"));
      return f ? await f.data.slice(0, 4).text() : null;
    } finally { d.close(); }
  }
  return null;
})()`;

/** 화면의 DB 안내 — 내보내기가 실패하면 까닭이 여기 뜬다. */
const dbNotice = (page: Page) =>
  page
    .locator('[data-k="db-notice"]')
    .innerText({ timeout: 1_000 })
    .catch(() => "(안내 없음)");

/**
 * 버튼을 누르고 내려받기를 기다린다. 내려받기가 오지 않으면(내보내기가 오류로 끝났다) 60초
 * 「Timeout」 한 줄 대신 화면이 말한 까닭을 붙여 실패한다.
 */
async function download(page: Page, button: string) {
  const [d] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }).catch(async (e: unknown) => {
      const why = e instanceof Error ? e.message.split("\n")[0] : String(e);
      throw new Error(
        `「${button}」 내려받기가 오지 않았습니다 — 화면 안내: ${await dbNotice(page)} (${why})`,
      );
    }),
    page.locator(".database button", { hasText: button }).click(),
  ]);
  return readFileSync((await d.path())!);
}

async function startEngineAndAttach(page: Page) {
  await page.evaluate(PRESS_START);
  await until(
    page,
    "엔진 기동",
    () => page.evaluate("window.__rapfiEngine().status") as Promise<string>,
    (s) => s === "ready",
    120_000,
  );
  await until(
    page,
    "DB 붙이기",
    () => dbView(page),
    (v) => v.status === "on" || v.status === "error",
    60_000,
  ).then((v) => {
    if (v.status !== "on") throw new Error(`DB 를 붙이지 못했습니다: ${v.message}`);
  });
}

/** DB 화면 판의 (x, y) 를 누른다 — 15×15, 여백 0.75칸. */
async function tapDbBoard(page: Page, x: number, y: number) {
  const view = await page.locator(".database .board__view").boundingBox();
  if (!view) throw new Error("DB 화면에 판이 없습니다");
  const step = view.width / 15.5;
  await page.mouse.click(view.x + step * (0.75 + x), view.y + step * (0.75 + y));
  await page.waitForTimeout(150);
}

const { base: BASE, browser, close } = await openSmoke();
const context = await browser.newContext({
  // 화면 문구를 한국어로 고정한다 — 앱은 브라우저 언어가 한국어가 아니면 영어로 뜬다(W10).
  locale: "ko-KR",
  viewport: { width: 1280, height: 1400 },
  acceptDownloads: true,
});
const page = await context.newPage();
const pageErrors: string[] = [];
page.on("pageerror", (e) => pageErrors.push("[pageerror] " + (e.stack ?? String(e))));
page.on("console", (m) => {
  if (m.type() === "error") pageErrors.push("[console] " + m.text());
});

try {
  // h8 i9 j10 — 흑 차례가 아닌 백 차례 국면.
  await page.goto(`${BASE}/library/edit?p=h8i9j10`);
  await page.locator(".database").waitFor({ timeout: 15_000 });

  console.log("1. 엔진을 띄우고 DB 를 켠다");
  await page.getByRole("switch", { name: "DB 사용" }).click();
  await startEngineAndAttach(page);
  ok("엔진이 DB 를 붙였다(`DATABASE ONE` 왕복)");
  const v0 = await until(
    page,
    "국면 읽기",
    () => dbView(page),
    (v) => v.moves === 3,
  );
  ok(`지금 판(3수)을 읽었다 — 자식 ${v0.cells.length}개`);

  console.log("2. 기록 · 주석 · 칸 글자를 쓴다");
  await page.getByRole("radio", { name: "W 승" }).click();
  const valueField = page.getByLabel("값", { exact: true });
  await valueField.fill("123");
  await valueField.press("Enter");
  await page.locator(".database button", { hasText: "셋 다 적기" }).click();
  const v1 = await until(
    page,
    "기록 고치기",
    () => dbView(page),
    (v) => v.entry?.label === "w" && v.entry.value === 123,
  );
  ok(
    `기록이 엔진에서 돌아왔다 — 라벨 ${v1.entry?.label}, 값 ${v1.entry?.value}, 깊이 ${v1.entry?.depth}`,
  );

  const note = '스모크 주석 "따옴표"\n둘째 줄';
  await page.locator(".db__comment textarea").fill(note);
  await page.locator(".database button", { hasText: "주석 적기" }).click();
  await until(
    page,
    "주석",
    () => dbView(page),
    (v) => v.comment === note,
  );
  ok("여러 줄 · 따옴표 주석이 그대로 돌아왔다");

  await tapDbBoard(page, 10, 10); // K5 근처 빈 칸
  await page.locator(".db__label").fill("AB");
  await page.locator(".database button", { hasText: "칸 글자 적기" }).click();
  await until(
    page,
    "칸 글자",
    () => dbView(page),
    (v) => v.cells.some((c) => c.text === "AB"),
  );
  ok("칸 글자가 자식 칸으로 돌아왔다");

  console.log("3. 저장 → 새로고침 → 새 엔진에 다시 붙는다");
  await page.locator(".database button", { hasText: "지금 저장" }).click();
  const saved = await until(
    page,
    "저장",
    () => dbView(page),
    (v) => (v.stored?.size ?? 0) > 0,
  );
  ok(`IndexedDB 에 ${saved.stored!.size} 바이트`);

  await page.goto(`${BASE}/library/edit?p=h8i9j10`);
  await page.locator(".database").waitFor({ timeout: 15_000 });
  await startEngineAndAttach(page);
  const v2 = await until(
    page,
    "다시 읽기",
    () => dbView(page),
    (v) => v.moves === 3 && v.comment !== null,
  );
  if (v2.entry?.label !== "w") fail(`새로고침 뒤 기록이 없다: ${JSON.stringify(v2.entry)}`);
  else ok("새로고침 뒤에도 기록이 남았다");
  if (v2.comment !== note) fail(`새로고침 뒤 주석이 다르다: ${JSON.stringify(v2.comment)}`);
  else ok("새로고침 뒤에도 주석이 남았다");
  if (!v2.cells.some((c) => c.text === "AB")) fail("새로고침 뒤 칸 글자가 없다");
  else ok("새로고침 뒤에도 칸 글자가 남았다");

  console.log("4. 내보내기");
  // 엔진은 `Wrote …` 를 CSV 파일을 닫기 전에 알린다 — 앱이 장벽 질의로 기다린 뒤 읽어야 머리줄부터
  // 다 있다(dbStore.exportCsv). 예전에는 느린 기계에서 0바이트를 받았다.
  const csvText = (await download(page, "CSV 내보내기")).toString("utf8");
  if (!csvText.startsWith("index,key,label,"))
    fail(`CSV 머리줄이 없다(${csvText.length} 바이트): ${JSON.stringify(csvText.slice(0, 60))}`);
  else
    ok(
      `CSV ${csvText.length} 바이트 — 첫 줄 ${JSON.stringify(csvText.split("\n")[0]!.slice(0, 80))}`,
    );
  // 앱 안의 파일은 ZDB, 내려받는 파일은 다른 프로그램이 읽는 yixindb(LZ4 프레임)다.
  const db = await download(page, ".db 내려받기");
  if (db.length < 4 || db.readUInt32LE(0) !== 0x184d2204) fail(".db 가 yixindb 가 아니다");
  else ok(`.db ${db.length} 바이트(yixindb)`);
  const magic = await page.evaluate(STORED_MAGIC);
  if (magic !== "ZDB1") fail(`저장된 파일이 ZDB 가 아니다: ${String(magic)}`);
  else ok("앱 안의 파일은 ZDB");

  // 보드 화면(/board)에서도 DB 의 기록이 보여야 한다 — 국면 카드의 주석, 판의 칸 글자,
  // 그리고 자식 값으로 읽은 국면 값이 평가 바에(엔진이 이 국면을 읽고 있지 않을 때).
  console.log("5. 보드 화면 — 주석 · 칸 글자 · 평가 바");
  await page.locator(".rail__link", { hasText: "보드" }).click();
  await page.locator(".boardscreen").waitFor({ timeout: 15_000 });
  await until(
    page,
    "보드 국면 카드의 DB 주석",
    () =>
      page
        .locator('[data-k="db-comment"]')
        .innerText()
        .catch(() => ""),
    (t) => t === note,
    20_000,
  );
  ok("국면 카드에 DB 주석이 떴다");
  const boardTags = await until(
    page,
    "보드 판의 DB 칸 글자",
    () => page.evaluate("window.__rapfiBoard()") as Promise<{ tags: { label: string }[] }>,
    (b) => b.tags.some((t) => t.label === "AB"),
    20_000,
  );
  ok(`보드 판에 DB 칩 ${boardTags.tags.length}개(칸 글자 AB 포함)`);
  // h8 i9 로 무르면 j10 이 자식이 되고, 거기 적은 W 기록이 이 국면의 값이 된다.
  await page.getByRole("button", { name: "한 수 뒤로" }).click();
  const meterText = await until(
    page,
    "평가 바의 DB 값",
    () =>
      page.getByRole("meter", { name: "평가 바" }).getAttribute("aria-valuetext") as Promise<
        string | null
      >,
    (t) => (t ?? "").includes("DB 기록"),
    20_000,
  );
  ok(`평가 바가 DB 값을 그린다 — «${meterText}»`);

  // 라이브러리(L2) — 워커가 저장된 파일의 통계를 세고, 새 DB 로 바꿔 붙였다가 다시 돌아온다(dbStore.switchTo).
  console.log("6. 라이브러리 — 통계 · 새 DB 로 바꾸기 · 돌아오기");
  await page.locator(".rail__link", { hasText: "라이브러리" }).click();
  const mine = page.locator(".libgrid__item", { hasText: "내 DB" });
  await mine.waitFor({ timeout: 15_000 });
  const sub = await until(
    page,
    "라이브러리 통계(워커)",
    () =>
      mine
        .locator(".libgrid__sub")
        .innerText()
        .catch(() => ""),
    (t) => t.includes("국면"),
    30_000,
  );
  ok(`«내 DB» 카드가 워커가 센 통계를 보인다 — «${sub}»`);
  await page.locator('[data-k="library-new"]').click();
  await page
    .locator('[data-k="library-detail"]', { hasText: "새 DB" })
    .waitFor({ timeout: 10_000 });
  await page.locator('[data-k="library-open"]').click();
  await page.locator(".boardscreen").waitFor({ timeout: 15_000 });
  await until(
    page,
    "새 DB 로 바꿔 붙기",
    () => dbView(page),
    (v) => v.status === "on" && v.active?.title === "새 DB",
    20_000,
  );
  ok("새 DB 로 바꿔 붙었다");
  await page.locator(".rail__link", { hasText: "라이브러리" }).click();
  await mine.locator(".libgrid__card").click();
  await page
    .locator('[data-k="library-detail"]', { hasText: "내 DB" })
    .waitFor({ timeout: 10_000 });
  await page.locator('[data-k="library-open"]').click();
  await page.locator(".boardscreen").waitFor({ timeout: 15_000 });
  await until(
    page,
    "«내 DB» 로 돌아오기",
    () => dbView(page),
    (v) => v.status === "on" && v.active?.title === "내 DB",
    20_000,
  );
  ok("«내 DB» 로 돌아와 다시 붙었다");
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
  try {
    console.error(JSON.stringify(await dbView(page), null, 1));
    const lines = (await page.evaluate("window.__rapfiConsole()")) as string[];
    console.error(lines.slice(-40).join("\n"));
  } catch {
    /* 페이지가 없다 */
  }
} finally {
  await close();
}

const relevant = pageErrors.filter((e) => !/favicon/.test(e));
if (relevant.length) fail(`페이지 오류 ${relevant.length}건:\n${relevant.join("\n")}`);
report.summary();
