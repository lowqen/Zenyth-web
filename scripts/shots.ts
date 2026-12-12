/**
 * 스크린샷 골든 — 빌드된 `dist/` 의 화면을 찍어 `shots/golden/` 과 픽셀로 대조한다.
 *
 *   pnpm build && pnpm exec tsx scripts/shots.ts            # verify(기본)
 *   pnpm exec tsx scripts/shots.ts record                   # shots/actual/ 에 쓰기만
 *   SHOTS_ONLY=board,settings pnpm exec tsx scripts/shots.ts # 일부 장면만
 *
 * 앱의 P0(Roborazzi 골든)과 같은 역할이다(docs/engineering-notes.md §8 Z0). 디자인을 단계마다 바꾸는
 * 동안 «이 단계가 바꾼 화면은 이것뿐»을 그림으로 보인다. 그래서 골든은 바꾸기 **전** 코드에서 기록한다.
 *
 * **골든은 CI 러너에서만 유효하다.** 글자 래스터는 OS · 글꼴 설치 · GPU 에 따라 다르다. 로컬 실행은
 * 장면이 뜨는지 보는 용도이고, 골든은 `screenshots.yml` 을 `mode=record` 로 돌린 아티팩트를 받아
 * 커밋한다.
 *
 * 흔들리지 않게: 엔진은 띄우지 않고(`?autoboot=0`), 커리큘럼은 고정 자료, 글꼴 로드를 기다리고,
 * 애니메이션 · 전환 · 캐럿을 끄고, 언어 · 시간대 · 배율을 고정한다. 장면마다 새 브라우저 문맥이라
 * IndexedDB · localStorage 는 늘 처음 온 사람의 것이다.
 */
import { chromium, type Browser, type Page } from "playwright";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { CURRICULUM_FIXTURE, serveDist } from "./serve-dist.ts";
import { SEEN_INTRO } from "./csp-watch.ts";
import { routeDrafts } from "./review-fixture.ts";

const PORT = Number(process.env.SMOKE_PORT ?? 4183);
const MODE = process.argv[2] === "record" ? "record" : "verify";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../shots");
const GOLDEN = join(ROOT, "golden");
const ACTUAL = join(ROOT, "actual");
const DIFF = join(ROOT, "diff");

/**
 * 화면 여덟과 설정 하위 화면 둘 — 라우트 표(`src/app/routes.tsx`)의 실물 화면(관리자 스튜디오는 뺀다) — 그리고 보드
 * «로그» 칸(엔진 탭이 옮겨 온 자리, 라이브러리 계획 U2). 옛 `/engine` 주소로 열면 그 칸이 펴진 보드다.
 */
interface Scene {
  name: string;
  path: string;
  lands?: string;
  /** 찍기 전에 화면을 펼친다. 이 장면은 시계 · `Math.random` 을 고정한다(만든 날짜 · «일식» 무늬가 흔들리지 않게). */
  prepare?: (page: Page) => Promise<void>;
}

/** 스튜디오 장면 — 관리자 표시를 심고 다시 열어 `ready` 를 기다린 뒤 `then`. */
function studio(ready: string, then?: (page: Page) => Promise<void>) {
  return async (page: Page) => {
    await page.evaluate(() => localStorage.setItem("rapfi.adminTools", "1"));
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(ready).waitFor({ timeout: 5_000 });
    if (then) await then(page);
  };
}

