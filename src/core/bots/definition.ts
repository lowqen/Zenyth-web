/**
 * 봇 정의(docs/봇-대국-설계.md §3.7). JSON 한 개가 봇 하나다. `target` 은 사람이 정하고,
 * `rating` · `ratingCi` · `colorTheta` 는 아레나가 쓴다(§4.4).
 */
export type BotTier = "L" | "M" | "H";
export type BotCategory =
  "intro" | "beginner" | "intermediate" | "advanced" | "master" | "adaptive" | "style" | "engine";
export type LineEvent = "greet" | "goodMove" | "blunder" | "threat" | "win" | "lose" | "draw";

/** 지각 실수(§3.4). 확률은 «그 종류의 위협을 한 번 맞았을 때 못 볼 확률»의 바탕값이다. */
export interface LapseParams {
  rates: {
    /** 바로 생긴 4(입문만 0 보다 크다). */
    four: number;
    openThree: number;
    splitThree: number;
    /** 모양 없이 엔진 평가만 크게 기운 간접 위협(M 구간). */
    indirect: number;
  };
  /** 대각선 위협이면 곱한다. */
  diagonalFactor: number;
  /** 한 수로 두 줄 이상에 위협이 생겼으면 곱한다. */
  multiFactor: number;
  /** 위협이 봇의 직전 수 근처(거리 2 안)에서 생겼으면 곱한다. 보통 1 보다 작다(잘 보여서 덜 놓친다). */
  nearFactor: number;
  /** 전체 크기. 세기 손잡이(theta)가 움직인다. */
  scale: number;
  /** 한 판에 허용하는 지각 실수 수. */
  perGame: number;
  /** 간접 위협으로 보는 평가 하락(ev). */
  swingThreshold: number;
}

export interface BotSkill {
  theta: number;
  /** 엔진 노드 상한(M · H). */
  nodes: number;
  /** 엔진 후보 수(M · H). */
  nbest: number;
  /** Regan 선택의 s · c. M · H 는 돌 20개일 때의 값이고 수 번호 곡선(`select.ts` 의 `skillAtPly`)을 곱한다. */
  s: number;
  c: number;
  /** 승리 수순 시야(공격하는 쪽의 수). 소수면 판마다 위 · 아래 정수로 뽑는다. `null` 이면 다 본다. */
  vcfVision: number | null;
  lapse: LapseParams;
}

export interface BotStyle {
  attack: number;
  defense: number;
  center: number;
  /** 백의 금수 함정 선호(B4 에서 쓴다). */
  trap: number;
  /** 스타일을 곱할 손실 한도(승률 로짓). */
  window: number;
}

export interface BotDefinition {
  id: string;
  /** 정의가 바뀌면 올린다. 판 기록이 이 번호를 남겨 레이팅을 다시 계산한다(§7.2). */
  version: number;
  name: { ko: string; en: string };
  category: BotCategory;
  tier: BotTier;
  /** 이니셜 원의 색. */
  color: string;
  target: number;
  rating: number | null;
  ratingCi: number | null;
  skill: BotSkill;
  colorTheta?: { freeRenjuBlack: number; freeRenjuWhite: number };
  style: BotStyle;
  book?: { from: string; depth: number };
  think: { minMs: number; maxMs: number };
  lines: Partial<Record<LineEvent, string[]>>;
}

export const NO_LAPSE: LapseParams = {
  rates: { four: 0, openThree: 0, splitThree: 0, indirect: 0 },
  diagonalFactor: 1,
  multiFactor: 1,
  nearFactor: 1,
  scale: 0,
  perGame: 0,
  swingThreshold: 400,
};

const TIERS: readonly BotTier[] = ["L", "M", "H"];
const CATEGORIES: readonly BotCategory[] = [
  "intro",
  "beginner",
  "intermediate",
  "advanced",
  "master",
  "adaptive",
  "style",
  "engine",
];
const EVENTS: readonly LineEvent[] = [
  "greet",
  "goodMove",
  "blunder",
  "threat",
  "win",
  "lose",
  "draw",
];

type Issues = string[];
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function needNum(
  o: Record<string, unknown>,
  k: string,
  at: string,
  out: Issues,
  min = -Infinity,
  max = Infinity,
) {
  const v = o[k];
  if (!num(v)) out.push(`${at}${k}: 숫자가 아니에요`);
  else if (v < min || v > max) out.push(`${at}${k}: ${min}~${max} 범위를 벗어났어요 (${v})`);
}

