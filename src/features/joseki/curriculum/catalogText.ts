import {
  mainLine,
  type Course,
  type CourseKind,
  type Level,
} from "../../../core/curriculum/schema";
import { indexOfAbbr, nameOf, NONSTD } from "../../../core/opening/opening26";
import { msg } from "../../../i18n/i18n";

/** 정석 홈의 말 · 작은 계산 — 수준 · 유형 · 관점 이름, 카드 요약, 주형 이름, 썸네일 수순. */

export const LEVEL_LABEL: Record<Level, string> = {
  beginner: msg("입문"),
  intermediate: msg("중급"),
  advanced: msg("고급"),
};

export const KIND_LABEL: Record<CourseKind, string> = {
  guide: msg("초보 가이드"),
  winning: msg("필승 주형"),
  balanced: msg("동등 주형"),
  trap: msg("함정·응징"),
  defense: msg("백 방어"),
  free: msg("자유 주제"), // «자유»는 이미 자유룰(Freestyle)의 열쇠다
};

export const SIDE_LABEL = { black: msg("흑 관점"), white: msg("백 관점") } as const;

/** 카드에 쓸 한 줄 — 마크다운 기호를 걷고 줄을 잇는다(두 줄 넘으면 CSS 가 자른다). */
export const plain = (md: string) =>
  md
    .replace(/[*_`#>]/g, "")
    .replace(/\s*\n+\s*/g, " ")
    .trim();

/** 주형 이름 — «화월»(영어 화면은 «Kagetsu»). 모르는 약호는 그대로. */
export function openingName(abbr: string): string {
  const i = indexOfAbbr(abbr);
  return i === NONSTD ? abbr : nameOf(i);
}

/** 카드 · 머리의 썸네일 수순 — 아직 안 한 첫 레슨, 없으면 첫 레슨의 주 변화. */
export function thumbOf(c: Course, progress: Readonly<Record<string, unknown>> = {}) {
  const l = c.lessons.find((x) => !progress[x.id]) ?? c.lessons[0];
  return l ? mainLine(l.root) : [];
}
