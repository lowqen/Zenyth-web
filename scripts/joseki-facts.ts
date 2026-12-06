/**
 * 정석 사실 모으기(정석 확장 P3) — 레슨 트리의 마디마다 호스트에서 엔진을 돌려 최선 수 · 수읽기 줄 · 평가 · 흑 승률 ·
 * 흑의 금수를 적고, 계산으로 26주형 · 평가표 등급을 붙인다(`src/core/curriculum/facts.ts`). 해설을 쓰는 사람이
 * 근거로 삼고, 스튜디오의 «검토»가 해설 옆에 보이며, `--check` 가 해설의 평가 주장과 맞대 본다(`claims.ts`).
 *
 *   pnpm joseki:facts                                   # 배포본 → content/joseki/facts/curriculum.facts.json
 *   pnpm joseki:facts content/joseki/drafts/d4-1.json   # 초안 → 옆에 d4-1.facts.json
 *   pnpm joseki:facts <파일> --lesson a,b --depth 26 --jobs 2 --check
 *   pnpm joseki:facts --golden [--engine-dir dist/engine] # 골든 국면(scripts/fixtures/joseki-facts-golden.json) 대조
 *
 * 엔진(제작 · 기본): **호스트 네이티브 Rapfi** — 워크스페이스의 `../test-yixin/engine.exe`(`--native-exe <exe>` 로 다른 것, 골든에서 쓰려면 `--native`).
 * 그 폴더의 config.toml 을 이 스크립트용으로 고쳐(좌표 X_flipY · 1 스레드 · DB 끔) `content/joseki/.engine/` 에 두고
 * 거기를 cwd 로 띄운다 — 운영 DB(`rapfi.db`)에는 닿지 않는다. 없으면 저장소의 WASM 엔진으로 물러난다(경고).
 * `--wasm` 은 WASM 을 고르고(`bench/sprt/wasm-pbrain.mjs` — `public/engine/rapfi.data` 가 매니페스트와 같아야 한다),
 * `--engine "<명령> <인자…>"` 는 아무 pbrain 이나. 엔진 이름(네이티브는 exe · 설정의 해시)이 사실 파일에 남아 캐시가 갈린다.
 *
 * 국면마다 **새 프로세스** · 1 스레드 · **깊이 고정**(기본 35) · 시간 무제한이고, 끝난 반복의 값만 쓴다.
 * - 네이티브는 **재현된다**: 같은 국면을 CPU 를 다투게 동시에 12번 풀어도 노드 수 · 평가가 같았다. 2코어 PC(N4500)에서
 *   13만 NPS. 깊이 30(2026-12-06 관리자 결정, 25 에서 올림 · 같은 날 35 로 다시 올림 — 제작은 CI)은 수가 적은 국면에서 국면당 15분 남짓, 필승 읽기가
 *   나오는 국면은 몇 초~2분. 깊이 25→30 에서 화월 5수 g7 은 «흑 95%»가 «흑 필승 읽기»로 바뀌었다.
 * - WASM 은 재현되지 않는다: 시간 제한을 다 끈 채로도(Rapfi 의 시간 검사는 꺼져 있다 — `isAnalysisMode`) 같은 국면의
 *   트리가 실행이 느렸던 판에서 깊이 5(노드 400개)부터 갈렸다 — CPU 를 다투면 12번에 결과 6가지. 탐색 코드에 시간이
 *   닿는 곳은 없고 출력 글(시간 · 속도)뿐이라 원인을 엔진 밖에서 못 박지 못했다. 속도도 네이티브의 1/4~1/6 이라
 *   깊이 35 는 국면당 한 시간을 넘길 수 있다. CI 골든만 WASM(깊이 14, 띠로 본다)이다.
 * 국면이 `--timeout`(초, 기본 3600)을 넘기면 멈추고 끝난 마지막 깊이를 적는다. 요청 깊이에 못 미친 사실(필승 읽기는
 * 빼고)은 «얕음»으로 세고 캐시로 쓰지 않는다 — 다음 실행이 다시 푼다.
 *
 * 사실 파일은 캐시다 — 같은 엔진 · 깊이로 이미 푼 수순은 다시 풀지 않는다(`content/joseki/` 의 다른 사실 파일까지 본다). 산출물은 `content/joseki/` 아래(gitignore).
 */
