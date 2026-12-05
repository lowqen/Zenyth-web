/**
 * 정석 스모크(W9) — 판 · 글로 수를 넣고, 갈래를 만들고, 메모를 쓰고, 새로고침 뒤에도 남는지,
 * 뒤집은 판으로 찾아지는지 본다. 엔진이 필요 없다.
 *
 *   pnpm build && pnpm exec tsx scripts/joseki-smoke.ts
 *   SMOKE_SHOT=out.png …   # 편집 화면 스크린숏
 */
import { chromium, type Page } from "playwright";
import { CURRICULUM_FIXTURE, serveDist } from "./serve-dist.ts";
import { watchBrowser } from "./csp-watch.ts";
import { routeDrafts } from "./review-fixture.ts";
import { readFileSync } from "node:fs";

const PORT = Number(process.env.SMOKE_PORT ?? 4184);
const BASE = `http://localhost:${PORT}`;

const failures: string[] = [];
const fail = (m: string) => {
  console.error(`  ✗ ${m}`);
  failures.push(m);
  process.exitCode = 1;
};
const ok = (m: string) => console.log(`  ✓ ${m}`);
const check = (cond: boolean, good: string, bad: string) => (cond ? ok(good) : fail(bad));

/** 정석 판의 칸(열 x · 행 y, 위에서부터)을 누른다. */
async function tap(page: Page, x: number, y: number) {
  // 내 정석 편집기의 판, 또는 공식 레슨의 판(체스닷컴 구조 — 왼쪽 큰 판).
  const view = await page
    .locator(".jboardbox .board__view, .lesson__board .board__view")
    .first()
    .boundingBox();
  if (!view) throw new Error("정석 판이 없습니다");
  const step = view.width / 15.5;
  await page.mouse.click(view.x + step * (0.75 + x), view.y + step * (0.75 + y));
  await page.waitForTimeout(120);
}
const where = (page: Page) => page.locator('[data-k="joseki-where"]').innerText();

// 공식 커리큘럼은 고정 자료로(serve-dist.ts 의 CURRICULUM_FIXTURE) — 관리자가 레슨을 고쳐도 이 스모크는 기능만 본다.
const server = await serveDist(PORT, CURRICULUM_FIXTURE);
const browser = watchBrowser(await chromium.launch());
const page = await browser.newPage({
  locale: "ko-KR", // 한국어 화면으로 고정(W10 — 그 밖의 언어면 영어로 뜬다)
  viewport: { width: 1280, height: 1000 },
  acceptDownloads: true,
});
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});

