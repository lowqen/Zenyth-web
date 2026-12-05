/**
 * 정석 사실 모으기(정석 확장 P3) — 레슨 트리의 마디마다 호스트에서 엔진을 돌려 최선 수 · 수읽기 줄 · 평가 · 흑 승률 ·
 * 흑의 금수를 적고, 계산으로 26주형 · 평가표 등급을 붙인다(`src/core/curriculum/facts.ts`). 해설을 쓰는 사람이
 * 근거로 삼고, 스튜디오의 «검토»가 해설 옆에 보이며, `--check` 가 해설의 평가 주장과 맞대 본다(`claims.ts`).
 *
 *   pnpm joseki:facts                                   # 배포본 → content/joseki/facts/curriculum.facts.json
 *   pnpm joseki:facts content/joseki/drafts/d4-1.json   # 초안 → 옆에 d4-1.facts.json
 *   pnpm joseki:facts <파일> --lesson a,b --depth 14 --jobs 4 --check
 *   pnpm joseki:facts --golden [--engine-dir dist/engine] # 골든 국면(scripts/fixtures/joseki-facts-golden.json) 대조
 *
 * 엔진: 기본은 저장소의 WASM 엔진을 Node 에서(`bench/sprt/wasm-pbrain.mjs` — `public/engine/rapfi.data` 가
 * 매니페스트와 같아야 한다. 다르면 `gh release download <engine-manifest 의 tag> -p rapfi.data -D public/engine`).
 * `--engine "<명령> <인자…>"` 로 네이티브 pbrain 을 줄 수도 있다(엔진 이름이 사실 파일에 남아 캐시가 갈린다).
 *
 * 국면마다 **새 프로세스** · 1 스레드 · **깊이 고정**(기본 18) · 시간 무제한이고, 끝난 반복의 값만 쓴다. 그래도 이
 * 엔진 빌드는 실행마다 트리가 조금씩 갈린다(값을 바이트로 못 박지 못한다 — 골든은 띠로 본다). 깊이 16 아래에서는 같은
 * 국면의 평가가 수백씩 흔들렸고(화월 5수 깊이 12: +136 · −105), 깊이 18 에서 −259 ~ −275 로 모였다. 노드 제한은
 * 반복 중간에 끊겨 더 흔들렸다(50만 노드: −25 ~ −437). 국면이 `--timeout`(초)을 넘기면 멈추고 끝난 마지막 깊이를
 * 적는다(`depth` 가 그만큼 얕다). 2코어 PC 에서 깊이 18 은 국면당 10초 남짓.
 *
 * 사실 파일은 캐시다 — 같은 엔진 · 깊이로 이미 푼 수순은 다시 풀지 않는다. 산출물은 `content/joseki/` 아래(gitignore).
 */
import { cpus } from "node:os";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
    !argv[i - 1]?.match(/^--(lesson|depth|jobs|timeout|out|engine|engine-dir|from-ply)$/),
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
}

function engineCmd(): EngineCmd {
  const custom = opt("engine");
  if (custom) {
    const [cmd, ...args] = custom.trim().split(/\s+/);
    return { cmd: cmd!, args, name: `custom:${basename(cmd!)}` };
  }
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
  };
}

/** WASM 엔진 파일(글루 · 가중치)이 있나 — CI 는 릴리스가 없으면 골든을 건너뛴다(엔진 스모크와 같다). */
const hasWasmEngine = () =>
  !!opt("engine") ||
  (existsSync(join(ENGINE_DIR, "rapfi-single-simd128.js")) &&
    existsSync(join(ENGINE_DIR, "rapfi.data")));

/** 새 엔진 하나 — 모델을 못 읽으면(낡은 rapfi.data) 평가가 전부 0 이 되므로 여기서 멈춘다. */
async function spawnEngine(e: EngineCmd): Promise<Engine> {
  const errors: string[] = [];
  const eng = new Engine({
    name: e.name,
    cmd: e.cmd,
    args: e.args,
    cwd: ROOT,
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
  onDone: (key: string, f: PositionFacts, n: number) => void,
): Promise<void> {
  let next = 0;
  let n = 0;
  const worker = async () => {
    while (next < list.length) {
      const p = list[next++]!;
      const f = await factsFor(e, p.moves, cfg, timeoutMs);
      onDone(p.key, f, ++n);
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

const depth = Number(opt("depth", "18"));
const fromPly = Number(opt("from-ply", "3"));
const jobs = Number(opt("jobs", String(Math.max(1, Math.min(4, cpus().length)))));
const timeoutMs = Number(opt("timeout", "180")) * 1000;
const e = engineCmd();

async function main(): Promise<number> {
  const path = resolve(positional[0] ?? join(ROOT, "public/joseki/curriculum.json"));
  const input = readInput(path);
  const cfg: FactsEngine = { name: e.name, depth, fromPly };
  let prev: FactsFile | null = null;
  if (existsSync(input.out)) {
    prev = cleanFacts(JSON.parse(readFileSync(input.out, "utf8")));
    if (prev && !sameEngine(prev.engine, cfg)) prev = null;
  }
  const lessons = input.file.courses
    .flatMap((c) => c.lessons)
    .filter((l) => input.lessons.has(l.id));
  const all = positionsOf(lessons);
  const positions: Record<string, PositionFacts> = {};
  const todo: typeof all = [];
  for (const p of all) {
    const old = prev?.positions[p.key];
    if (old && !old.error) positions[p.key] = old;
    else todo.push(p);
  }
  console.log(
    `${input.label}: 레슨 ${lessons.length} · 국면 ${all.length}(캐시 ${all.length - todo.length}) · 깊이 ${depth} · 동시 ${jobs} · ${e.name}`,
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
  await solveAll(e, todo, cfg, jobs, timeoutMs, (key, f, n) => {
    positions[key] = f;
    if (f.error) failed++;
    if (n % 10 === 0 || n === todo.length) {
      console.log(`  ${n}/${todo.length} · ${Math.round((Date.now() - t0) / 1000)}s`);
      write();
    }
  });
  const facts = write();
  console.log(
    `사실 ${Object.keys(positions).length}국면 → ${relative(ROOT, input.out)}${failed ? ` · 실패 ${failed}` : ""}`,
  );

  if (!flag("check")) return failed ? 1 : 0;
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
  await solveAll(e, list, cfg, jobs, timeoutMs, (k, f) => got.set(k, f));
  let bad = 0;
  for (const p of g.positions) {
    const f = got.get(p.moves)!;
    const problems = goldenProblems(f, p.expect);
    const seen = `${f.best ?? "-"} ${scoreText(f.score)} 흑 ${f.winrate ?? "-"} 깊이 ${f.depth ?? "-"}`;
    if (problems.length === 0) console.log(`  ✓ ${p.name} (${seen})`);
    else {
      bad++;
      console.error(`  ✗ ${p.name} (${seen})`);
      for (const x of problems) console.error(`      ${x}`);
    }
  }
  console.log(
    `골든 ${g.positions.length - bad}/${g.positions.length} 일치 · 깊이 ${cfg.depth} · ${Math.round((Date.now() - t0) / 1000)}s`,
  );
  return bad ? 1 : 0;
}

process.exitCode = await (flag("golden") ? golden() : main()).catch((err: unknown) => {
  console.error(`joseki-facts: ${(err as Error).message ?? String(err)}`);
  return 2;
});
