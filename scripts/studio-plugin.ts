import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { formatCurriculum } from "../src/core/curriculum/format.ts";

/**
 * 커리큘럼 스튜디오의 «저장소에 저장» — **개발 서버에만** 있는 길(`apply: "serve"`). 빌드 · 미리보기 · 배포본에는
 * 이 끝점이 없다. 그래서 배포된 사이트의 CSP(`connect-src 'self'`)를 넓히지 않고도, 관리자는 `pnpm studio` 로
 * 띄운 화면에서 고친 커리큘럼을 저장소 파일(`public/joseki/curriculum.json`)에 바로 쓴다. 커밋 · push 는
 * `pnpm curriculum:publish` 가 검사와 함께 한다(docs/공식-정석-관리.md).
 *
 *   GET  /__studio/curriculum  → `{ studio: true, version }` — 스튜디오가 이 길이 있는지 본다
 *   POST /__studio/curriculum  → 몸(JSON)을 형식만 보고 배포 글꼴로 쓴다. 내용 검사는 publish 가 한다
 *                                (반쯤 만든 것도 저장소에 남길 수 있게).
 *
 * 정석 초안 검토(정석 확장 P3) — 이 PC 의 `content/joseki/drafts/`(gitignore)를 스튜디오의 «검토»가 읽는다.
 *
 *   GET  /__studio/drafts        → `{ drafts: [{ file, raw, facts }] }` — `<id>.json` 마다 몸 그대로(검증은 화면이 한다),
 *                                `facts` 는 옆에 `<id>.facts.json` 이 있나
 *   GET  /__studio/drafts/<id>   → `{ draft, facts }` — 초안과 옆의 `<id>.facts.json`(없으면 null)
 *   POST /__studio/drafts/<id>   → 몸 `{ status: "approved" | "rejected" | "draft" }` 을 초안 파일의 `status` 에 쓴다
 *
 * 지키는 것: 이 컴퓨터(루프백)에서 온 요청만, `Origin` 이 있으면 이 서버와 같은 출처만, 몸은
 * `application/json`(다른 사이트의 폼 · 단순 요청으로는 못 보낸다) · 2MB 까지. 초안 id 는 `[a-z0-9-]` 만.
 */

const FILE = fileURLToPath(new URL("../public/joseki/curriculum.json", import.meta.url));
const DRAFTS = fileURLToPath(new URL("../content/joseki/drafts/", import.meta.url));
const DRAFT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STATUSES = ["draft", "approved", "rejected"];
const LIMIT = 2 * 1024 * 1024;

const loopback = (a: string | undefined) =>
  a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";

function reply(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > LIMIT) {
        fail(new Error("too large"));
        req.destroy();
      } else parts.push(c);
    });
    req.on("end", () => ok(Buffer.concat(parts).toString("utf8")));
    req.on("error", fail);
  });
}

/** 루프백 · 같은 출처만. 막았으면 true. */
function refuse(req: IncomingMessage, res: ServerResponse): boolean {
  if (!loopback(req.socket.remoteAddress)) {
    reply(res, 403, { error: "loopback only" });
    return true;
  }
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) {
    reply(res, 403, { error: "cross-origin" });
    return true;
  }
  return false;
}

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
};

/** 초안 목록 · 하나 읽기 · 상태 쓰기. 폴더가 없으면 빈 목록이다. */
async function drafts(req: IncomingMessage, res: ServerResponse, sub: string) {
  const id = sub.replace(/^\/+|\/+$/g, "");
  if (!id) {
    if (req.method !== "GET") return reply(res, 405, { error: "GET" });
    const files = existsSync(DRAFTS)
      ? readdirSync(DRAFTS).filter((f) => f.endsWith(".json") && !f.endsWith(".facts.json"))
      : [];
    const list = files
      .filter((f) => DRAFT_ID.test(f.slice(0, -5)))
      .map((f) => ({
        file: f,
        raw: readJson(`${DRAFTS}${f}`),
        facts: existsSync(`${DRAFTS}${f.slice(0, -5)}.facts.json`),
      }));
    return reply(res, 200, { drafts: list });
  }
  if (!DRAFT_ID.test(id)) return reply(res, 400, { error: "bad id" });
  const path = `${DRAFTS}${id}.json`;
  if (!existsSync(path)) return reply(res, 404, { error: "no such draft" });
  if (req.method === "GET") {
    const factsPath = `${DRAFTS}${id}.facts.json`;
    return reply(res, 200, {
      draft: readJson(path),
      facts: existsSync(factsPath) ? readJson(factsPath) : null,
    });
  }
  if (req.method !== "POST") return reply(res, 405, { error: "GET or POST" });
  if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
    return reply(res, 415, { error: "application/json only" });
  let body: { status?: unknown };
  try {
    body = JSON.parse(await readBody(req)) as { status?: unknown };
  } catch {
    return reply(res, 400, { error: "not JSON" });
  }
  if (typeof body.status !== "string" || !STATUSES.includes(body.status))
    return reply(res, 400, { error: "status: draft | approved | rejected" });
  const raw = readJson(path);
  if (!raw || typeof raw !== "object") return reply(res, 409, { error: "draft is not JSON" });
  const tmp = `${path}.part`;
  writeFileSync(tmp, JSON.stringify({ ...raw, status: body.status }, null, 2) + "\n");
  renameSync(tmp, path);
  return reply(res, 200, { ok: true });
}

export function studioPlugin(): Plugin {
  return {
    name: "rapfi-curriculum-studio",
    apply: "serve",
    configureServer(server) {
      const base = server.config.base.replace(/\/$/, "");
      server.middlewares.use(`${base}/__studio/drafts`, (req, res) => {
        if (refuse(req, res)) return;
        // connect 는 붙인 경로를 떼고 나머지를 req.url 로 준다(`/` · `/<id>`).
        const sub = (req.url ?? "/").split("?")[0] ?? "/";
        void drafts(req, res, sub).catch((e: unknown) => reply(res, 500, { error: String(e) }));
      });
      const path = `${base}/__studio/curriculum`;
      server.middlewares.use(path, (req, res) => {
        void (async () => {
          if (refuse(req, res)) return;
          if (req.method === "GET") {
            let version = "";
            try {
              version =
                (JSON.parse(readFileSync(FILE, "utf8")) as { version?: string }).version ?? "";
            } catch {
              /* 파일이 없거나 깨졌어도 길은 있다 */
            }
            return reply(res, 200, { studio: true, version });
          }
          if (req.method !== "POST") return reply(res, 405, { error: "GET or POST" });
          if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
            return reply(res, 415, { error: "application/json only" });
          let raw: unknown;
          try {
            raw = JSON.parse(await readBody(req));
          } catch {
            return reply(res, 400, { error: "not JSON" });
          }
          const r = raw as { format?: unknown; schema?: unknown; courses?: unknown };
          if (r.format !== "rapfiweb-curriculum" || r.schema !== 1 || !Array.isArray(r.courses))
            return reply(res, 400, { error: "not a rapfiweb-curriculum file" });
          // 반쯤 쓴 파일이 남지 않게 옆에 쓰고 바꿔 단다.
          const tmp = `${FILE}.part`;
          writeFileSync(tmp, formatCurriculum(raw));
          renameSync(tmp, FILE);
          server.config.logger.info(`[studio] wrote public/joseki/curriculum.json`, {
            timestamp: true,
          });
          return reply(res, 200, { ok: true });
        })().catch((e: unknown) => reply(res, 500, { error: String(e) }));
      });
    },
  };
}
