import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";

/**
 * 스튜디오 «초안 검토»의 개발 서버 끝점(`scripts/studio-plugin.ts` 의 `/__studio/drafts`)을 Playwright 로 흉내 낸다 —
 * 스모크 · 스크린샷은 빌드된 `dist/` 를 띄우므로 그 끝점이 없다. 초안은 `scripts/fixtures/joseki-draft.json`, 사실은
 * 옆의 `.facts.json`(깊이 14 로 모은 것 — 고정 자료라 화면이 흔들리지 않는다).
 *
 * `posts` 에 상태 쓰기(POST 몸)가 쌓인다.
 */
const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
export const DRAFT_FIXTURE = JSON.parse(readFileSync(join(FIX, "joseki-draft.json"), "utf8")) as {
  id: string;
  status: string;
};
const FACTS = JSON.parse(readFileSync(join(FIX, "joseki-draft.facts.json"), "utf8")) as unknown;

export async function routeDrafts(page: Page): Promise<{ posts: unknown[] }> {
  const posts: unknown[] = [];
  let status = DRAFT_FIXTURE.status;
  const json = (body: unknown) => ({
    status: 200,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify(body),
  });
  await page.route("**/__studio/drafts", (route) =>
    route.fulfill(
      json({
        drafts: [
          { file: `${DRAFT_FIXTURE.id}.json`, raw: { ...DRAFT_FIXTURE, status }, facts: true },
        ],
      }),
    ),
  );
  await page.route(`**/__studio/drafts/${DRAFT_FIXTURE.id}`, async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const body = req.postDataJSON() as { status: string };
      posts.push(body);
      status = body.status;
      return route.fulfill(json({ ok: true }));
    }
    return route.fulfill(json({ draft: { ...DRAFT_FIXTURE, status }, facts: FACTS }));
  });
  return { posts };
}
