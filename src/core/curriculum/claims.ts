import { msg } from "../../i18n/i18n";
import { label, type Move } from "../model/move";
import { gradeOf } from "../opening/tables";
import type { Issue } from "./audit";
import { lineKey, moveLoss, type FactsFile, type PositionFacts } from "./facts";
import { textOf, type CurriculumFile, type CurriculumNode, type Lesson } from "./schema";

/**
 * 해설의 평가 주장 ↔ 엔진 사실(정석 확장 P3) — 사람(또는 P4 의 Claude)이 쓴 «흑 필승» · «?» 가 엔진과 평가표가
 * 보는 것과 어긋나는 곳을 짚는다. 검토 화면과 `pnpm joseki:facts --check` 가 같은 함수를 쓴다.
 *
 *   - 오류: 흑의 금수를 흑이 둔 마디(`??` 로 «둘 수 없는 수»를 보이는 갈래는 빼고) — 렌주에서 흑은 진다.
 *   - 경고: 기호(`!!` `!` · 학습자의 주 변화 ↔ `?` `??` · 함정수)와 엔진의 승률 손실이 어긋남, 해설 글의
 *     형세 주장(«흑 매우 유리» · «Black wins» …)과 엔진 흑 승률 · 평가표 등급이 어긋남, 한국어와 영어가 다른 형세를 말함.
 *
 * 엔진은 고정 깊이의 추정이라 판정이 아니다 — 그래서 금수(규칙) 말고는 경고다. 문턱은 일부러 넓다(같은 국면을
 * 다른 깊이로 보면 승률이 20%p 남짓 흔들린다).
 */

/** 좋은 수라는데 이만큼 넘게 잃으면. */
export const LOSS_BAD = 0.25;
/** 나쁜 수라는데 이만큼도 안 잃으면. */
export const LOSS_FINE = 0.05;

// ── 해설 글의 형세 주장 ────────────────────────────────────────────────

/** 흑 쪽 등급(+5 흑승 … −5 백승)과 그 문구. 긴 것부터 — «흑 거의 승»이 «흑승»보다 먼저. */
const KO: readonly [RegExp, number][] = [
  [/거의\s*승/, 4],
  [/매우\s*유리/, 3],
  [/조금\s*유리/, 2],
  [/미세\s*(하게\s*)?유리/, 1],
  [/^(이|의|에게)?\s*(필승|승리|승(?!률|부))/, 5],
  [/^(이|가)\s*이(긴|깁|겨)/, 5],
  [/^(이|에게|가)?\s*(유리|우세)/, 2],
];
const EN: readonly [RegExp, number][] = [
  [/^\s*(nearly|almost)\s+wins/, 4],
  [/^\s*(is\s+)?clearly\s+better/, 3],
  [/^\s*(is\s+)?slightly\s+better/, 2],
  [/^\s*(is\s+)?marginally\s+better/, 1],
  [/^\s*(wins|is\s+winning|has\s+a\s+(forced\s+)?win)/, 5],
  [/^\s*(is\s+)?better|^\s*has\s+the\s+(upper\s+hand|advantage)/, 2],
];
const BALANCED_KO = /동등|호각|팽팽|균형\s*잡/;
const BALANCED_EN = /\b(balanced|equal\s+position|even\s+position|roughly\s+equal)\b/i;
const NEGATED_KO = /^[^.\n]{0,6}(아니|아닙|없)/;

/**
 * 글에서 처음 나오는 형세 주장(흑 쪽 등급), 없으면 null. 마크다운의 굵게(`**`)는 지우고 본다. «흑승이 아니다»처럼
 * 바로 뒤에서 부정하면 건너뛴다.
 */