const SCENES: ReadonlyArray<Scene> = [
  { name: "board", path: "/board" },
  { name: "review", path: "/research/review" },
  { name: "explorer", path: "/research/explorer" },
  { name: "sequence", path: "/research/sequence" },
  { name: "ranking", path: "/research/ranking" },
  { name: "joseki", path: "/joseki" },
  // 정석 홈의 다른 두 보기와 코스 페이지(본문 | 옆 칸) — 고정 커리큘럼(scripts/fixtures)의 예시 코스.
  { name: "joseki-atlas", path: "/joseki?view=openings&opening=D4" },
  { name: "joseki-all", path: "/joseki?view=all" },
  { name: "joseki-course", path: "/joseki?course=sample-kagetsu-win" },
  // 커리큘럼 스튜디오(정석 확장 P2) — 개요 · 레슨 작업대 · 코스 · «새 오프닝» 마법사(수순 단계). 관리자 도구라
  // 켜는 표시를 심고 다시 연다.
  { name: "studio", path: "/joseki/studio", prepare: studio('[data-k="studio-home"]') },
  {
    name: "studio-lesson",
    path: "/joseki/studio",
    prepare: studio('[data-k="studio-home"]', async (page) => {
      await page.locator(".sout__row--lesson").first().click();
      await page.locator('[data-k="studio-lesson"]').waitFor({ timeout: 5_000 });
      await page.keyboard.press("End");
    }),
  },
  {
    name: "studio-course",
    path: "/joseki/studio",
    prepare: studio('[data-k="studio-home"]', async (page) => {
      await page.locator('.sout__row[data-course="sample-kagetsu-win"]').click();
      await page.locator('[data-k="studio-course"]').waitFor({ timeout: 5_000 });
    }),
  },
  {
    name: "studio-wizard",
    path: "/joseki/studio",
    prepare: studio('[data-k="studio-home"]', async (page) => {
      await page.locator('[data-k="studio-new-opening"]').click();
      await page.locator('[data-k="wizard-next"]').click();
      await page.locator('.wop[data-opening="D4"]').click();
      await page.locator('[data-k="wizard-moves"]').waitFor({ timeout: 5_000 });
    }),
  },
  // 초안 검토(정석 확장 P3) — 개발 서버 끝점은 고정 초안으로 흉내(scripts/review-fixture.ts). 새 레슨의 끝 마디.
  {
    name: "studio-review",
    path: "/joseki/studio",
    prepare: async (page) => {
      await routeDrafts(page);
      await studio('[data-k="studio-home"]', async (p) => {
        await p.locator('[data-k="studio-review-open"]').click();
        await p.locator(".strev__row[data-draft]").click();
        await p.locator('[data-k="studio-review"]').waitFor({ timeout: 5_000 });
        await p.locator('.strev__change[data-kind="lesson-added"]').click();
        await p.keyboard.press("End");
      })(page);
    },
  },
  { name: "library", path: "/library" },
  { name: "library-edit", path: "/library/edit" },
  // 커버 시트 — 26주형 커버 × 테마(라이브러리 L2 의 대비 표를 그림으로). 새 DB 를 만들어 그 상세에서 연다.
  {
    name: "library-covers",
    path: "/library",
    prepare: async (page) => {
      await page.locator('[data-k="library-new"]').click();
      await page.locator('[data-k="library-detail"]').waitFor({ timeout: 5_000 });
      await page.locator(".libdetail__cover").click();
      await page.locator('[data-k="cover-sheet"][open]').waitFor({ timeout: 5_000 });
    },
  },
  { name: "board-log", path: "/engine", lands: "/board" },
  { name: "settings", path: "/settings" },
  // 설정 하위 화면(Z5) — 미리보기 카드 · 테마 단추 · 체크 원이 있는 둘.
  { name: "settings-design", path: "/settings/design" },
  { name: "settings-general", path: "/settings/general" },
];

interface Variant {
  theme: "light" | "dark";
  width: "wide" | "narrow" | "desktop";
  viewport: { width: number; height: number };
  /** 검은 배경(AMOLED, 설정 «검은 배경») — 다크 위의 덧씌움. 이름 끝이 `-amoled`. */
  amoled?: boolean;
  /**
   * 데스크톱 배치(데스크톱 Z5) — zenyth-desktop 셸이 첫 프레임 전에 붙이는 `:root[data-desktop]` 을 일반 브라우저에서
   * 붙여 찍는다(`theme-init.js` 끝에 한 줄을 덧대어 내려보낸다). 셸 API(타이틀바 · 파일 · 네이티브 엔진)는 없고 배치만
   * 같다 — 화면 위쪽 타이틀바 자리(40px)는 비어 있다.
   */
  desktop?: boolean;
  /** 이 장면들만 찍는다(덧씌움 변형은 모든 화면을 다시 찍을 만큼 다르지 않다). */
  scenes?: readonly string[];
}

/** 넓은 폭(레일 · 2단)과 좁은 폭(하단 탭, 640 미만) × 라이트/다크, 검은 배경 두 장, 데스크톱 배치 × 라이트/다크. */
const VARIANTS: readonly Variant[] = [
  { theme: "light", width: "wide", viewport: { width: 1280, height: 800 } },
  { theme: "dark", width: "wide", viewport: { width: 1280, height: 800 } },
  { theme: "light", width: "narrow", viewport: { width: 390, height: 844 } },
  { theme: "dark", width: "narrow", viewport: { width: 390, height: 844 } },
  {
    theme: "dark",
    width: "wide",
    viewport: { width: 1280, height: 800 },
    amoled: true,
    scenes: ["board", "settings"],
  },
  // 데스크톱 Z5 — 펼친 레일 · 인스펙터 · 2열이 모두 켜지는 폭(1280 이상)으로. 설정 첫 화면은 2열에서 «디자인»으로 간다.
  { theme: "light", width: "desktop", viewport: { width: 1440, height: 900 }, desktop: true },
  { theme: "dark", width: "desktop", viewport: { width: 1440, height: 900 }, desktop: true },
];