import { cpus } from "node:os";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "../bench/sprt/engine.mjs";
import { factIssues } from "../src/core/curriculum/claims.ts";
import { auditCurriculum } from "../src/core/curriculum/audit.ts";
import { applyDraft, cleanDraft, draftLessonIds } from "../src/core/curriculum/draft.ts";
import {
  FACTS_FORMAT,
  blackSide,
  cleanFacts,
  parseKey,
  positionsOf,
  sameEngine,
  scoreText,
  staticFacts,
  type FactsEngine,
  type FactsFile,
  type PositionFacts,
} from "../src/core/curriculum/facts.ts";
import { cleanCurriculum, type CurriculumFile } from "../src/core/curriculum/schema.ts";
import { CoordMapper, parse } from "../src/engine/engine-protocol.ts";
import { label, type Move } from "../src/core/model/move.ts";
import { result } from "../src/core/model/referee.ts";
import { parseEvals, type OpeningTables } from "../src/core/opening/tables.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN = join(ROOT, "scripts/fixtures/joseki-facts-golden.json");
const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k: string) => argv.includes(`--${k}`);
const positional = argv.filter(
  (a, i) =>
    !a.startsWith("--") &&
    !argv[i - 1]?.match(
      /^--(lesson|depth|jobs|timeout|out|engine|engine-dir|from-ply|native-exe|shard)$/,
    ),
);

/** WASM 엔진 폴더 — 기본은 저장소의 `public/engine`, CI 는 릴리스를 받은 `dist/engine`. */
const ENGINE_DIR = resolve(ROOT, opt("engine-dir") ?? "public/engine");
const coord = new CoordMapper(15, false);
const wire = (moves: readonly Move[]): [number, number][] => moves.map((m) => [m.y, m.x]);
const lower = (m: Move) => label(m).toLowerCase();

const tables: OpeningTables = {
  names: new Map(),
  evals: parseEvals(readFileSync(join(ROOT, "src/core/opening/data/opening_evals.txt"), "utf8"))
    .rows,
};

// ── 엔진 ─────────────────────────────────────────────────────────────

interface EngineCmd {
  cmd: string;
  args: string[];
  name: string;
  /** 엔진 프로세스의 작업 폴더(네이티브는 이 스크립트용 설정이 있는 곳). */
  cwd: string;
}

/** 워크스페이스의 네이티브 Rapfi(YixinBoard 폴더 — 저장소 밖, 상대 경로). */
const NATIVE_DEFAULT = join(ROOT, "../test-yixin/engine.exe");
const NATIVE_HOME = join(ROOT, "content/joseki/.engine");
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 10);

function wasmCmd(): EngineCmd {
  const manifest = JSON.parse(
    readFileSync(join(ROOT, "src/engine/engine-manifest.json"), "utf8"),
  ) as {
    tag: string;
  };
  return {
    cmd: process.execPath,
    args: [
      join(ROOT, "bench/sprt/wasm-pbrain.mjs"),
      "--dir",
      ENGINE_DIR,
      "--variant",
      "single-simd128",
    ],
    name: `wasm:${manifest.tag}:single-simd128`,
    cwd: ROOT,
  };
}

/**
 * 네이티브 엔진 — 그 폴더의 config.toml 을 사실 모으기용으로 고쳐 `content/joseki/.engine/config.toml` 에 쓴다.
 * 엔진은 cwd 의 config.toml 을 먼저 읽고, 가중치는 못 찾으면 exe 폴더에서 찾는다(Rapfi `getModelFullPath`).
 */
function nativeCmd(exe: string): EngineCmd {
  const src = join(dirname(exe), "config.toml");
  if (!existsSync(src))
    throw new Error(`${src} 가 없습니다 — 네이티브 엔진 옆에 config.toml 이 있어야 합니다`);
  const set = (text: string, key: string, value: string) => {
    const re = new RegExp(`^(\\s*${key}\\s*=).*$`, "m");
    if (!re.test(text)) throw new Error(`${src}: ${key} 줄이 없습니다`);
    return text.replace(re, `$1 ${value}`);
  };
  let cfg = readFileSync(src, "utf8");
  cfg = set(cfg, "coord_conversion_mode", '"X_flipY"'); // CoordMapper(15, false) · WASM 설정과 같은 좌표
  cfg = set(cfg, "default_thread_num", "1");
  cfg = set(cfg, "default_tt_size_kb", "131072");
  cfg = set(cfg, "enable_by_default", "false"); // [database] — 운영 DB 를 열지 않는다
  cfg = set(cfg, "reload_config_each_move", "false");
  mkdirSync(NATIVE_HOME, { recursive: true });
  writeFileSync(join(NATIVE_HOME, "config.toml"), cfg);
  return {
    cmd: exe,
    args: [],
    name: `native:${sha(readFileSync(exe))}:${sha(cfg)}`,
    cwd: NATIVE_HOME,
  };
}

