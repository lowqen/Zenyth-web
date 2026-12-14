/**
 * 봇 정의(docs/봇-대국-설계.md §3.7). JSON 한 개가 봇 하나다. `target` 은 사람이 정하고,
 * `rating` · `ratingCi` 는 아레나가 쓴다(§4.4).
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
  /** Regan 선택의 s · c. M · H 는 노드 수에 맞춰 정한 값이다(§3.5) — 사람 기보의 값을 그대로 쓰면 탐색 실수가 두 번 든다. */
  s: number;
  c: number;
  /** 승리 수순 시야(공격하는 쪽의 수). 소수면 판마다 위 · 아래 정수로 뽑는다. `null` 이면 다 본다. */
  vcfVision: number | null;
  lapse: LapseParams;
  /**
   * 패배 가드(§3.6, B4 마감). 켜면 둔 수가 시야 안의 패배(`-M`)인 후보는 안전한 후보가 하나라도 있으면 아예 고르지 않고,
   * 공격하는 쪽 3수 안의 패배는 시야와 상관없이 보며, 모든 후보가 지는 판에서는 오래 버티는 수를 강하게 고른다.
   * 사람 1500 이상의 봇만 켠다 — 그 아래는 이런 실수도 그 세기의 몫이다.
   */
  lossGuard?: boolean;
  /**
   * 중반 확인 읽기(2026-12-13 체감 진단, §3.6). 초반 가드 뒤에 엔진 1순위가 아닌 수를 고르면 그 수를 두고 다시 읽어
   * (`policy.ts` 의 `MID_GUARD`), 봇의 최선보다 `maxLoss`(승률 로짓) 넘게 나쁘면 `keep` 확률로만 그대로 두고 아니면
   * 버리고 다시 고른다. 후보를 한 번에 얕게 읽어(multipv) «조금 나쁜 수»로 보인 판 끝내는 수를, 사람이 중반에 판을
   * 터뜨리는 비율만큼만 남긴다. M · H 엔진 봇만. 2026-12-14 부터 봇의 최선도 같은 노드로 두고 읽어 같은 잣대로 견준다.
   */
  midGuard?: { maxLoss: number; keep: number };
  /**
   * 초반 확인 읽기(2026-12-14 전수 조사). 초반 가드 구간(`OPENING_GUARD.plies` 앞)에서 거리 조건을 지킨 수 중 고른 수와
   * 봇의 최선을 두고 다시 읽어 견주는 한도와 그래도 두는 확률이다. 없으면 `OPENING_GUARD.maxLoss` 와 0(늘 거름).
   * 같은 레이팅 사람의 초반(6 · 8수) 손실에 맞춘다 — 거리 조건(엉뚱한 곳에 두지 않음)은 이 값과 상관없이 늘 지킨다.
   */
  openGuard?: { maxLoss: number; keep: number };
}

export interface BotStyle {
  attack: number;
  defense: number;
  center: number;
  /**
   * 백의 금수 함정 선호. 0 이 아니면 봇이 백일 때 손실이 작은 후보마다 «두고 난 뒤 흑의 금수 자리»를 엔진에 물어,
   * 흑이 막아야 할 자리나 그 수 가까이를 금수로 만드는 수를 더 자주 둔다(`policy.ts` 의 `trapScore`).
   */
  trap: number;
  /** 스타일을 곱할 손실 한도(승률 로짓). */
  window: number;
}

/** 한 상황의 말 한 줄. 화면 언어에 맞는 쪽을 보인다. */
export interface BotLine {
  ko: string;
  en: string;
}

/**
 * 오프닝 북(§3.3). 재료는 RenjuNet 기보의 10수 나무(`content/bots/human-openings.json`)다. 그 레이팅대 사람이 실제로
 * 많이 둔 수를 많이 둔다.
 */
export interface BotBook {
  from: "renjunet";
  /** 판 위 돌이 이 수보다 적을 때만 북을 따른다. 나무가 10수라 10 이 끝이다. */
  depth: number;
  /** 빈도를 볼 레이팅대(0 ~ 3, 1800 · 2100 · 2400 에서 나뉨). 없으면 봇 레이팅의 대. */
  band?: number;
  /** 빈도의 지수. 1 이면 사람 빈도 그대로, 0 이면 나무의 수를 고르게, 음수면 드문 수를 더 자주. 없으면 1. */
  temperature?: number;
  /**
   * 공식 정석(배포 커리큘럼, `content/bots/joseki-book.json`)의 수순 위에 있을 때 정석의 다음 수를 둘 확률(0 ~ 1).
   * 없으면 0. 정석 밖이거나 정석의 다음 수가 없으면 사람 기보 나무로 간다.
   */
  joseki?: number;
}

