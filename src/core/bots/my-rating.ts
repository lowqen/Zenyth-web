import calibrationJson from "../../../content/bots/arena-calibration.json";
import colorJson from "../../../content/bots/color-advantage.json";
import scaleJson from "../../../content/bots/arena-scale.json";
import { fromKey, moveKey } from "../model/move";
import { tf } from "../model/pos-key";

/**
 * 내 렌주 레이팅 추정(docs/봇-대국-설계.md §7.2). 봇 대국 기록으로 «대회에 나가면 rating.renju.net 에서 받을 레이팅»을
 * 오차 범위와 함께 낸다. 계산은 rating.renju.net 과 같은 Whole History Rating(`wind23/whr_renju` 의 렌주 설정: w2 19.3,
 * 첫날 가상 무승부 2판, 기준 1900)이다. 상대인 봇의 레이팅은 아는 값이라 움직이는 건 나 하나다.
 *
 * 이 파일은 순수 계산만 한다(저장소 · 화면 없음). 앱과 모의 시험(`scripts/arena/my-rating-sim.ts`)이 같은 코드를 쓴다.
 */

/** WHR 의 하루 분산(Elo²). */
export const WHR_W2 = 19.3;
/** 첫날의 가상 대국(기준 레이팅 상대 무승부) 수. */
export const VIRTUAL_GAMES = 2;
/** 가상 대국 상대의 레이팅(rating.renju.net 의 표시 기준). */
export const PRIOR_RATING = 1900;
/** 같은 봇과 k번째 판의 무게 `1 / (1 + (k − 1) / BOT_DECAY)`. */
export const BOT_DECAY = 8;
/** 같은 계열의 다른 봇과 둔 판이 쌓이면 반만큼 느리게 줄인다. */
export const FAMILY_DECAY = 16;
/**
 * 같은 봇과 처음 이만큼이 같은 판(여덟 대칭 포함)이 되풀이되면 무게를 크게 줄인다. 한쪽이 그보다 짧게 끝났으면 짧은
 * 쪽 전체를 비교한다 — 다만 `REPEAT_MIN` 수 이상일 때만(같은 함정으로 짧게 이기는 판을 잡는다).
 */
export const REPEAT_PLIES = 15;
export const REPEAT_MIN = 9;
export const REPEAT_WEIGHT = 0.2;

/**
 * «추정 중»이 풀리는 조건(§7.2 «확정 조건», 2026-12-18 바꿈). 범위는 **내 몫**(판수 · 봇 레이팅, 둘수록 줄어요)만 보고,
 * 척도 몫(모두에게 같고 판으로는 줄지 않아요)은 따로 보여요. 내 몫의 한계는 «판을 끝없이 더 둬도 전체 범위가
 * `slack` 배 넘게 줄지 않는» 크기, 곧 √(slack² − 1) × 척도 몫을 [ownMin, ownMax] 로 자른 값이에요. 모의 시험에서 이
 * 기준(1.2)이 판수 중앙 22~40판으로, 1.15 보다 판이 약 30% 적고 전체 범위는 약 5% 넓을 뿐이었어요.
 */
export const CONFIRM = {
  games: 10,
  distinctBots: 5,
  nearBots: 3,
  nearRange: 200,
  slack: 1.2,
  ownMin: 120,
  ownMax: 160,
};

/** 이 레이팅에서 확정에 필요한 내 몫(판수 · 봇)의 95% 반폭 상한. 척도 몫은 늘 앱의 값(`scaleCi95`)으로 잰다. */
export function ownLimit(rating: number): number {
  const k = Math.sqrt(CONFIRM.slack ** 2 - 1);
  return Math.min(CONFIRM.ownMax, Math.max(CONFIRM.ownMin, k * scaleCi95(rating)));
}

const Q = Math.LN10 / 400;
const DAY_MS = 86_400_000;
const sig = (x: number) => 1 / (1 + Math.exp(-x));