/** 엔진 고르기 — `--engine` > `--wasm` > `--native` · `--native-exe` > (골든은 WASM, 제작은 네이티브가 있으면 네이티브). */
function engineCmd(golden: boolean): EngineCmd {
  const custom = opt("engine");
  if (custom) {
    const [cmd, ...args] = custom.trim().split(/\s+/);
    return { cmd: cmd!, args, name: `custom:${basename(cmd!)}`, cwd: ROOT };
  }
  if (flag("wasm")) return wasmCmd();
  const given = opt("native-exe");
  if (flag("native") || given || !golden) {
    const exe = resolve(given ?? NATIVE_DEFAULT);
    if (existsSync(exe)) return nativeCmd(exe);
    if (flag("native") || given) throw new Error(`네이티브 엔진이 없습니다: ${exe}`);
    console.warn(
      `  ! 네이티브 엔진(${relative(ROOT, exe)})이 없어 WASM 으로 돈다 — 깊이 35 는 국면당 한 시간 넘게 걸리고 실행마다 값이 조금씩 다르다`,
    );
  }
  return wasmCmd();
}

/** WASM 엔진 파일(글루 · 가중치)이 있나 — CI 는 릴리스가 없으면 골든을 건너뛴다(엔진 스모크와 같다). */
const hasWasmEngine = () =>
  !!opt("engine") ||
  e.name.startsWith("native:") ||
  (existsSync(join(ENGINE_DIR, "rapfi-single-simd128.js")) &&
    existsSync(join(ENGINE_DIR, "rapfi.data")));

/** 새 엔진 하나 — 모델을 못 읽으면(낡은 rapfi.data) 평가가 전부 0 이 되므로 여기서 멈춘다. */
async function spawnEngine(e: EngineCmd): Promise<Engine> {
  const errors: string[] = [];
  const eng = new Engine({
    name: e.name,
    cmd: e.cmd,
    args: e.args,
    cwd: e.cwd,
    startTimeoutMs: 120_000,
    log: (l) => {
      if (/ERROR Failed to load/i.test(l)) errors.push(l);
    },
  });
  await eng.start({ info: ["INFO THREAD_NUM 1", "INFO SHOW_DETAIL 3", "INFO HASH_SIZE 131072"] });
  if (errors.length) {
    await eng.stop();
    throw new Error(
      `엔진이 설정 · 모델을 읽지 못했습니다(${errors[0]}). public/engine/rapfi.data 가 engine-manifest.json 과 같은지 보세요`,
    );
  }
  return eng;
}

interface Solved {
  best: Move | null;
  pv: Move[];
  ev: string | null;
  winrate: number | null;
  depth: number | null;
}