const only = (process.env.SHOTS_ONLY ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const scenes = only.length ? SCENES.filter((s) => only.includes(s.name)) : SCENES;

const shotName = (scene: string, v: Variant) =>
  `${scene}-${v.width}-${v.amoled ? "amoled" : v.theme}.png`;

/**
 * 연속으로 찍은 두 장이 바이트까지 같을 때까지 다시 찍는다(Playwright `toHaveScreenshot` 과 같은 방법, 최대 5번).
 * 2026-12-12 studio-wizard-wide-light 에서 방금 «완료»가 된 걸음의 원만 반 픽셀쯤 내려 그려진 판이 한 번 찍혔다
 * (가장자리 13픽셀, 채널 최대 16). 바로 앞의 기록 실행에서는 같은 장면이 골든과 바이트까지 같았다.
 */
async function stableShot(page: Page): Promise<Buffer> {
  const shoot = () => page.screenshot({ animations: "disabled", caret: "hide", fullPage: false });
  let prev = await shoot();
  for (let i = 0; i < 5; i++) {
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );
    const next = await shoot();
    if (next.equals(prev)) return next;
    prev = next;
  }
  return prev;
}

async function shootVariant(browser: Browser, v: Variant) {
  const out: Array<{ name: string; png: Buffer; errors: string[] }> = [];
  for (const scene of scenes.filter((s) => !v.scenes || v.scenes.includes(s.name))) {
    const context = await browser.newContext({
      viewport: v.viewport,
      deviceScaleFactor: 1,
      locale: "ko-KR",
      timezoneId: "Asia/Seoul",
      colorScheme: v.theme,
      reducedMotion: "reduce",
    });
    // 저장된 선택은 첫 프레임 전에 읽힌다(theme-init.js) — 그보다 먼저 심는다.
    if (v.amoled) await context.addInitScript(() => localStorage.setItem("rapfi.amoled", "1"));
    if (v.desktop)
      await context.route("**/theme-init.js", async (route) => {
        const res = await route.fetch();
        const body = `${await res.text()};document.documentElement.dataset.desktop = "";`;
        await route.fulfill({ response: res, body });
      });
    // 처음 열 때 한 번 뜨는 것들 — 데이터 시트(Z7) · 새로워진 점(Z8) — 은 본 것으로 두고 화면 자체를 찍는다.
    await context.addInitScript(() => localStorage.setItem("rapfi.dataPrompt.sheet", "1"));
    await context.addInitScript(SEEN_INTRO);
    if (scene.prepare) {
      await context.clock.setFixedTime(new Date("2026-11-22T12:00:00+09:00"));
      await context.addInitScript(() => {
        let s = 12345;
        Math.random = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
      });
    }
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(
      `http://localhost:${PORT}${scene.path}${scene.path.includes("?") ? "&" : "?"}autoboot=0`,
      {
        waitUntil: "networkidle",
      },
    );
    if (!(v.desktop && scene.path === "/settings"))
      await page
        .waitForURL(`**${scene.lands ?? scene.path}`, { timeout: 5_000 })
        .catch(() => undefined);
    if (scene.prepare) await scene.prepare(page);
    await page.evaluate(async () => {
      await document.fonts.ready;
      // 세그먼트의 선택 알약이 자리를 잡을 때까지(useSlidingPill — 한 프레임 뒤 data-pill="ready").
      // 잡기 전에는 칸이 자기 배경으로, 잡은 뒤에는 ::before 가 같은 모양을 그리는데 둥근 모서리의
      // 계단 픽셀이 조금 달라 장면이 흔들렸다(Z3 board-wide-amoled, 채널 최대 6).
      for (let i = 0; i < 60; i++) {
        const pending = document.querySelectorAll('.pilltrack:not([data-pill="ready"])');
        const unplaced = Array.from(pending).some((el) =>
          el.querySelector(
            ':scope > [aria-selected="true"], :scope > [aria-checked="true"], :scope > [aria-current="page"]',
          ),
        );
        if (!unplaced) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      // 두 프레임 — 글꼴이 들어온 뒤의 배치가 칠해질 때까지.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    const png = await stableShot(page);
    out.push({ name: shotName(scene.name, v), png, errors });
    await context.close();
  }
  return out;
}

/**
 * 채널 하나라도 이만큼 움직인 픽셀만 «다르다».
 *
 * 같은 러너 · 같은 Chromium 이어도 둥근 모서리와 글자 가장자리의 계단 픽셀이 실행마다 채널당 ±1 흔들린다
 * (Z0 에서 같은 커밋을 두 번 찍어 확인 — 설정 검색 칸의 오른쪽 모서리, 수순 카드 모서리). 반대로 지켜야
 * 할 색의 변화는 그보다 훨씬 크다(판 나무 금색 → 메이플은 파랑 채널이 20 움직인다). pixelmatch 의
 * threshold 는 이 둘을 가르지 못했다 — 0.1 은 메이플 판을 «같다», 0 은 ±1 을 «다르다» 고 했다.
 */
const CHANNEL_TOLERANCE = 2;

/**
 * 그만큼 넘게 움직여도 이만큼 이하의 **외딴 픽셀**은 다름으로 치지 않는다. 둥근 모서리의 계단 픽셀이 드물게 3 까지
 * 흔들렸다(Z5 PR — 스모크만 바꾼 커밋에서 board-wide-dark 의 세그먼트 알약 모서리 한 픽셀, 3). 진짜 변화는 늘 수백
 * 픽셀 이상이다(판 색 메이플: 50만, 글자 한 단: 수천).
 */
const PIXEL_ALLOWANCE = 8;

function changedAt(a: PNG, b: PNG, i: number): boolean {
  return (
    Math.abs(a.data[i]! - b.data[i]!) > CHANNEL_TOLERANCE ||
    Math.abs(a.data[i + 1]! - b.data[i + 1]!) > CHANNEL_TOLERANCE ||
    Math.abs(a.data[i + 2]! - b.data[i + 2]!) > CHANNEL_TOLERANCE
  );
}

function countChanged(a: PNG, b: PNG): number {
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) if (changedAt(a, b, i)) n++;
  return n;
}

/** 다른 픽셀은 빨강, 나머지는 골든을 흐리게 — 무엇이 바뀌었는지 한눈에. */
function diffImage(a: PNG, b: PNG): PNG {
  const out = new PNG({ width: a.width, height: a.height });
  for (let i = 0; i < a.data.length; i += 4) {
    if (changedAt(a, b, i)) {
      out.data.set([255, 0, 0, 255], i);
    } else {
      const y = 0.299 * a.data[i]! + 0.587 * a.data[i + 1]! + 0.114 * a.data[i + 2]!;
      const v = Math.round(255 - (255 - y) * 0.15);
      out.data.set([v, v, v, 255], i);
    }
  }
  return out;
}

function compare(name: string, actual: Buffer): string | null {
  const goldenPath = join(GOLDEN, name);
  if (!existsSync(goldenPath)) return "골든 없음";
  const want = PNG.sync.read(readFileSync(goldenPath));
  const got = PNG.sync.read(actual);
  if (want.width !== got.width || want.height !== got.height)
    return `크기가 다름 ${got.width}×${got.height} ≠ ${want.width}×${want.height}`;
  const n = countChanged(want, got);
  if (n <= PIXEL_ALLOWANCE) return null;
  writeFileSync(join(DIFF, name), PNG.sync.write(diffImage(want, got)));
  return `${n}픽셀 다름`;
}

rmSync(ACTUAL, { recursive: true, force: true });
rmSync(DIFF, { recursive: true, force: true });
mkdirSync(ACTUAL, { recursive: true });
mkdirSync(DIFF, { recursive: true });

const server = await serveDist(PORT, CURRICULUM_FIXTURE);
const browser = await chromium.launch();
let failed = 0;
try {
  const shots = (await Promise.all(VARIANTS.map((v) => shootVariant(browser, v)))).flat();
  for (const s of shots) {
    if (s.errors.length) {
      failed++;
      console.error(`✗ ${s.name}: 페이지 오류 ${s.errors.join(" | ")}`);
    }
    if (MODE === "record") {
      writeFileSync(join(ACTUAL, s.name), s.png);
      console.log(`● ${s.name}`);
      continue;
    }
    const why = compare(s.name, s.png);
    if (why) {
      failed++;
      writeFileSync(join(ACTUAL, s.name), s.png);
      console.error(`✗ ${s.name}: ${why}`);
    } else {
      console.log(`✓ ${s.name}`);
    }
  }
  console.log(
    MODE === "record"
      ? `기록 ${shots.length}장 → shots/actual/ (골든으로 쓰려면 CI 아티팩트를 shots/golden/ 에 커밋)`
      : `대조 ${shots.length}장 · 다름 ${failed}장`,
  );
} finally {
  await browser.close();
  server.close();
}
if (failed) process.exitCode = 1;