/** 레이팅 추정에 쓰는 판 하나 — `BotGameRow` 의 일부와 같은 모양이다. */
export interface MyGame {
  date: number;
  botId: string;
  botVersion: number;
  engineSha: string;
  rule: "renju" | "taraguchi10";
  opening: string | null;
  humanColor: "black" | "white";
  score: number;
  mode: string;
  hints: number;
  undos: number;
  moves: readonly number[];
  /** 끝난 판을 무르고 이어 둔 끝(첫 끝이 따로 있다). */
  continued?: boolean;
  /** 블라인드 변형(B6)으로 둔 판(보인 최근 수의 개수). 돌이 안 보여 세기가 달라서 넣지 않는다. */
  blind?: number;
}

/** 추정에 필요한 봇의 값. 레이팅은 화면에 보이는 값(교정 포함)이다. */
export interface BotInfo {
  id: string;
  version: number;
  rating: number;
  /** 아레나 측정의 95% 범위(반폭). */
  ci95: number;
  /** 같은 계열 — 같은 약점을 나누는 봇끼리(입문 봇 다섯 · 같은 스타일). */
  family: string;
  /** 판 안에서 세기가 변하는 봇(적응형) — 추정에 넣지 않는다. */
  adaptive?: boolean;
}

export type BotLookup = (id: string) => BotInfo | undefined;

export type Exclusion =
  | "help"
  | "custom"
  | "blind"
  | "continued"
  | "retired"
  | "adaptive"
  | "unknownBot"
  | "version"
  | "engine";

/** 넣지 않는 까닭, 넣으면 null(§7.2 «어떤 판을 넣나»). */
export function exclusionOf(
  g: MyGame,
  bot: BotInfo | undefined,
  engineSha: string,
): Exclusion | null {
  if (g.mode === "custom") return "custom";
  if (g.hints > 0 || g.undos > 0) return "help";
  if (g.blind !== undefined) return "blind";
  if (g.continued) return "continued";
  // 뺀 RIF 개시(흑이 세 수를 놓기만 하고 교환 · 5수 제시가 없었다 — 흑이 필승 주형을 고를 수 있었다).
  if (g.rule === "renju" && g.opening === "rif") return "retired";
  if (!bot) return "unknownBot";
  if (bot.adaptive) return "adaptive";
  if (bot.version !== g.botVersion) return "version";
  if (g.engineSha !== engineSha) return "engine";
  return null;
}

interface AdvBand {
  from: number;
  to: number;
  use: number;
}
type AdvKind = "free" | "swapFirst" | "t10";

/** 첫 수가 봇이 동전 없이 교환하는 안쪽 칸인가(`swapAfterFirstMove` 와 같은 칸). */
function innerFirst(key: number | undefined): boolean {
  if (key === undefined) return false;
  const m = fromKey(key, BOARD);
  const x = Math.min(m.x, BOARD - 1 - m.x);
  const y = Math.min(m.y, BOARD - 1 - m.y);
  return x > 1 && y > 1 && x + y > 5;
}
const ADV = colorJson as unknown as Record<AdvKind, { bands: AdvBand[] }>;

/**
 * 흑을 쥔 쪽의 이점(레이팅). 4단계 P4(`content/bots/color-advantage.json`, `scripts/arena/p4.ts`)가 자유 렌주 · 첫 수 이후
 * 교환 · 타라구치-10 마다 레이팅대별로 잰 값의 `use`(95% 범위가 0 을 걸치면 0)다. 기준 대국(균형 개시)은 0 이다.
 * 레이팅대는 봇의 표시 레이팅으로 고른다.
 *
 * 첫 수 이후 교환은 아레나가 가장자리(h2) 첫 수만 쟀다. 사람이 흑으로 첫 수를 안쪽에 두면 봇이 교환해서
 * (`swapAfterFirstMove`) 봇이 그 돌로 흑을 쥐니, 그 판은 자유 렌주 값을 쓴다. 가운데가 아닌 안쪽 첫 수에도 가운데 첫 수로
 * 잰 값을 쓰는 건 짐작이다. 동전으로 정하는 경계 두 칸과 가장자리 쪽 첫 수는 h2 값이다.
 */