/** 깊이 고정 탐색 — 끝난 반복(INFO PV … PV DONE)마다 줄 · 평가를 받아 두고 마지막 것을 쓴다. */
async function solve(
  eng: Engine,
  moves: readonly Move[],
  depth: number,
  timeoutMs: number,
): Promise<Solved> {
  let block: Partial<Solved> = {};
  let done: Solved = { best: null, pv: [], ev: null, winrate: null, depth: null };
  const untap = eng.tap((line) => {
    const r = parse(line, coord);
    switch (r.kind) {
      case "infoPvStart":
        block = {};
        break;
      case "infoDepth":
        block.depth = r.depth;
        break;
      case "infoEval":
        block.ev =
          r.mate !== null ? `${r.mate > 0 ? "+" : "-"}M${Math.abs(r.mate)}` : String(r.cp ?? 0);
        break;
      case "infoWinRate":
        block.winrate = r.winRate;
        break;
      case "infoBestline":
        block.pv = [...r.line];
        break;
      case "infoPvDone":
        if (block.pv?.length && block.ev != null)
          done = {
            best: block.pv[0] ?? null,
            pv: block.pv,
            ev: block.ev,
            winrate: block.winrate ?? null,
            depth: block.depth ?? null,
          };
        break;
    }
  });
  try {
    for (const c of [
      "INFO TIMEOUT_TURN 0",
      "INFO TIMEOUT_MATCH 0",
      "INFO MAX_NODE 0",
      `INFO MAX_DEPTH ${depth}`,
    ])
      await eng.send(c);
    const toMove = moves.length % 2;
    const rows = wire(moves).map(([r, c], i) => `${r},${c},${i % 2 === toMove ? 1 : 2}`);
    const reply = eng.waitFor(
      (l) => /^\d+\s*,\s*\d+$/.test(l),
      timeoutMs,
      `${moves.length + 1}수째`,
    );
    reply.catch(() => {});
    await eng.send(["BOARD", ...rows, "DONE"].join("\n"));
    let line: string;
    try {
      line = await reply;
    } catch {
      // 시간을 넘김 — 멈추고 끝난 마지막 깊이를 쓴다.
      const late = eng.waitFor((l) => /^\d+\s*,\s*\d+$/.test(l), 30_000, "YXSTOP 뒤 수");
      await eng.send("YXSTOP");
      line = await late;
    }
    const [r, c] = line.split(",").map((s) => Number(s.trim()));
    const best = coord.fromWire(r!, c!);
    return { ...done, best };
  } finally {
    untap();
  }
}

/** 국면 하나의 사실 — 새 엔진을 띄워 금수 · 탐색 후 끈다. */
async function factsFor(
  e: EngineCmd,
  moves: Move[],
  cfg: FactsEngine,
  timeoutMs: number,
): Promise<PositionFacts> {
  const f = staticFacts(moves, tables);
  if (moves.length < cfg.fromPly) return f;
  if (result(moves, 15, true)) return { ...f, error: "이미 5목이 선 국면" };
  const eng = await spawnEngine(e);
  try {
    f.forbidden = (await eng.forbidden(wire(moves)))
      .map(([r, c]) => lower(coord.fromWire(r, c)))
      .sort();
    const s = await solve(eng, moves, cfg.depth, timeoutMs);
    if (s.best) f.best = lower(s.best);
    if (s.pv.length) f.pv = s.pv.slice(0, 8).map(lower);
    if (s.ev != null) {
      const b = blackSide(f.toMove, s.ev, s.winrate);
      if (b.score) f.score = b.score;
      if (b.winrate !== null) f.winrate = b.winrate;
    }
    if (s.depth != null) f.depth = s.depth;
    return f;
  } catch (err) {
    return { ...f, error: String((err as Error).message ?? err).slice(0, 300) };
  } finally {
    await eng.stop();
  }
}