/**
 * 아레나가 쓰는 측정 기록(`scripts/arena/roster-fit.ts`). `defHash` 는 세기에 닿는 칸(tier · skill · style · book)의
 * 해시다. 정의를 바꾸고 다시 재지 않으면 시험이 막는다.
 */
export interface BotMeasured {
  defHash: string;
  /** 아레나 레이팅(2000 기준)과 1σ(앵커의 오차 포함). */
  arena: number;
  arenaSe: number;
  games: number;
  /** 대국 엔진(배포 WASM)의 SHA-256. */
  engine: string;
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
  style: BotStyle;
  book?: BotBook;
  think: { minMs: number; maxMs: number };
  lines: Partial<Record<LineEvent, BotLine[]>>;
  /** 고르는 화면의 한 줄 소개. */
  blurb?: BotLine;
  /** 세기 칸을 어디서 가져와 무엇을 바꿨나(사람이 읽는 메모). */
  basis?: string;
  measured?: BotMeasured;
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
    if (s.lossGuard !== undefined && typeof s.lossGuard !== "boolean")
      out.push("skill.lossGuard: 참 · 거짓이에요");
    for (const k of ["midGuard", "openGuard"] as const)
      if (s[k] !== undefined) {
        if (!isObj(s[k])) out.push(`skill.${k}: 객체가 필요해요`);
        else {
          needNum(s[k], "maxLoss", `skill.${k}.`, out, 0.05, 20);
          needNum(s[k], "keep", `skill.${k}.`, out, 0, 1);
        }
      }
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
  const isLine = (v: unknown) =>
    isObj(v) && typeof v.ko === "string" && typeof v.en === "string" && v.ko !== "" && v.en !== "";
  if (!isObj(x.lines)) out.push("lines: 객체가 필요해요");
  else
    for (const [k, v] of Object.entries(x.lines)) {
      if (!EVENTS.includes(k as LineEvent)) out.push(`lines.${k}: 알 수 없는 상황이에요`);
      else if (!Array.isArray(v) || v.length === 0 || !v.every(isLine))
        out.push(`lines.${k}: { ko, en } 배열이에요`);
    }
  if (x.blurb !== undefined && !isLine(x.blurb)) out.push("blurb: { ko, en } 예요");
  if (x.book !== undefined) {
    if (!isObj(x.book) || x.book.from !== "renjunet") out.push('book.from: "renjunet" 이에요');
    else {
      needNum(x.book, "depth", "book.", out, 0, 10);
      if (x.book.band !== undefined) needNum(x.book, "band", "book.", out, 0, 3);
      if (x.book.temperature !== undefined) needNum(x.book, "temperature", "book.", out, -3, 3);
      if (x.book.joseki !== undefined) needNum(x.book, "joseki", "book.", out, 0, 1);
    }
  }
  if (x.measured !== undefined) {
    const m = x.measured;
    if (!isObj(m) || typeof m.defHash !== "string" || typeof m.engine !== "string")
      out.push("measured: { defHash, arena, arenaSe, games, engine } 예요");
    else {
      needNum(m, "arena", "measured.", out);
      needNum(m, "arenaSe", "measured.", out, 0);
      needNum(m, "games", "measured.", out, 0);
    }
  }

  return out;
}

/** 키 순서와 무관한 JSON(해시용). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isObj(v))
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/**
 * 세기에 닿는 칸(tier · skill · style · book)의 해시(32비트 FNV-1a 두 벌, 16자리). 이름 · 색 · 말 · 생각 시간은 수를
 * 바꾸지 않아 넣지 않는다. 생각 시간은 난수를 늘 같은 수만큼 뽑아서 바꿔도 수순이 그대로다.
 */
export function strengthHash(b: BotDefinition): string {
  const text = stable({ tier: b.tier, skill: b.skill, style: b.style, book: b.book });
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c ^ (h1 >>> 7), 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

export function parseBot(x: unknown): BotDefinition {
  const issues = botIssues(x);
  if (issues.length) throw new Error(`봇 정의 오류: ${issues.join("; ")}`);
  return x as BotDefinition;
}