export function blackAdvantage(
  g: Pick<MyGame, "rule" | "opening" | "moves">,
  botRating: number,
): number {
  const kind: AdvKind | null =
    g.rule === "taraguchi10"
      ? "t10"
      : g.opening === "none"
        ? "free"
        : g.opening === "swapFirst"
          ? innerFirst(g.moves[0])
            ? "free"
            : "swapFirst"
          : null;
  if (!kind) return 0;
  const bands = ADV[kind].bands;
  const b = bands.find((x) => botRating >= x.from && botRating < x.to) ?? bands.at(-1)!;
  return b.use;
}

interface ScaleBand {
  display: number;
  ci95: number;
}
const SCALE = scaleJson as unknown as { band: ScaleBand[]; humanRange: [number, number] };

interface Calibration {
  participants: number;
  shift: number;
  shiftSe: number | null;
  slope: number;
  pivot: number;
}
export const CALIBRATION = calibrationJson as unknown as Calibration;

/** 사람 기보가 닿는 표시 레이팅 범위(그 밖은 늘인 추정). */
export const HUMAN_RANGE: readonly [number, number] = SCALE.humanRange;

/**
 * 척도 자체의 95% 오차(§4.1). 기준 사람 대국으로 교정했으면 그 오차, 아니면 1차 보정 표를 잇는다. 표 밖(1400 아래)은
 * 끝값을 그대로 쓴다 — 그 구간은 «늘인 추정»이라고 따로 밝힌다.
 */
export function scaleCi95(rating: number): number {
  if (CALIBRATION.participants > 0 && CALIBRATION.shiftSe !== null)
    return 1.96 * CALIBRATION.shiftSe;
  const b = SCALE.band;
  if (rating <= b[0]!.display) return b[0]!.ci95;
  for (let i = 1; i < b.length; i++) {
    const lo = b[i - 1]!;
    const hi = b[i]!;
    if (rating <= hi.display)
      return lo.ci95 + ((hi.ci95 - lo.ci95) * (rating - lo.display)) / (hi.display - lo.display);
  }
  return b.at(-1)!.ci95;
}

/** 넣는 판 하나와 그 무게. */
export interface CountedGame {
  game: MyGame;
  bot: BotInfo;
  weight: number;
  /** 같은 봇과 처음 15수가 같은 판이 앞에 있었다. */
  repeat: boolean;
  /** 내 쪽에서 본 흑백 이점(내가 흑이면 +). */
  advantage: number;
  day: number;
}

/**
 * 그 시각의 **이 기기 달력** 날짜 번호(1970-01-01 = 0). UTC 로 끊으면 한국에서는 오전 9시에 날짜가 바뀌어 저녁에 둔
 * 판과 다음 날 아침 판이 같은 날이 된다. 번호 × 하루를 UTC 로 읽으면 그 달력 날짜다(`MyRating` 의 날짜 글).
 */
export const dayOf = (ms: number): number =>
  Math.floor((ms - new Date(ms).getTimezoneOffset() * 60_000) / DAY_MS);

const BOARD = 15;
/** 처음 `REPEAT_PLIES` 수(한쪽이 짧으면 그만큼, `REPEAT_MIN` 이상)가 여덟 대칭 중 하나로 같은가. */
export function samePrefix(a: readonly number[], b: readonly number[]): boolean {
  const n = Math.min(REPEAT_PLIES, a.length, b.length);
  if (n < REPEAT_MIN) return false;
  for (let t = 0; t < 8; t++) {
    let ok = true;
    for (let i = 0; i < n && ok; i++)
      ok = moveKey(tf(t, BOARD, fromKey(a[i]!, BOARD)), BOARD) === b[i];
    if (ok) return true;
  }
  return false;
}