/** 국면들을 `jobs` 개씩 나눠 푼다(국면마다 새 프로세스라 차례가 값에 닿지 않는다). */
async function solveAll(
  e: EngineCmd,
  list: { key: string; moves: Move[] }[],
  cfg: FactsEngine,
  jobs: number,
  timeoutMs: number,
  onDone: (key: string, f: PositionFacts, n: number, ms: number) => void,
): Promise<void> {
  let next = 0;
  let n = 0;
  const worker = async () => {
    while (next < list.length) {
      const p = list[next++]!;
      const t = Date.now();
      const f = await factsFor(e, p.moves, cfg, timeoutMs);
      onDone(p.key, f, ++n, Date.now() - t);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
}

// ── 입력 ─────────────────────────────────────────────────────────────

interface Input {
  /** 사실과 검사를 볼 커리큘럼(초안이면 배포본에 얹은 것). */
  file: CurriculumFile;
  /** 사실을 모을 레슨. */
  lessons: Set<string>;
  out: string;
  label: string;
}

function readInput(path: string): Input {
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const only = opt("lesson")?.split(",").filter(Boolean);
  const published = cleanCurriculum(
    JSON.parse(readFileSync(join(ROOT, "public/joseki/curriculum.json"), "utf8")),
  )!.file;
  const draft = cleanDraft(raw);
  let file: CurriculumFile;
  let lessons: Set<string>;
  if (draft) {
    for (const p of draft.problems) console.warn(`  ! 초안: ${p}`);
    file = applyDraft(published, draft.draft);
    lessons = draftLessonIds(draft.draft);
  } else {
    const clean = cleanCurriculum(raw);
    if (!clean)
      throw new Error(
        `${path}: 커리큘럼(rapfiweb-curriculum)도 초안(zenyth-joseki-draft)도 아닙니다`,
      );
    file = clean.file;
    lessons = new Set(file.courses.flatMap((c) => c.lessons.map((l) => l.id)));
  }
  if (only) lessons = new Set([...lessons].filter((id) => only.includes(id)));
  const rel = relative(ROOT, path).replace(/\\/g, "/");
  const out =
    opt("out") ??
    (rel.startsWith("public/") || rel.startsWith("..")
      ? join(ROOT, "content/joseki/facts", basename(path).replace(/\.json$/, ".facts.json"))
      : path.replace(/\.json$/, ".facts.json"));
  return { file, lessons, out: resolve(out), label: rel };
}

// ── 실행 ─────────────────────────────────────────────────────────────

/**
 * 다른 사실 파일(`content/joseki/facts/` · `drafts/`)에서 같은 엔진 · 깊이로 이미 푼 국면 — 같은 주형의 앞 수순
 * (3 · 4 · 5수)은 초안마다 겹치고 깊이가 깊을수록 가장 오래 걸리므로 한 번만 푼다.
 */
function sharedCache(cfg: FactsEngine, out: string): Map<string, PositionFacts> {
  const found = new Map<string, PositionFacts>();
  for (const dir of ["content/joseki/facts", "content/joseki/drafts"].map((d) => join(ROOT, d))) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (!name.endsWith(".facts.json") || resolve(path) === resolve(out)) continue;
      try {
        const f = cleanFacts(JSON.parse(readFileSync(path, "utf8")));
        if (!f || !sameEngine(f.engine, cfg)) continue;
        for (const [k, v] of Object.entries(f.positions))
          if (!v.error && !shallow(v, cfg.depth)) found.set(k, v);
      } catch {
        // 읽을 수 없는 파일은 캐시로 쓰지 않는다.
      }
    }
  }
  return found;
}

/** 요청 깊이에 못 미쳤나 — 필승 읽기는 그 앞에서 끝나도 온전하다. */
const shallow = (f: PositionFacts, depth: number) =>
  f.depth !== undefined && f.depth < depth && !(f.score && "mate" in f.score);

const depth = Number(opt("depth", "35"));
const fromPly = Number(opt("from-ply", "3"));
const jobs = Number(opt("jobs", String(Math.max(1, Math.min(4, cpus().length)))));
const timeoutMs = Number(opt("timeout", "3600")) * 1000;
const e = engineCmd(flag("golden"));

