/**
 * 정석 초안 원고 도구(정석 확장 P4) — `.claude/skills/joseki-draft` 스킬이 쓴다. 원고 형식은 `src/core/curriculum/spec.ts`.
 *
 *   pnpm joseki:draft new content/joseki/requests/<id>.json   # 요청 → 원고 뼈대(drafts/<id>.spec.json) + 초안
 *   pnpm joseki:draft build content/joseki/drafts/<id>.spec.json  # 원고 → 초안(drafts/<id>.json)
 *   pnpm joseki:draft show content/joseki/drafts/<id>.json   # 초안의 마디마다 엔진 사실(옆의 <id>.facts.json)을 한 줄씩
 *
 * 그 사이에 `pnpm joseki:facts content/joseki/drafts/<id>.json [--check]` 로 사실을 모으고 해설을 검사한다.
 * 산출물은 모두 `content/joseki/drafts/` 아래(gitignore).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanRequest, type JosekiDraft } from "../src/core/curriculum/draft.ts";
import { cleanFacts, lineKey, moveLoss, scoreText } from "../src/core/curriculum/facts.ts";
import { cleanCurriculum, textOf, type CurriculumNode } from "../src/core/curriculum/schema.ts";
import { SPEC_FORMAT, buildDraft, type DraftSpec } from "../src/core/curriculum/spec.ts";
import { TEMPLATES, suggestTitle } from "../src/core/curriculum/templates.ts";
import { label, type Move } from "../src/core/model/move.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DRAFTS = join(ROOT, "content/joseki/drafts");
const [cmd, arg] = process.argv.slice(2);
const force = process.argv.includes("--force");
const today = new Date().toISOString().slice(0, 10);
const rel = (p: string) => relative(ROOT, p).replace(/\\/g, "/");
const readJson = (p: string) => JSON.parse(readFileSync(resolve(p), "utf8")) as unknown;

function build(specPath: string): number {
  const spec = readJson(specPath) as DraftSpec;
  const { draft, problems } = buildDraft(spec, today);
  for (const p of problems) console.log(`  ✗ ${p}`);
  if (!draft) return 1;
  const out = join(DRAFTS, `${draft.id}.json`);
  if (existsSync(out)) {
    const old = readJson(out) as Partial<JosekiDraft>;
    if (old.status && old.status !== "draft")
      console.log(`  ! 앞 초안의 상태 ${old.status} 를 draft 로 되돌립니다`);
  }
  mkdirSync(DRAFTS, { recursive: true });
  writeFileSync(out, JSON.stringify(draft, null, 2) + "\n");
  const nodes = draft.courses.flatMap((c) => c.lessons).reduce((n, l) => n + count(l.root) - 1, 0);
  console.log(`초안 → ${rel(out)} · 레슨 ${draft.courses[0]!.lessons.length} · 수 ${nodes}`);
  return problems.length ? 1 : 0;
}

const count = (n: CurriculumNode): number => 1 + n.children.reduce((s, c) => s + count(c), 0);

function create(requestPath: string): number {
  const req = cleanRequest(readJson(requestPath));
  if (!req) throw new Error(`${requestPath}: 요청(zenyth-joseki-request)이 아닙니다`);
  const kind = req.kind ?? "free";
  const t = TEMPLATES[kind];
  const published = cleanCurriculum(readJson(join(ROOT, "public/joseki/curriculum.json")))!.file;
  const taken = new Set(published.courses.flatMap((c) => c.lessons.map((l) => l.id)));
  const existing = req.course ? published.courses.find((c) => c.id === req.course) : undefined;
  const courseId = req.course ?? req.id;
  let n = 1;
  while (taken.has(`${courseId}-${n}`)) n++;
  const title = existing
    ? { ko: textOf(existing.title, "ko"), en: textOf(existing.title, "en") }
    : suggestTitle(kind, req.opening ?? null);
  const spec: DraftSpec = {
    format: SPEC_FORMAT,
    id: req.id,
    title: `${title.ko} (초안)`,
    created: today,
    author: "claude",
    request: req.id,
    note: "",
    course: {
      id: courseId,
      title,
      summary: existing
        ? { ko: textOf(existing.summary, "ko"), en: textOf(existing.summary, "en") }
        : { ko: "", en: "" },
      level: existing?.level ?? req.level ?? t.level,
      kind,
      ...(req.opening ? { openings: [req.opening] } : {}),
      side: req.side ?? t.side,
    },
    lessons: [
      {
        id: `${courseId}-${n}`,
        title: { ko: t.lesson.ko, en: t.lesson.en },
        summary: { ko: "", en: "" },
        side: req.side ?? t.side,
        lines: req.moves ? [req.moves] : [],
        // 첫 화면(뿌리) 해설은 «이 레슨이 무엇을 하는지(목표)»만 짧게(2026-12-06 관리자 결정) — 계획 · 실수는 그 마디에.
        nodes: { "": { ko: "**목표**\n", en: "**Goal**\n" } },
      },
    ],
  };
  const out = join(DRAFTS, `${req.id}.spec.json`);
  if (existsSync(out) && !force) {
    console.log(`원고가 이미 있습니다 — ${rel(out)}(덮으려면 --force)`);
    return build(out);
  }
  mkdirSync(DRAFTS, { recursive: true });
  writeFileSync(out, JSON.stringify(spec, null, 2) + "\n");
  console.log(`원고 → ${rel(out)}`);
  return build(out);
}

/** 초안의 마디마다 «열쇠 · 기호 · 차례 · 최선 · 흑 승률(손실) · 평가 · 깊이 · 등급 · 금수 · 수읽기 · 해설 유무» 한 줄. */
function show(draftPath: string): number {
  const draft = readJson(draftPath) as JosekiDraft;
  const factsPath = resolve(draftPath).replace(/\.json$/, ".facts.json");
  const facts = existsSync(factsPath) ? cleanFacts(readJson(factsPath)) : null;
  console.log(
    `${draft.id} · 사실 ${facts ? `${rel(factsPath)} (${facts.engine.name} · 깊이 ${facts.engine.depth})` : "없음 — pnpm joseki:facts 먼저"}`,
  );
  for (const c of draft.courses)
    for (const l of c.lessons) {
      console.log(`\n[${c.id} › ${l.id}] 학습자 ${l.quiz.side === "black" ? "흑" : "백"}`);
      const visit = (n: CurriculumNode, moves: Move[], depth: number, main: boolean) => {
        const key = lineKey(moves);
        const f = facts?.positions[key];
        const parent = moves.length ? facts?.positions[lineKey(moves.slice(0, -1))] : undefined;
        const loss = f && parent ? moveLoss(parent, f) : null;
        const head = moves.length ? label(moves[moves.length - 1]!).toLowerCase() : "(뿌리)";
        const tags = [n.mark, n.role, main ? "" : "갈래"].filter(Boolean).join(" ");
        const parts = [
          `${"  ".repeat(depth)}${moves.length}. ${head}${tags ? ` [${tags}]` : ""}`,
          f ? `${f.toMove === "black" ? "흑" : "백"} 차례` : "",
          f?.best ? `최선 ${f.best}` : "",
          f?.winrate !== undefined
            ? `흑 ${Math.round(f.winrate * 100)}%${loss !== null ? `(손실 ${Math.round(loss * 100)}%p)` : ""}`
            : "",
          f?.score ? scoreText(f.score) : "",
          f?.depth !== undefined ? `d${f.depth}` : "",
          f?.opening ? f.opening : "",
          f?.grade !== undefined ? `등급 ${f.grade > 0 ? "+" : ""}${f.grade}` : "",
          f?.forbidden.length ? `금수 ${f.forbidden.join(",")}` : "",
          f?.pv?.length ? `pv ${f.pv.slice(0, 6).join(" ")}` : "",
          f?.error ? `오류 ${f.error}` : "",
          textOf(n.comment, "ko").trim() ? "해설✓" : "",
        ].filter(Boolean);
        console.log(`${parts.join(" · ")}   {${key}}`);
        n.children.forEach((ch, i) =>
          visit(ch, [...moves, ch.move!], depth + (i ? 1 : 0), i === 0),
        );
      };
      visit(l.root, [], 0, true);
    }
  return 0;
}

const run = { new: create, build, show }[cmd as "new" | "build" | "show"];
if (!run || !arg) {
  console.error(
    "쓰임: pnpm joseki:draft new <요청.json> | build <원고.spec.json> | show <초안.json>",
  );
  process.exitCode = 2;
} else
  try {
    process.exitCode = run(arg);
  } catch (err) {
    console.error(`joseki-draft: ${(err as Error).message ?? String(err)}`);
    process.exitCode = 2;
  }