/** 넣을 판을 고르고 무게를 단다(§7.2 «한 봇만 파고들어 부풀리기 막기»). 날짜 순이다. */
export function weighGames(
  games: readonly MyGame[],
  lookup: BotLookup,
  engineSha: string,
): { counted: CountedGame[]; excluded: Partial<Record<Exclusion, number>> } {
  const excluded: Partial<Record<Exclusion, number>> = {};
  const counted: CountedGame[] = [];
  const perBot = new Map<string, number>();
  const perFamily = new Map<string, number>();
  const prefixes = new Map<string, MyGame[]>();
  for (const g of [...games].sort((a, b) => a.date - b.date)) {
    const bot = lookup(g.botId);
    const why = exclusionOf(g, bot, engineSha);
    if (why || !bot) {
      excluded[why ?? "unknownBot"] = (excluded[why ?? "unknownBot"] ?? 0) + 1;
      continue;
    }
    const k = (perBot.get(bot.id) ?? 0) + 1;
    const famOther = (perFamily.get(bot.family) ?? 0) - (k - 1);
    perBot.set(bot.id, k);
    perFamily.set(bot.family, (perFamily.get(bot.family) ?? 0) + 1);
    const seen = prefixes.get(bot.id) ?? [];
    const repeat = seen.some((p) => samePrefix(p.moves, g.moves));
    seen.push(g);
    prefixes.set(bot.id, seen);
    const weight =
      (1 / (1 + (k - 1) / BOT_DECAY)) *
      (1 / (1 + Math.max(0, famOther) / FAMILY_DECAY)) *
      (repeat ? REPEAT_WEIGHT : 1);
    const a = blackAdvantage(g, bot.rating);
    counted.push({
      game: g,
      bot,
      weight,
      repeat,
      advantage: g.humanColor === "black" ? a : -a,
      day: dayOf(g.date),
    });
  }
  return { counted, excluded };
}

/** 하루의 레이팅과 그 판수 몫의 1σ(Elo). */
export interface WhrDay {
  day: number;
  rating: number;
  sd: number;
}

/**
 * 한 사람의 WHR(Coulom 2008). 하루마다의 레이팅을 위너 과정으로 잇고, 뉴턴법(삼중대각 헤세)으로 사후 최빈값을 푼다.
 * `sd` 는 그날 레이팅의 사후 표준편차다(헤세 역행렬의 대각).
 */
export function whrFit(counted: readonly CountedGame[]): WhrDay[] {
  if (counted.length === 0) return [];
  const days = [...new Set(counted.map((c) => c.day))].sort((a, b) => a - b);
  const index = new Map(days.map((d, i) => [d, i]));
  const n = days.length;
  const byDay: { w: number; s: number; o: number }[][] = days.map(() => []);
  for (const c of counted)
    byDay[index.get(c.day)!]!.push({
      w: c.weight,
      s: c.game.score,
      o: (c.bot.rating - c.advantage) * Q,
    });
  const o0 = PRIOR_RATING * Q;
  // 하루 사이의 분산(자연 단위).
  const s2 = days.slice(1).map((d, i) => WHR_W2 * Q * Q * (d - days[i]!));
  const r = new Array<number>(n).fill(o0);
  const diag = new Array<number>(n);
  const off = new Array<number>(Math.max(0, n - 1));
  const grad = new Array<number>(n);

  const build = () => {
    for (let i = 0; i < n; i++) {
      let g = 0;
      let h = 0;
      for (const x of byDay[i]!) {
        const p = sig(r[i]! - x.o);
        g += x.w * (x.s - p);
        h += x.w * p * (1 - p);
      }
      if (i === 0) {
        const p = sig(r[0]! - o0);
        g += VIRTUAL_GAMES * (0.5 - p);
        h += VIRTUAL_GAMES * p * (1 - p);
      }
      grad[i] = g;
      diag[i] = h;
    }
    for (let i = 0; i < n - 1; i++) {
      const d = (r[i + 1]! - r[i]!) / s2[i]!;
      grad[i] = grad[i]! + d;
      grad[i + 1] = grad[i + 1]! - d;
      diag[i] = diag[i]! + 1 / s2[i]!;
      diag[i + 1] = diag[i + 1]! + 1 / s2[i]!;
      off[i] = -1 / s2[i]!;
    }
  };

  for (let it = 0; it < 200; it++) {
    build();
    // M δ = grad, M = −H(대칭 양정치, 삼중대각) — 토머스 알고리즘.
    const c = new Array<number>(n);
    const dd = new Array<number>(n);
    let den = diag[0]!;
    c[0] = n > 1 ? off[0]! / den : 0;
    dd[0] = grad[0]! / den;
    for (let i = 1; i < n; i++) {
      den = diag[i]! - off[i - 1]! * c[i - 1]!;
      c[i] = i < n - 1 ? off[i]! / den : 0;
      dd[i] = (grad[i]! - off[i - 1]! * dd[i - 1]!) / den;
    }
    const step = new Array<number>(n);
    step[n - 1] = dd[n - 1]!;
    for (let i = n - 2; i >= 0; i--) step[i] = dd[i]! - c[i]! * step[i + 1]!;
    let worst = 0;
    for (let i = 0; i < n; i++) {
      const s = Math.max(-1, Math.min(1, step[i]!));
      r[i] = r[i]! + s;
      worst = Math.max(worst, Math.abs(s));
    }
    if (worst < 1e-7) break;
  }
  build();
  // (M⁻¹)ᵢᵢ = 1 / (fᵢ + gᵢ − aᵢ): 앞에서 · 뒤에서 소거한 대각.
  const f = new Array<number>(n);
  const b = new Array<number>(n);
  f[0] = diag[0]!;
  for (let i = 1; i < n; i++) f[i] = diag[i]! - off[i - 1]! ** 2 / f[i - 1]!;
  b[n - 1] = diag[n - 1]!;
  for (let i = n - 2; i >= 0; i--) b[i] = diag[i]! - off[i]! ** 2 / b[i + 1]!;
  return days.map((day, i) => ({
    day,
    rating: r[i]! / Q,
    sd: Math.sqrt(1 / (f[i]! + b[i]! - diag[i]!)) / Q,
  }));
}