async function main(): Promise<number> {
  const path = resolve(positional[0] ?? join(ROOT, "public/joseki/curriculum.json"));
  const input = readInput(path);
  const cfg: FactsEngine = { name: e.name, depth, fromPly };
  const saved = existsSync(input.out)
    ? cleanFacts(JSON.parse(readFileSync(input.out, "utf8")))
    : null;
  const prev = saved && sameEngine(saved.engine, cfg) ? saved : null;
  const lessons = input.file.courses
    .flatMap((c) => c.lessons)
    .filter((l) => input.lessons.has(l.id));
  // --check-only: 엔진을 돌리지 않고 있는 사실 파일(어느 엔진 · 깊이든 — CI 에서 받은 것)로 검사만.
  if (flag("check-only")) {
    if (!saved) {
      console.log(`사실 파일이 없습니다 — ${relative(ROOT, input.out).replace(/\\/g, "/")}`);
      return 1;
    }
    console.log(
      `${input.label}: 사실 ${saved.engine.name} · 깊이 ${saved.engine.depth}(엔진은 돌리지 않음)`,
    );
    return check(input, saved, 0);
  }
  const all = positionsOf(lessons);
  const shared = sharedCache(cfg, input.out);
  const positions: Record<string, PositionFacts> = {};
  const todo: typeof all = [];
  for (const p of all) {
    const old = prev?.positions[p.key] ?? shared.get(p.key);
    if (old && !old.error && !shallow(old, depth)) positions[p.key] = old;
    else todo.push(p);
  }
  // --shard k/n: 남은 국면을 n 몫으로 나눠 k 번째만 푼다(CI 의 러너 여러 대). 수가 적은 국면이 가장 오래 걸리므로
  // 수 수 차례로 늘어놓고 돌려 가며 나눈다(엔진을 안 돌리는 --from-ply 앞 국면은 맨 뒤로). 몫마다 다른 --out 에
  // 쓰고, 마지막에 몫 파일을 캐시로 한 번 더 돌려 합친다.
  const shard = opt("shard");
  let work = todo;
  if (shard) {
    const [k, n] = shard.split("/").map(Number);
    if (!k || !n || k < 1 || k > n) throw new Error(`--shard 는 k/n(1 ≤ k ≤ n) 꼴입니다: ${shard}`);
    const cost = (p: (typeof todo)[number]) =>
      p.moves.length < fromPly ? Infinity : p.moves.length;
    work = [...todo].sort((a, b) => cost(a) - cost(b)).filter((_, i) => i % n === k - 1);
  }
  console.log(
    `${input.label}: 레슨 ${lessons.length} · 국면 ${all.length}(캐시 ${all.length - todo.length}${shard ? ` · 몫 ${shard} → ${work.length}` : ""}) · 깊이 ${depth} · 동시 ${jobs} · ${e.name}`,
  );
  const t0 = Date.now();
  const write = () => {
    const file: FactsFile = {
      format: FACTS_FORMAT,
      schema: 1,
      created: new Date().toISOString(),
      engine: cfg,
      // 캐시로 남은 다른 레슨의 사실도 지우지 않는다(같은 파일에 레슨을 나눠 모을 수 있게).
      positions: { ...(prev?.positions ?? {}), ...positions },
    };
    mkdirSync(dirname(input.out), { recursive: true });
    writeFileSync(input.out, JSON.stringify(file, null, 1) + "\n");
    return file;
  };
  let failed = 0;
  let thin = 0;
  const times: number[] = [];
  await solveAll(e, work, cfg, jobs, timeoutMs, (key, f, n, ms) => {
    positions[key] = f;
    if (f.error) failed++;
    else if (shallow(f, depth)) thin++;
    if (f.depth !== undefined) times.push(ms);
    if (n % 10 === 0 || n === work.length) {
      console.log(`  ${n}/${work.length} · ${Math.round((Date.now() - t0) / 1000)}s`);
      write();
    }
  });
  const facts = write();
  const sec = (ms: number) => (ms / 1000).toFixed(1);
  const avg = times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0;
  console.log(
    `사실 ${Object.keys(positions).length}국면 → ${relative(ROOT, input.out).replace(/\\/g, "/")}${failed ? ` · 실패 ${failed}` : ""}${thin ? ` · 얕음 ${thin}(깊이 ${depth} 전에 --timeout — 다음 실행이 다시 푼다)` : ""}`,
  );
  if (times.length)
    console.log(
      `  엔진 ${times.length}국면 · 국면당 평균 ${sec(avg)}s · 최대 ${sec(Math.max(...times))}s(동시 ${jobs})`,
    );

  if (!flag("check")) return failed ? 1 : 0;
  return check(input, facts, failed);
}

/** 해설 검사 — 형식 · 배포 검사의 오류와 해설 ↔ 사실 검사. */
function check(input: ReturnType<typeof readInput>, facts: FactsFile, failed: number): number {
  const r = factIssues(input.file, facts, input.lessons);
  const audit = auditCurriculum(input.file).filter((i) => !i.lesson || input.lessons.has(i.lesson));
  const issues = [...audit.filter((i) => i.level === "error"), ...r.issues];
  const fmt = (s: string, vars?: Record<string, string | number>) =>
    s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? `{${k}}`));
  for (const i of issues)
    console.log(
      `  ${i.level === "error" ? "✗" : "!"} ${[i.lesson, i.path?.join(".")].filter(Boolean).join(" @ ")}: ${fmt(i.text, i.vars)}`,
    );
  const errors = issues.filter((i) => i.level === "error").length;
  console.log(
    `검사: 오류 ${errors} · 경고 ${issues.length - errors} · 맞댄 마디 ${r.checked} · 사실 없음 ${r.missing}`,
  );
  return errors || failed ? 1 : 0;
}

// ── 골든 ─────────────────────────────────────────────────────────────

/**
 * 골든 국면의 기대 — 계산 · 규칙으로 정해지는 것(수 수 · 차례 · 주형 · 등급 · 금수)은 그대로 같아야 하고, 엔진 값은
 * **띠**로 본다. 이 엔진 빌드는 깊이 고정 · 새 프로세스여도 실행마다 트리가 조금씩 갈려(시간이 탐색에 닿는 곳이 남아
 * 있다 — 같은 국면 깊이 12 의 평가가 −136 · +134 로 갈렸다) 값을 바이트로 못 박지 못한다. 그래서 띠는 «좌표 · 차례
 * 뒤집기 · 금수 · 필승 읽기»가 틀리면 반드시 걸리고 엔진의 흔들림에는 걸리지 않게 잡았다.
 */
