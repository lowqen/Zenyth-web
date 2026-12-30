/**
 * DB 형식 재기 페이지. 두 엔진 폴더와 표본 .db 를 이 PC 에서만 내준다.
 *   node bench/dbio/browser/serve.mjs --base <지금 형식 엔진> --zdb <ZDB 엔진> [--db 표본.db] [--lan] [--auto]
 * --auto 는 Playwright chromium 으로 한 번 재고 끝낸다. --lan 은 같은 공유기의 폰에서 열 수 있게 한다.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const opt = (k) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : null);
const here = dirname(fileURLToPath(import.meta.url));
const dirs = { base: resolve(opt("base")), zdb: resolve(opt("zdb")) };
const type = { ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html" };

const server = createServer((q, r) => {
  const path = new URL(q.url, "http://x").pathname;
  if (q.method === "POST" && path === "/result") {
    let s = "";
    q.on("data", (d) => (s += d));
    q.on("end", () => (console.log(s), r.end()));
    return;
  }
  const [, a, b] = path.split("/");
  const file =
    path === "/"
      ? join(here, "index.html")
      : path === "/worker.js"
        ? join(here, "worker.js")
        : path === "/sample" && opt("db")
          ? resolve(opt("db"))
          : dirs[a] && b
            ? join(dirs[a], basename(b))
            : null;
  if (!file || !existsSync(file)) return r.writeHead(404).end();
  r.writeHead(200, {
    "content-type": type[extname(file)] ?? "application/octet-stream",
    "content-length": statSync(file).size,
    "cache-control": "no-store",
  });
  createReadStream(file).pipe(r);
});
server.listen(
  argv.includes("--auto") ? 0 : 8123,
  argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1",
  async () => {
    const { port } = server.address();
    if (!argv.includes("--auto")) {
      const ips = argv.includes("--lan")
        ? Object.values(networkInterfaces())
            .flat()
            .filter((x) => x.family === "IPv4" && !x.internal)
            .map((x) => x.address)
        : ["127.0.0.1"];
      for (const ip of ips) console.log(`http://${ip}:${port}/`);
      return;
    }
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.click("#s");
    await page.waitForFunction(() => document.getElementById("st").textContent === "끝", null, {
      timeout: 600_000,
    });
    await browser.close();
    server.close();
  },
);