export function claimOf(text: string, lang: "ko" | "en"): number | null {
  const s = text.replace(/\*\*|__|\*/g, "");
  let best: { at: number; code: number } | null = null;
  const take = (at: number, code: number) => {
    if (!best || at < best.at) best = { at, code };
  };
  if (lang === "ko") {
    for (const m of s.matchAll(/(흑|백)/g)) {
      const rest = s.slice(m.index + 1, m.index + 16);
      for (const [re, code] of KO) {
        const hit = re.exec(rest);
        if (!hit) continue;
        // 첫 문구(«흑 거의 승» 등)는 주어 바로 뒤에서만 — «흑이 막자 백이 매우 유리» 같은 글이 흑에 붙지 않게.
        if (hit.index > 4) continue;
        if (NEGATED_KO.test(rest.slice(hit.index + hit[0].length))) break;
        take(m.index, m[1] === "흑" ? code : -code);
        break;
      }
    }
    const b = BALANCED_KO.exec(s);
    if (b) take(b.index, 0);
  } else {
    const low = s.toLowerCase();
    for (const m of low.matchAll(/\b(black|white)(?:'s)?\b/g)) {
      const rest = low.slice(m.index + m[0].length, m.index + m[0].length + 30);
      for (const [re, code] of EN) {
        if (!re.test(rest)) continue;
        take(m.index, m[1] === "black" ? code : -code);
        break;
      }
    }
    const w = /\b(a\s+)?(black|white)\s+win\b|\bwinning\s+for\s+(black|white)\b/.exec(low);
    if (w) take(w.index, (w[2] ?? w[3]) === "black" ? 5 : -5);
    const b = BALANCED_EN.exec(low);
    if (b) take(b.index, 0);
  }
  return best === null ? null : (best as { code: number }).code;
}

const claimName = (code: number) => gradeOf(code)?.ko ?? String(code);
const pct = (x: number) => Math.round(x * 100);

/** 주장(흑 쪽 등급)이 흑 승률과 어긋나나. */
function contradicts(code: number, w: number): boolean {
  if (code === 0) return Math.abs(w - 0.5) > 0.25;
  if (code >= 2) return w < 0.5;
  if (code === 1) return w < 0.4;
  if (code <= -2) return w > 0.5;
  return w > 0.6;
}

// ── 검사 ─────────────────────────────────────────────────────────────

export interface FactCheck {
  issues: Issue[];
  /** 사실과 맞대 본 마디 수. */
  checked: number;
  /** 사실이 없는 마디 수(`pnpm joseki:facts` 를 다시 돌리면 채워진다). */
  missing: number;
}

/** 대시(—, –, 띄어 쓴 -)와 이어 쓴 좌표(f10-g9-h8). 평가의 빼기표 −(U+2212)는 아니다. */
const DASHY = /[—–]|\s-\s|\b[a-o](?:1[0-5]|[1-9])-[a-o](?:1[0-5]|[1-9])\b/i;

const GOOD = new Set(["!!", "!"]);
const BAD = new Set(["?", "??"]);

function lessonIssues(courseId: string, l: Lesson, facts: FactsFile, out: FactCheck): void {
  const at = { course: courseId, lesson: l.id };
  const visit = (
    n: CurriculumNode,
    line: Move[],
    path: number[],
    parent: PositionFacts | undefined,
    main: boolean,
  ) => {
    const f = facts.positions[lineKey(line)];
    if (!f) out.missing++;
    else if (n.move) {
      out.checked++;
      const m = label(n.move).toLowerCase();
      const ply = line.length; // 이 수는 ply 번째 수
      const black = ply % 2 === 1;
      const learner = (l.quiz.side === "black") === black;

      // 금수 — 흑이 금수에 두면 렌주에서 진다. `??` 갈래로 «둘 수 없는 수»를 보이는 것은 된다.
      if (black && parent?.forbidden.includes(m) && n.mark !== "??")
        out.issues.push({
          level: "error",
          text: msg("{m} 은(는) 흑의 금수입니다(흑이 두면 집니다). 갈래로 보이려면 ?? 를 다세요"),
          vars: { m },
          ...at,
          path,
        });

      // 기호 ↔ 승률 손실
      const loss = parent ? moveLoss(parent, f) : null;
      if (loss !== null && parent) {
        const good = (n.mark && GOOD.has(n.mark)) || (main && learner && !n.mark);
        const bad = (n.mark && BAD.has(n.mark)) || n.role === "trap";
        if (good && loss > LOSS_BAD)
          out.issues.push({
            level: "warn",
            text: msg("엔진은 {m} 이(가) 승률을 {p}%p 잃는다고 봅니다(엔진 최선 {best})"),
            vars: { m, p: pct(loss), best: parent.best ?? "?" },
            ...at,
            path,
          });
        else if (bad && (loss < LOSS_FINE || parent.best === m))
          out.issues.push({
            level: "warn",
            text: msg("나쁜 수로 적었지만 엔진은 {m} 을(를) 최선과 거의 같게 봅니다(손실 {p}%p)"),
            vars: { m, p: pct(Math.max(0, loss)) },
            ...at,
            path,
          });
      }
    }

    // 글 모양 — 대시와 이어 쓴 좌표(f10-g9-h8)는 학습자가 읽기 어렵다. «위쪽으로 셋»처럼 풀어 쓴다.
    const both = [
      textOf(n.comment, "ko"),
      typeof n.comment === "object" ? (n.comment.en ?? "") : "",
    ];
    if (both.some((t) => DASHY.test(t)))
      out.issues.push({
        level: "warn",
        text: msg("해설에 대시나 이어 쓴 좌표가 있습니다. 방향과 모양으로 풀어 쓰세요"),
        ...at,
        path,
      });

    // 해설 글의 형세 주장
    if (f) {
      const ko = claimOf(textOf(n.comment, "ko"), "ko");
      const enText = typeof n.comment === "object" ? (n.comment.en ?? "") : "";
      const en = enText ? claimOf(enText, "en") : null;
      if (ko !== null && en !== null && Math.sign(ko) !== Math.sign(en))
        out.issues.push({
          level: "warn",
          text: msg("한국어 해설은 «{a}», 영어 해설은 «{b}» 라고 합니다"),
          vars: { a: claimName(ko), b: claimName(en) },
          ...at,
          path,
        });
      const claim = ko ?? en;
      if (claim !== null && f.winrate !== undefined && contradicts(claim, f.winrate))
        out.issues.push({
          level: "warn",
          text: msg("해설은 «{c}» 이지만 엔진은 흑 승률 {p}% 로 봅니다"),
          vars: { c: claimName(claim), p: pct(f.winrate) },
          ...at,
          path,
        });
      if (
        claim !== null &&
        f.grade !== undefined &&
        Math.sign(claim) !== Math.sign(f.grade) &&
        Math.abs(claim - f.grade) >= 2
      )
        out.issues.push({
          level: "warn",
          text: msg("해설은 «{c}» 이지만 평가표는 «{g}» 입니다"),
          vars: { c: claimName(claim), g: claimName(f.grade) },
          ...at,
          path,
        });
    }

    n.children.forEach((k, i) => visit(k, [...line, k.move!], [...path, i], f, main && i === 0));
  };
  visit(l.root, [], [], undefined, true);
}

/** 커리큘럼(또는 그 일부 레슨)의 해설을 사실과 맞댄다. 사실이 없으면 빈 결과. */
export function factIssues(
  file: CurriculumFile,
  facts: FactsFile | null,
  only?: ReadonlySet<string>,
): FactCheck {
  const out: FactCheck = { issues: [], checked: 0, missing: 0 };
  if (!facts) return out;
  for (const c of file.courses)
    for (const l of c.lessons) if (!only || only.has(l.id)) lessonIssues(c.id, l, facts, out);
  return out;
}