interface GoldenExpect {
  ply: number;
  toMove: "black" | "white";
  opening?: string;
  grade?: number;
  forbidden: string[];
  /** 최선 수가 이 가운데 하나. */
  best?: string[];
  /** 흑 승률 띠 [아래, 위]. */
  winrate?: [number, number];
  /** 필승을 읽어야 하는 쪽. */
  mate?: "black" | "white";
}

interface GoldenFile {
  depth: number;
  positions: { name: string; moves: string; expect: GoldenExpect }[];
}

function goldenProblems(f: PositionFacts, x: GoldenExpect): string[] {
  const out: string[] = [];
  const eq = (k: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b))
      out.push(`${k}: 기대 ${JSON.stringify(b)} · 실제 ${JSON.stringify(a)}`);
  };
  eq("ply", f.ply, x.ply);
  eq("toMove", f.toMove, x.toMove);
  eq("opening", f.opening, x.opening);
  eq("grade", f.grade, x.grade);
  eq("forbidden", f.forbidden, x.forbidden);
  if (f.error) out.push(`엔진: ${f.error}`);
  if (x.best && !x.best.includes(f.best ?? ""))
    out.push(`best: 기대 ${x.best.join("|")} · 실제 ${f.best}`);
  if (x.winrate) {
    const w = f.winrate;
    if (w === undefined || w < x.winrate[0] || w > x.winrate[1])
      out.push(`흑 승률: 기대 ${x.winrate[0]}~${x.winrate[1]} · 실제 ${w}`);
  }
  if (x.mate) {
    const m = f.score && "mate" in f.score ? f.score.mate : 0;
    if (x.mate === "black" ? m <= 0 : m >= 0)
      out.push(`필승: 기대 ${x.mate} · 실제 ${JSON.stringify(f.score)}`);
  }
  return out;
}

/** 골든 국면 대조 — 좌표 · 차례 뒤집기 · 금수 · 필승 · 주형 · 등급의 길이 끝까지 맞는지. */
async function golden(): Promise<number> {
  if (!hasWasmEngine()) {
    console.log(
      `엔진 파일이 없어 골든을 건너뜁니다(${relative(ROOT, ENGINE_DIR)}/rapfi-single-simd128.js · rapfi.data).`,
    );
    return 0;
  }
  const g = JSON.parse(readFileSync(GOLDEN, "utf8")) as GoldenFile;
  const cfg: FactsEngine = {
    name: e.name,
    depth: Number(opt("depth", String(g.depth))),
    fromPly: 3,
  };
  const list = g.positions.map((p) => ({ key: p.moves, moves: parseKey(p.moves)! }));
  const got = new Map<string, PositionFacts>();
  const t0 = Date.now();
  const ms = new Map<string, number>();
  await solveAll(e, list, cfg, jobs, timeoutMs, (k, f, _n, t) => {
    got.set(k, f);
    ms.set(k, t);
  });
  let bad = 0;
  for (const p of g.positions) {
    const f = got.get(p.moves)!;
    const problems = goldenProblems(f, p.expect);
    const seen = `${f.best ?? "-"} ${scoreText(f.score)} 흑 ${f.winrate ?? "-"} 깊이 ${f.depth ?? "-"} · ${((ms.get(p.moves) ?? 0) / 1000).toFixed(1)}s`;
    if (problems.length === 0) console.log(`  ✓ ${p.name} (${seen})`);
    else {
      bad++;
      console.error(`  ✗ ${p.name} (${seen})`);
      for (const x of problems) console.error(`      ${x}`);
    }
  }
  console.log(
    `골든 ${g.positions.length - bad}/${g.positions.length} 일치 · 깊이 ${cfg.depth} · ${e.name} · ${Math.round((Date.now() - t0) / 1000)}s`,
  );
  return bad ? 1 : 0;
}

process.exitCode = await (flag("golden") ? golden() : main()).catch((err: unknown) => {
  console.error(`joseki-facts: ${(err as Error).message ?? String(err)}`);
  return 2;
});