try {
  // 자동 기동을 끈다 — 이 스모크는 엔진을 쓰지 않는다.
  await page.goto(`${BASE}/settings`);
  await page.evaluate(() =>
    localStorage.setItem("rapfi.settings", JSON.stringify({ autoBoot: false, v: 3 })),
  );
  await page.goto(`${BASE}/joseki`);
  // 정석 화면은 [공식 커리큘럼] 탭으로 연다(처음). 내 정석은 둘째 탭 — 고른 탭은 남는다.
  await page.locator('[data-tab="mine"]').click();
  await page.getByRole("button", { name: "새 정석", exact: true }).click();
  await page.locator(".joseki-editor").waitFor();

  console.log("1. 판과 글로 수를 넣는다");
  await tap(page, 7, 7); // H8
  await tap(page, 8, 6); // I9
  check((await where(page)).startsWith("2수 I9"), "판으로 두 수", `판 입력: ${await where(page)}`);
  await page.getByLabel("수순 글").fill("j10 i10");
  await page.getByRole("button", { name: "넣기", exact: true }).click();
  check(
    (await where(page)).startsWith("4수 I10"),
    "글로 두 수(h8 i9 다음에 이어서)",
    `글 입력: ${await where(page)}`,
  );

  console.log("2. 갈래 · 기호 · 메모");
  await page.getByRole("button", { name: "뒤로", exact: true }).click();
  await page.getByRole("button", { name: "뒤로", exact: true }).click();
  await tap(page, 6, 5); // G10 — I9 다음의 다른 수
  check(
    (await page.locator(".jtree__var").count()) === 1,
    "갈래가 트리에 들여 쓴 줄로",
    "갈래 줄이 없다",
  );
  // 이름은 «기호 + 뜻»(W10 접근성, 예: «?! 의문수») — 기호로 시작하는 단추를 집는다.
  await page.getByRole("radio", { name: /^\?! / }).click();
  // 메모가 미리 보기 상태면 «고치기»로 연다. 없으면 곧바로 지나간다 — 예전에는 `click().catch()` 라
  // 단추가 없을 때(보통) 기본 제한 30초를 다 기다리고서야 넘어갔다.
  const edit = page.getByRole("button", { name: "고치기" });
  if (await edit.isVisible()) await edit.click();
  await page
    .getByLabel("메모", { exact: true })
    .fill("**의문수** — h8 로 돌아가 보자\n- 하나\n- 둘");
  await page.getByRole("button", { name: "미리 보기" }).click();
  const view = page.locator('[data-k="joseki-comment"]');
  check(
    (await view.locator("strong").innerText()) === "의문수",
    "메모의 굵게가 그려진다",
    "굵게가 없다",
  );
  check((await view.locator("li").count()) === 2, "메모의 목록", "목록이 없다");
  await view.locator(".jmd__coord", { hasText: "h8" }).click();
  check(
    (await where(page)).startsWith("1수 H8"),
    "메모의 좌표를 누르면 그 수로",
    `좌표 점프: ${await where(page)}`,
  );
  await page.getByLabel("정석 제목").fill("스모크 정석");

  if (process.env.SMOKE_SHOT) {
    await page.getByRole("button", { name: "끝", exact: true }).click();
    await page.screenshot({ path: process.env.SMOKE_SHOT, fullPage: true });
  }

  console.log("3. 저장 · 새로고침 · 목록");
  await page.getByRole("button", { name: "← 목록" }).click();
  await page.waitForTimeout(300);
  await page.reload();
  const list = page.locator('[data-k="joseki-list"]');
  await list.waitFor();
  check((await list.innerText()).includes("스모크 정석"), "새로고침 뒤에도 목록에", "목록에 없다");
  check(
    (await list.innerText()).includes("5수"),
    "수 5개(주 변화 4 + 갈래 1)",
    `수 세기: ${await list.innerText()}`,
  );

  console.log("4. 뒤집은 판으로 찾기");
  await page.goto(`${BASE}/joseki?p=h8g9f10`);
  await page.getByRole("button", { name: "보드 국면으로 찾기" }).click();
  await page.locator(".jlist__open", { hasText: "3수째 마디로 열기" }).click();
  check(
    (await where(page)).startsWith("3수 J10"),
    "거울 국면 H8 G9 F10 → 정석의 H8 I9 J10",
    `찾기: ${await where(page)}`,
  );

  console.log("5. 내보내기");
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "이 정석 JSON" }).click(),
  ]);
  const json = JSON.parse(readFileSync((await dl.path())!, "utf8"));
  check(
    json.format === "rapfiweb-joseki" && json.trees[0].title === "스모크 정석",
    "JSON 내보내기",
    "JSON 이 이상하다",
  );

  console.log("6. 갈래 쓰임 · 커리큘럼 스튜디오(레슨으로 · 검사 · 미리 보기 · 내려받기 · 초안)");
  await page.evaluate(() => localStorage.setItem("rapfi.adminTools", "1"));
  await page.reload(); // 관리자 스위치는 뜰 때 읽는다 — 새로고침하면 목록으로 돌아와 다시 연다
  await page.locator(".jlist__open", { hasText: "스모크 정석" }).first().click();
  await page.locator(".joseki-editor").waitFor();
  await page.getByRole("button", { name: "앞으로", exact: true }).click();
  await page.getByRole("button", { name: "함정수", exact: true }).click();
  check(
    (await page
      .getByRole("button", { name: "함정수", exact: true })
      .getAttribute("aria-pressed")) === "true",
    "지금 마디에 «함정수» 쓰임",
    "함정수 단추가 눌리지 않았다",
  );
  // 정석 편집기 → 커리큘럼 스튜디오(`?import=`) → 어느 코스에 넣을지 묻는다.
  await page.locator('[data-k="joseki-to-studio"]').click();
  await page.locator('[data-k="studio-import"]').waitFor();
  await page.locator('[data-k="studio-import"]').getByRole("button", { name: "넣기" }).click();
  await page.locator('[data-k="studio-lesson"]').waitFor();
  const lessonId = await page.locator(".sout__row--lesson.is-sel").getAttribute("data-lesson");
  check(
    lessonId === "lesson",
    "스튜디오: 내 정석을 레슨으로(한글 제목이면 id «lesson»)",
    `레슨 id: ${lessonId}`,
  );
  await page.locator('.sttabs__tab[data-tab="check"]').click();
  check(
    (await page.locator('[data-k="studio-check"]').getAttribute("class"))!.includes("is-bad") &&
      (await page.locator('[data-k="studio-issues"] li[data-level="error"]').count()) > 0,
    "스튜디오 검사: 영어가 빠진 새 레슨을 오류로 짚는다",
    "검사가 오류를 보이지 않는다",
  );
  await page.locator('.sttabs__tab[data-tab="lesson"]').click();
  await page.getByLabel("제목 (English)").first().fill("Smoke lesson");
  await page.getByLabel("제목 (English)").first().press("Enter");
  await page.locator('[data-k="studio-preview-open"]').click();
  await page.locator('[data-k="studio-preview"] [data-k="lesson"]').waitFor();
  ok("스튜디오: 레슨 미리 보기(배포 화면 그대로)");
  await page.getByRole("button", { name: "미리 보기 닫기" }).click();

  const [cdl] = await Promise.all([
    page.waitForEvent("download"),
    page.locator('[data-k="studio-download"]').click(),
  ]);
  const curText = readFileSync((await cdl.path())!, "utf8");
  const cur = JSON.parse(curText);
  const lessons = cur.courses.flatMap((c: { lessons: { id: string }[] }) => c.lessons);
  const mine = lessons.find((l: { id: string }) => l.id === "lesson") as
    { title: { en?: string } } | undefined;
  check(
    cur.format === "rapfiweb-curriculum" &&
      /^\d{4}\.\d{2}\.\d{2}/.test(cur.version) &&
      mine?.title.en === "Smoke lesson" &&
      lessons.some((l: { id: string }) => l.id === "first-three-moves") &&
      curText.includes('"role": "trap"') &&
      curText.endsWith("}\n"),
    `스튜디오 내려받기 — 배포 레슨 ${lessons.length - 1}개 + 새 레슨, 영어 제목 · 함정 쓰임 · 배포 글꼴 · 버전 ${cur.version}`,
    `커리큘럼 JSON 이 이상하다: ${curText.slice(0, 200)}`,
  );

  // 초안은 이 브라우저에 남는다 — 새로고침해도 그 레슨이 있다. 되돌리면 배포본.
  await page.waitForTimeout(600);
  await page.reload();
  await page.locator('[data-k="studio"]').waitFor();
  check(
    (await page.locator('.sout__row--lesson[data-lesson="lesson"]').count()) === 1 &&
      (await page.locator('[data-k="studio-notice"]').innerText()).includes("초안"),
    "스튜디오 초안: 새로고침 뒤에도 남는다",
    "초안이 남지 않았다",
  );
  await page.locator('[data-k="studio-menu"]').click();
  await page.getByRole("menuitem", { name: "배포본으로 되돌리기" }).click();
  await page.getByRole("button", { name: "초안 버리기" }).click();
  check(
    (await page.locator('.sout__row--lesson[data-lesson="lesson"]').count()) === 0 &&
      (await page.locator('[data-k="studio-state"]').innerText()).includes("배포본과 같음"),
    "배포본으로 되돌리기",
    "되돌린 뒤에도 새 레슨이 남았다",
  );
  // «새 오프닝» 마법사 — 유형 → 주형(첫 세 수) → 수순 → 메모 → 만들기.
  await page.locator('[data-k="studio-new-opening"]').click();
  await page.locator('[data-k="wizard-kind"]').waitFor();
  await page.locator('.wkind[data-kind="winning"]').click();
  await page.locator('[data-k="wizard-next"]').click();
  await page.locator('.wop[data-opening="D4"]').click();
  await page.locator('[data-k="wizard-moves"]').waitFor();
  check(
    (await page.locator(".wmoves__move").count()) === 3,
    "마법사: 주형을 누르면 첫 세 수가 놓이고 수순 단계로",
    `수 ${await page.locator(".wmoves__move").count()}개`,
  );
  await page.locator('[data-k="wizard-moves"] .stmoves input').fill("c3 d3");
  await page.locator('[data-k="wizard-moves"] .stmoves input').press("Enter");
  await page.locator('[data-k="wizard-next"]').click();
  await page.locator('[data-k="wizard-memo"]').waitFor();
  await page.locator(".wmemo__text").fill("흑은 c3 으로 판을 넓힌다");
  await page.locator('[data-k="wizard-create"]').click();
  await page.locator('[data-k="studio-lesson"]').waitFor();
  const wizLesson = await page.locator(".sout__row--lesson.is-sel").getAttribute("data-lesson");
  const rootText = await page.locator(".ceditor__text").inputValue();
  check(
    wizLesson === "d4-winning-1" &&
      rootText.startsWith("**결론**\n흑은 c3 으로 판을 넓힌다") &&
      (await page.locator('[data-k="studio-live-preview"]').innerText()).includes("결론"),
    "마법사: 코스 · 레슨이 서고 첫 해설에 템플릿 · 메모, 학습자 화면 미리보기",
    `레슨 ${wizLesson}, 해설 ${JSON.stringify(rootText.slice(0, 40))}`,
  );
  // 글칸에 초점이 있을 때 판을 누르면 수 대신 좌표가 들어간다.
  await page.locator(".ceditor__text").click();
  await page.locator(".ceditor__text").press("Control+End");
  await page.locator('[data-k="studio-coord-hint"]').waitFor();
  const studioWhere = await page.locator(".stwhere__pos").innerText();
  const box = (await page.locator(".stboard .board__view").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(200);
  const after = await page.locator(".ceditor__text").inputValue();
  check(
    /\bh8\b/.test(after.slice(rootText.length)) &&
      (await page.locator(".stwhere__pos").innerText()) === studioWhere,
    "좌표 칩: 쓰는 중에 판을 누르면 h8 이 들어가고 수는 두지 않는다",
    `글 끝 ${JSON.stringify(after.slice(-20))}, 자리 ${studioWhere}`,
  );
  await page.locator('[data-k="studio-menu"]').click();
  await page.getByRole("menuitem", { name: "배포본으로 되돌리기" }).click();
  await page.getByRole("button", { name: "초안 버리기" }).click();
  check(
    (await page.locator('[data-k="studio-save"]').count()) === 0,
    "배포본에는 «저장소에 저장»이 없다(개발 서버에만)",
    "배포 빌드에 저장소 쓰기 단추가 보인다",
  );

  console.log("6b. 초안 검토 — 차이 · 엔진 사실 · 검사 · 승인(개발 서버 끝점은 흉내)");
  check(
    (await page.locator('[data-k="studio-review-open"]').count()) === 0,
    "배포본에는 «초안 검토»가 없다(개발 서버에만)",
    "배포 빌드에 초안 검토가 보인다",
  );
  const review = await routeDrafts(page);
  await page.reload();
  await page.locator('[data-k="studio"]').waitFor();
  await page.locator('[data-k="studio-review-open"]').click();
  await page.locator('[data-k="studio-review-list"]').waitFor();
  check(
    (await page.locator('[data-k="studio-review-open"]').innerText()).includes("대기 1") &&
      (await page.locator(".strev__row[data-draft]").innerText()).includes("엔진 사실 있음"),
    "검토 목록: 초안 하나 · 대기 1 · 엔진 사실 있음",
    `목록: ${await page.locator('[data-k="studio-review-home"]').innerText()}`,
  );
  await page.locator(".strev__row[data-draft]").click();
  await page.locator('[data-k="studio-review"]').waitFor();
  const changes = await page.locator('[data-k="review-changes"]').innerText();
  check(
    changes.includes("새 레슨") && changes.includes("레슨 바뀜") && changes.includes("해설 1"),
    "배포본과 다른 것: 새 레슨 · 바뀐 레슨(해설 · 새 마디)",
    `차이: ${changes.replace(/\s+/g, " ")}`,
  );
  const checksText = await page.locator('[data-k="review-checks"]').innerText();
  check(
    checksText.includes("오류 없음") && checksText.includes("백 매우 유리"),
    "검사: 오류 없음, 해설의 «백 매우 유리» ↔ 엔진 흑 승률을 경고",
    `검사: ${checksText.replace(/\s+/g, " ").slice(0, 200)}`,
  );
  // 경고를 누르면 그 마디로 — 판 · 사실 · 해설이 따라온다.
  await page
    .locator('[data-k="review-checks"] .sissues li', { hasText: "백 매우 유리" })
    .locator("button")
    .click();
  await page.waitForTimeout(150);
  const facts = await page.locator('[data-k="review-facts"]').innerText();
  check(
    (await page.locator('[data-k="review-where"]').innerText()).includes("6수 G10") &&
      facts.includes("흑 승률") &&
      facts.includes("엔진 최선") &&
      (await page.locator('[data-k="review-comment"]').innerText()).includes("백이 매우 유리"),
    "경고를 누르면 그 마디(6수 G10) — 엔진 사실 · 해설",
    `자리 ${await page.locator('[data-k="review-where"]').innerText()}, 사실 ${facts.replace(/\s+/g, " ")}`,
  );
  await page.locator('[data-k="review-next-change"]').click();
  check(
    (await page.locator('[data-k="review-comment"] .strev__badge').count()) === 1,
    "다음 바뀐 곳: 바뀐 마디로 건너뛰고 표를 단다",
    "바뀐 마디 표가 없다",
  );
  await page.locator('[data-k="review-approve"]').click();
  await page.locator('[data-k="studio-lesson"]').waitFor();
  check(
    JSON.stringify(review.posts) === JSON.stringify([{ status: "approved" }]) &&
      (await page.locator(".sout__row--lesson.is-sel").getAttribute("data-lesson")) ===
        "kagetsu-draft-1" &&
      (await page.locator('[data-k="studio-state"]').innerText()).includes("배포본과 다름"),
    "승인: 초안 파일 상태 approved · 작업본에 새 레슨 · 그 레슨이 열린다",
    `POST ${JSON.stringify(review.posts)}, 고른 레슨 ${await page.locator(".sout__row--lesson.is-sel").getAttribute("data-lesson")}`,
  );
  await page.locator('[data-k="studio-menu"]').click();
  await page.getByRole("menuitem", { name: "배포본으로 되돌리기" }).click();
  await page.getByRole("button", { name: "초안 버리기" }).click();
  await page.unrouteAll({ behavior: "ignoreErrors" });

  console.log("7. 공식 커리큘럼 — 살펴보기 · 학습");
  await page.goto(`${BASE}/joseki`);
  await page.locator('[data-tab="official"]').click();
  await page.locator('[data-k="curriculum"]').waitFor();
  // 목록 → 코스(썸네일 카드) → 레슨. 코스 머리에는 「시작」이 있다.
  await page.locator('[data-k="curriculum"] .card[data-course]').first().click();
  await page.locator('[data-k="course"]').waitFor();
  check(
    (await page.locator(".lessonlist__item").count()) >= 3 &&
      (await page.locator('[data-k="course-start"]').count()) === 1,
    "코스 · 레슨 목록(배포 파일) · 「시작」",
    "레슨 목록이나 「시작」이 없다",
  );
  await page.locator('.lessonlist__item[data-lesson="first-three-moves"]').click();
  await page.locator('[data-k="lesson"]').waitFor();
  await page.locator(".jtree__move").first().click();
  check(
    (await page.locator('[data-k="lesson-comment"]').innerText()).includes("천원"),
    "살펴보기: 마디 해설",
    "해설이 없다",
  );
  await page.getByRole("tab", { name: "학습", exact: true }).click();
  // 탭은 주소(?mode=learn)를 바꾸고, 라우터는 그것을 전환으로 그린다 — 학습 화면이 뜨기 전에 판을 누르면
  // 첫 수가 살펴보기로 들어가 «학습 1수: start»로 흔들렸다(2026-10-11 · 10-18 · 11-01).
  await page
    .locator('[data-k="lesson"][data-mode="learn"] [data-k="quiz-feedback"][data-kind="start"]')
    .waitFor();
  const fb = () => page.locator('[data-k="quiz-feedback"]').getAttribute("data-kind");
  await tap(page, 7, 7); // h8 — 정답, 백 h9 는 저절로
  check((await fb()) === "correct", "학습: 1수 정답 · 상대 수 자동", `학습 1수: ${await fb()}`);
  await tap(page, 11, 3); // l12 — 알려진 나쁜 수
  check((await fb()) === "mistake", "학습: 나쁜 수는 해설과 함께 오답", `나쁜 수: ${await fb()}`);
  await tap(page, 1, 1); // b14 — 정석 밖
  check((await fb()) === "outside", "학습: 정석 밖의 수", `정석 밖: ${await fb()}`);
  check(
    await page.getByRole("button", { name: "힌트", exact: true }).isDisabled(),
    "두 번 틀리면 힌트가 저절로 열린다",
    "힌트가 열리지 않았다",
  );
  await tap(page, 6, 6); // g9 — 정답, 끝
  const done = await page.locator('[data-k="quiz-done"]').innerText();
  check(done.includes("50점"), `학습 끝: ${done.replace(/\s+/g, " ")}`, `학습 끝: ${done}`);
  await page.getByRole("button", { name: "코스로 돌아가기" }).click();
  await page.locator('[data-k="course"]').waitFor();
  check(
    (await page.locator('.lessonlist__item[data-lesson="first-three-moves"]').innerText()).includes(
      "최고 50점",
    ),
    "진도가 코스의 레슨 카드에 남는다",
    "진도가 없다",
  );

  console.log("8. 레슨 링크 — 주소로 열기 · 링크 복사 · 뒤로");
  await page.goto(`${BASE}/joseki?lesson=direct-and-indirect&mode=learn`);
  await page.locator('[data-k="lesson"][data-lesson="direct-and-indirect"]').waitFor();
  check(
    (await page.locator('[role="tab"][data-mode="learn"]').getAttribute("aria-selected")) ===
      "true" && (await page.locator('[data-k="quiz"]').count()) === 1,
    "?lesson=…&mode=learn 이 그 레슨의 학습 모드로 연다",
    "레슨 링크가 학습 모드로 열리지 않았다",
  );
  // 클립보드를 쓸 수 없으면(보안 맥락이 아닌 주소 · 권한 거부) 링크를 시트로 보여 준다(Z6, 예전 window.prompt).
  await page.evaluate(() => {
    const real = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = () =>
      Promise.reject(new DOMException("denied", "NotAllowedError"));
    (window as unknown as { __realWrite: typeof real }).__realWrite = real;
  });
  await page.locator('[data-k="lesson-copy-link"]').click();
  const sheet = page.locator('[data-k="copy-sheet"][open]');
  await sheet.waitFor();
  check(
    (await sheet.locator("textarea").inputValue()) ===
      `${BASE}/joseki?lesson=direct-and-indirect&mode=learn`,
    "클립보드가 막히면 링크를 시트로 보여 준다",
    "복사 시트에 링크가 없다",
  );
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  await page.evaluate(() => {
    const w = window as unknown as { __realWrite: (s: string) => Promise<void> };
    navigator.clipboard.writeText = w.__realWrite;
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  await page.locator('[data-k="lesson-copy-link"]').click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  check(
    copied === `${BASE}/joseki?lesson=direct-and-indirect&mode=learn`,
    "링크 복사: 지금 레슨 · 모드의 주소",
    `복사한 링크: ${copied}`,
  );
  await page.getByRole("tab", { name: "살펴보기", exact: true }).click();
  check(
    new URL(page.url()).search === "?lesson=direct-and-indirect",
    "모드를 바꾸면 주소도 바뀐다(기록은 늘리지 않음)",
    `주소: ${page.url()}`,
  );
  await page.getByRole("button", { name: "코스로 돌아가기" }).click();
  await page.locator('[data-k="course"]').waitFor();
  check(
    new URL(page.url()).search.startsWith("?course="),
    "레슨의 ← 는 그 코스로(주소의 레슨이 빠지고 코스가 남는다)",
    page.url(),
  );
  await page.locator('.lessonlist__item[data-lesson="hogetsu-shape"]').click();
  await page.locator('[data-k="lesson"][data-lesson="hogetsu-shape"]').waitFor();
  await page.goBack();
  await page.locator('[data-k="course"]').waitFor();
  check(
    (await page.locator('[data-k="lesson"]').count()) === 0,
    "브라우저 «뒤로»가 한 층 위(코스)로",
    "뒤로가 코스로 가지 않았다",
  );
  await page.getByRole("button", { name: "커리큘럼으로 돌아가기" }).click();
  await page.locator('[data-k="curriculum"]').waitFor();
  check(new URL(page.url()).search === "", "코스의 ← 는 목록으로(주소가 빈다)", page.url());

  console.log("9. 정석 홈 — 학습 경로 · 주형 도감 · 전체 코스 · 코스 정보");
  await page.goto(`${BASE}/joseki`);
  await page.locator('[data-k="path"]').waitFor();
  check(
    (await page.locator(".path__step").count()) === 3 &&
      (await page.locator('.path__step[data-level="beginner"] .card[data-course]').count()) === 2,
    "학습 경로: 수준 셋, 입문 코스 둘(파일 차례)",
    `학습 경로: 단계 ${await page.locator(".path__step").count()}`,
  );
  await page.locator('[data-k="curriculum"] [role="radio"]').nth(1).click();
  await page.locator('[data-k="atlas"]').waitFor();
  check(
    new URL(page.url()).searchParams.get("view") === "openings",
    "보기는 주소에(view=openings)",
    page.url(),
  );
  await page.locator('.atlas__tile[data-opening="D4"]').click();
  await page.locator('.atlas__pick .card[data-course="sample-kagetsu-win"]').waitFor();
  // 화월: 첫걸음(레슨에서 가림) · 둘러보기(적힘) · 필승 · 함정 — 넷.
  check(
    (await page.locator('[data-k="atlas"] .atlas__pick .card[data-course]').count()) === 4 &&
      new URL(page.url()).searchParams.get("opening") === "D4",
    "주형 도감: 화월을 고르면 그 코스 넷(적힌 주형 + 레슨에서 가린 주형)",
    `주형 도감: ${await page.locator(".atlas__pick .card[data-course]").count()}`,
  );
  await page.locator('.atlas__pick .card[data-course="sample-kagetsu-win"]').click();
  await page.locator('[data-k="course"][data-course="sample-kagetsu-win"]').waitFor();
  await page.getByRole("button", { name: "커리큘럼으로 돌아가기" }).click();
  await page.locator('.atlas__tile[data-opening="D4"][aria-pressed="true"]').waitFor();
  ok("코스의 ← 는 온 보기(주형 도감 · 고른 주형)로");
  await page.goto(`${BASE}/joseki?view=all`);
  await page.locator('[data-k="all-courses"]').waitFor();
  const cards = () => page.locator('[data-k="all-courses"] .card[data-course]').count();
  check((await cards()) === 6, "전체 코스: 여섯", `전체 코스: ${await cards()}`);
  await page.locator('[data-k="all-courses"] .frow').nth(0).locator(".chip").nth(2).click(); // 고급
  check((await cards()) === 2, "걸러 보기: 고급 둘", `고급: ${await cards()}`);
  await page.locator('[data-k="all-courses"] input[type="search"]').fill("defense");
  check(
    (await cards()) === 1,
    "찾기: 영어 제목으로도(고급 + defense = 하나)",
    `찾기: ${await cards()}`,
  );
  await page.locator('[data-k="all-courses"] .catalog__bar .textbtn').click();
  check((await cards()) === 6, "걸러 보기 지우기", `지운 뒤: ${await cards()}`);
  await page.goto(`${BASE}/joseki?course=sample-white-defense`);
  await page.locator('[data-k="course"]').waitFor();
  check(
    (await page.locator(".facts__row").count()) >= 7 &&
      (await page.locator('.facts__op[data-opening="I2"]').count()) === 1,
    "코스 정보: 수준 · 유형 · 주형 · 관점 · 레슨 · 시간 · 도전",
    `코스 정보: 줄 ${await page.locator(".facts__row").count()}`,
  );
  await page.locator('.facts__op[data-opening="I2"]').click();
  await page.locator('.atlas__tile[data-opening="I2"][aria-pressed="true"]').waitFor();
  ok("코스 정보의 주형 → 주형 도감의 그 칸");
  await page.goto(`${BASE}/joseki?lesson=no-such-lesson`);
  await page.locator('[data-k="lesson-missing"]').waitFor();
  ok("없는 레슨 id 는 알리고 목록을 보인다");
  await page.locator('[data-tab="mine"]').click();
  check(new URL(page.url()).search === "", "내 정석 탭으로 가면 레슨 링크를 걷는다", page.url());
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}

if (errors.length) fail(`페이지 오류: ${errors.join(" | ")}`);
await browser.close();
server.close();
console.log(failures.length ? `실패 ${failures.length}건` : "정석 스모크 통과");