export interface EstimatePoint {
  day: number;
  rating: number;
  ci95: number;
}

export interface Estimate {
  /** 오늘의 추정(Elo, 표시 척도). */
  rating: number;
  /** 95% 범위의 반폭 — 아래 셋을 제곱해 더한 값. */
  ci95: number;
  parts: { games: number; bots: number; scale: number };
  /** 내 몫(판수 · 봇)의 95% 반폭과 확정에 필요한 상한. */
  own95: number;
  ownLimit: number;
  counted: number;
  /** 무게를 더한 판 수. */
  effective: number;
  distinctBots: number;
  /** 추정 ±200 안의 서로 다른 봇 수. */
  nearBots: number;
  colors: { black: number; white: number };
  excluded: Partial<Record<Exclusion, number>>;
  confirmed: boolean;
  /** 확정까지 대략 더 둘 판 수(확정이면 0). */
  needMore: number;
  /** 사람 기보 밖(늘인 추정). */
  extrapolated: boolean;
  /** 교정에 쓴 참가자 수(0 이면 1차 보정만). */
  calibratedBy: number;
  history: EstimatePoint[];
}

/**
 * 봇 레이팅 오차의 몫(95%). 내 추정을 봇 레이팅으로 미분하면 그 봇과의 판의 정보 몫이라, 봇마다
 * (몫 × 봇의 95% 범위)를 제곱해 더한다. 봇끼리의 상관은 무시한다.
 */
function botPart(counted: readonly CountedGame[], rating: number): number {
  const info = new Map<string, number>();
  let total = VIRTUAL_GAMES * 0.25;
  for (const c of counted) {
    const p = sig((rating - c.bot.rating + c.advantage) * Q);
    const x = c.weight * p * (1 - p);
    info.set(c.bot.id, (info.get(c.bot.id) ?? 0) + x);
    total += x;
  }
  let sum = 0;
  for (const c of new Map(counted.map((x) => [x.bot.id, x.bot])).values()) {
    const share = (info.get(c.id) ?? 0) / total;
    sum += (share * c.ci95) ** 2;
  }
  return Math.sqrt(sum);
}

const combine = (...xs: number[]) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0));

/** 판 하나가 더할 정보(자연 단위)의 대략 — 비슷한 봇(p ≈ 0.5)과 무게 0.8. */
const INFO_PER_GAME = 0.25 * 0.8;