/** 정의 JSON 검사. 문제가 없으면 빈 배열. 문구는 개발자용이라 번역하지 않는다. */
export function botIssues(x: unknown): string[] {
  const out: Issues = [];
  if (!isObj(x)) return ["정의가 객체가 아니에요"];
  if (typeof x.id !== "string" || !/^[a-z0-9-]+$/.test(x.id))
    out.push("id: 소문자 · 숫자 · - 만 써요");
  needNum(x, "version", "", out, 1);
  if (!isObj(x.name) || typeof x.name.ko !== "string" || typeof x.name.en !== "string")
    out.push("name: { ko, en } 이 필요해요");
  if (!CATEGORIES.includes(x.category as BotCategory)) out.push("category: 알 수 없는 분류예요");
  if (!TIERS.includes(x.tier as BotTier)) out.push("tier: L · M · H 중 하나예요");
  if (typeof x.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(x.color))
    out.push("color: #rrggbb 예요");
  needNum(x, "target", "", out, 0, 4000);
  for (const k of ["rating", "ratingCi"] as const)
    if (x[k] !== null && !num(x[k])) out.push(`${k}: 숫자나 null 이에요`);
  if (!isObj(x.skill)) out.push("skill: 객체가 필요해요");
  else {
    const s = x.skill;
    needNum(s, "theta", "skill.", out);
    needNum(s, "nodes", "skill.", out, 1);
    needNum(s, "nbest", "skill.", out, 1, 40);
    needNum(s, "s", "skill.", out, 0.001, 100);
    needNum(s, "c", "skill.", out, 0.1, 10);
    if (s.vcfVision !== null) needNum(s, "vcfVision", "skill.", out, 0, 225);
    if (!isObj(s.lapse)) out.push("skill.lapse: 객체가 필요해요");
    else {
      const l = s.lapse;
      if (!isObj(l.rates)) out.push("skill.lapse.rates: 객체가 필요해요");
      else
        for (const k of ["four", "openThree", "splitThree", "indirect"])
          needNum(l.rates, k, "skill.lapse.rates.", out, 0, 1);
      needNum(l, "diagonalFactor", "skill.lapse.", out, 0, 10);
      needNum(l, "multiFactor", "skill.lapse.", out, 0, 10);
      needNum(l, "nearFactor", "skill.lapse.", out, 0, 10);
      needNum(l, "scale", "skill.lapse.", out, 0, 10);
      needNum(l, "perGame", "skill.lapse.", out, 0, 50);
      needNum(l, "swingThreshold", "skill.lapse.", out, 0);
    }
  }
  if (!isObj(x.style)) out.push("style: 객체가 필요해요");
  else
    for (const k of ["attack", "defense", "center", "trap"])
      needNum(x.style, k, "style.", out, -5, 5);
  if (isObj(x.style)) needNum(x.style, "window", "style.", out, 0, 5);
  if (!isObj(x.think)) out.push("think: 객체가 필요해요");
  else {
    needNum(x.think, "minMs", "think.", out, 0, 60_000);
    needNum(x.think, "maxMs", "think.", out, 0, 60_000);
    if (num(x.think.minMs) && num(x.think.maxMs) && x.think.minMs > x.think.maxMs)
      out.push("think: minMs 가 maxMs 보다 커요");
  }
  if (!isObj(x.lines)) out.push("lines: 객체가 필요해요");
  else
    for (const [k, v] of Object.entries(x.lines)) {
      if (!EVENTS.includes(k as LineEvent)) out.push(`lines.${k}: 알 수 없는 상황이에요`);
      else if (!Array.isArray(v) || v.some((s) => typeof s !== "string"))
        out.push(`lines.${k}: 글 배열이에요`);
    }
  if (x.book !== undefined) {
    if (!isObj(x.book) || typeof x.book.from !== "string") out.push("book: { from, depth } 예요");
    else needNum(x.book, "depth", "book.", out, 0, 30);
  }
  if (x.colorTheta !== undefined) {
    if (!isObj(x.colorTheta)) out.push("colorTheta: 객체예요");
    else {
      needNum(x.colorTheta, "freeRenjuBlack", "colorTheta.", out);
      needNum(x.colorTheta, "freeRenjuWhite", "colorTheta.", out);
    }
  }
  return out;
}

export function parseBot(x: unknown): BotDefinition {
  const issues = botIssues(x);
  if (issues.length) throw new Error(`봇 정의 오류: ${issues.join("; ")}`);
  return x as BotDefinition;
}