export function estimate(
  games: readonly MyGame[],
  lookup: BotLookup,
  engineSha: string,
  now: number,
  /** 척도 오차(95%) — 모의 시험이 척도를 참값으로 둘 때 0 을 준다. */
  scaleOf: (rating: number) => number = scaleCi95,
): Estimate | null {
  const { counted, excluded } = weighGames(games, lookup, engineSha);
  const days = whrFit(counted);
  const last = days.at(-1);
  if (!last) return null;
  const gap = Math.max(0, dayOf(now) - last.day);
  const sdNow = Math.sqrt(last.sd ** 2 + WHR_W2 * gap);
  const rating = last.rating;
  const games95 = 1.96 * sdNow;
  const bots95 = botPart(counted, rating);
  const scale95 = scaleOf(rating);
  const ci95 = combine(games95, bots95, scale95);
  const own95 = combine(games95, bots95);
  const limit = ownLimit(rating);
  const bots = new Set(counted.map((c) => c.bot.id));
  const near = new Set(
    counted
      .filter((c) => Math.abs(c.bot.rating - rating) <= CONFIRM.nearRange)
      .map((c) => c.bot.id),
  );
  const colors = {
    black: counted.filter((c) => c.game.humanColor === "black").length,
    white: counted.filter((c) => c.game.humanColor === "white").length,
  };
  const confirmed =
    counted.length >= CONFIRM.games &&
    own95 <= limit &&
    bots.size >= CONFIRM.distinctBots &&
    near.size >= CONFIRM.nearBots &&
    colors.black > 0 &&
    colors.white > 0;
  let needMore = 0;
  if (!confirmed) {
    const room = limit ** 2 - bots95 ** 2;
    let forInfo = 99;
    if (room > 0) {
      const target = 1 / ((Math.sqrt(room) / 1.96) * Q) ** 2;
      const have = 1 / (sdNow * Q) ** 2;
      forInfo = Math.min(99, Math.max(0, Math.ceil((target - have) / INFO_PER_GAME)));
    }
    needMore = Math.max(
      1,
      CONFIRM.games - counted.length,
      CONFIRM.distinctBots - bots.size,
      CONFIRM.nearBots - near.size,
      (colors.black > 0 ? 0 : 1) + (colors.white > 0 ? 0 : 1),
      forInfo,
    );
  }
  return {
    rating,
    ci95,
    parts: { games: games95, bots: bots95, scale: scale95 },
    own95,
    ownLimit: limit,
    counted: counted.length,
    effective: counted.reduce((s, c) => s + c.weight, 0),
    distinctBots: bots.size,
    nearBots: near.size,
    colors,
    excluded,
    confirmed,
    needMore,
    extrapolated: rating < HUMAN_RANGE[0] || rating > HUMAN_RANGE[1],
    calibratedBy: CALIBRATION.participants,
    history: days.map((d) => ({
      day: d.day,
      rating: d.rating,
      ci95: combine(1.96 * d.sd, bots95, scaleOf(d.rating)),
    })),
  };
}

/**
 * 다음 추천 봇(§7.2): 이길 확률이 50% 에 가까울수록, 그리고 같은 봇을 덜 뒀을수록 한 판의 정보가 크다. 다음 판의 무게 ×
 * p(1 − p) 가 큰 순으로 고른다. 흑백 이점은 넣지 않는다(균형 대국을 권한다).
 */
export function recommend(
  rating: number,
  bots: readonly BotInfo[],
  counted: readonly CountedGame[],
  k = 3,
): BotInfo[] {
  const perBot = new Map<string, number>();
  for (const c of counted) perBot.set(c.bot.id, (perBot.get(c.bot.id) ?? 0) + 1);
  return bots
    .filter((b) => !b.adaptive)
    .map((b) => {
      const p = sig((rating - b.rating) * Q);
      const w = 1 / (1 + (perBot.get(b.id) ?? 0) / BOT_DECAY);
      return { b, score: w * p * (1 - p) };
    })
    .sort((x, y) => y.score - x.score || x.b.rating - y.b.rating)
    .slice(0, k)
    .map((x) => x.b);
}

/** 이 레이팅의 봇을 상대로 내가 이길 확률. */
export const winChance = (mine: number, bot: number, advantage = 0): number =>
  sig((mine - bot + advantage) * Q);

/** 교정을 반영한 표시 레이팅(§4.6). 교정이 없으면 그대로다. */
export const calibrated = (rating: number): number =>
  Math.round(rating + CALIBRATION.shift + (CALIBRATION.slope - 1) * (rating - CALIBRATION.pivot));
