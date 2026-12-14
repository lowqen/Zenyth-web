/**
 * 앵커 봇의 정의(docs/봇-대국-설계.md §3.5 · §4.4). M · H 의 이름은 «손실 분포가 닮은 사람 레이팅»이고, 봇끼리의 실제
 * 레이팅은 아레나가 정한다.
 *
 *   노드        1500 에 1,585, 400점마다 10배, 2100 부터 `N_CAP`. 더 줄이면 엔진이 후보를 다 못 내 실수를 못 한다
 *   s           `fit-skill.ts` 가 노드마다 맞춘 값(아래 표). c 는 0.7~3 어디서나 맞는 정도가 같아 1.5 로 고정
 *   시야        공격하는 쪽의 수. 노드가 10배면 6.7수 더 본다(`fit-skill.ts` 와 같은 눈금)
 *   간접 위협   M 만. 1000 에 30%, 2000 에 0
 *
 * L 구간(모양 점수, 250~1000)은 기보가 닿지 않아 눈대중 시작값이다. x = (1000 − r) / 750 로 s 는 0.1 에서 1 로,
 * 열린 3 · 띈 3 을 못 보는 비율은 기보의 추세(1400대 8~9%, 낮을수록 늘어남)를 이어 10~50% · 15~60% 로 늘린다.
 */
import {
  NO_LAPSE,
  parseBot,
  strengthHash,
  type BotDefinition,
} from "../../src/core/bots/definition";
import { ROSTER } from "../../src/core/bots/roster";
import { BOT_NODE_CAP } from "../../src/core/bots/engine-port";
import humanStats from "../../content/bots/human-stats.json";

/**
 * 보이는 위협을 못 보는 비율(B1h `threats.byClass`, 레이팅대 가운데 사이는 직선 보간). 봇의 기본 비율은 이것을 사람의
 * 대각선 몫(약 1.5배)으로 나눈 값이다 — `lapseProbability` 가 대각선이면 `diagonalFactor` 2 를 곱한다
 * (docs/봇-전수조사-2026-12-14.md §2.4 · §3 C: M · H 의 모양 위협 비율이 0 이라 지각 실수가 한 번도 안 났다).
 */
export function humanMiss(cls: "four" | "openThree" | "splitThree", r: number): number {
  const bands = (
    humanStats as unknown as {
      threats: {
        byClass: Record<string, { from: number | null; to: number | null; missRate: number }[]>;
      };
    }
  ).threats.byClass[cls]!;
  const pts = bands.map((b) => ({
    r: b.from === null ? b.to! - 50 : b.to === null ? b.from + 50 : (b.from + b.to) / 2,
    p: b.missRate,
  }));
  if (r <= pts[0]!.r) return pts[0]!.p;
  if (r >= pts.at(-1)!.r) return pts.at(-1)!.p;
  const i = pts.findIndex((x) => x.r >= r);
  const t = (r - pts[i - 1]!.r) / (pts[i]!.r - pts[i - 1]!.r);
  return pts[i - 1]!.p + t * (pts[i]!.p - pts[i - 1]!.p);
}
const DIAGONAL_SHARE = 1.5;

/** 노드 상한. 기준 폰(갤럭시 A16)에서 한 수 약 2초(§4.3). */
export const N_CAP = BOT_NODE_CAP;

export const visionFor = (nodes: number): number => Math.max(1, 2 + 6.7 * Math.log10(nodes / 1000));

/** 확인 읽기 한도: [손실 한도(로짓), 넘어도 그대로 두는 확률]. */
type Guard = readonly [number, number];
/**
 * [레이팅, s, 초반 한도(6 · 8수, null 은 손실 한도 없음 · 거리 조건만), 중반 한도(9수부터, null 은 확인 없음)]. 2000 에서
 * 후보 수가 8 → 6 으로 바뀌어 M · H 를 따로 둔다. 2026-12-14 전수 조사 B 에서 `fit-unified.ts` 로 맞춘 값이다: 조사 판의
 * 국면마다 봇 후보를 300만 노드로 채점하고 후보마다 다시 읽은 값을 모아, 사람의 6~8 · 9~15 · 16~30 · 31~60수 평균
 * 손실과 중반 터짐에 한꺼번에 맞췄다. 이웃 목표끼리 매끈하게(동적 계획, λ 0.3) 고른 길이고, s 는 0.05 ~ 5 에서 골랐다 —
 * 더 넓히면(~21) 길 전체가 s 최대(후보를 거의 고르게)로 붙고 한도만으로 세기를 맞췄는데, 1600 위에서 오히려 덜 맞고
 * 최선 수를 두는 비율이 사람답지 않게 낮아 버렸다. 1350 은 1400 과 같다(s 5 로도 더 약해지지 않는다).
 */
type PathRow = readonly [number, number, Guard | null, Guard | null];
const S_PATH: Record<"M" | "H", readonly PathRow[]> = {
  M: [
    [1350, 5, [5, 0.5], [1.5, 0.3]],
    [1400, 5, [5, 0.5], [1.5, 0.3]],
    [1450, 5, [5, 0.5], [1.5, 0.2]],
    [1500, 4.3298, [5, 0.5], [1.5, 0.2]],
    [1550, 3.7495, [5, 0.5], [1.5, 0.2]],
    [1600, 3.7495, [5, 0.5], [1.5, 0.2]],
    [1650, 3.2469, [3, 0.5], [1.5, 0.2]],
    [1700, 2.8117, [3, 0.5], [1.5, 0.2]],
    [1750, 2.1085, [5, 0.5], [1.5, 0.2]],
    [1800, 1.8259, [5, 0.5], [1.5, 0.2]],
    [1850, 1.8259, [5, 0.5], [1.5, 0.1]],
    [1900, 1.5811, [5, 0.5], [1.5, 0.1]],
    [1950, 1.3692, [5, 0.5], [1.5, 0]],
    [2000, 1.3692, [5, 0.5], [1.5, 0]],
  ],
  H: [
    [2000, 2.1085, null, [1, 0.3]],
    [2050, 1.8259, null, [1, 0.2]],
    [2100, 1.5811, null, [1, 0.1]],
    [2150, 1.3692, null, [1, 0]],
    [2200, 1.0268, null, [0.75, 0.1]],
    [2250, 0.77, null, [0.5, 0.2]],
    [2300, 0.6668, null, [0.5, 0.1]],
    [2350, 0.5774, null, [0.3, 0.1]],
    [2400, 0.433, null, [0.3, 0]],
    [2450, 0.2108, null, [0.3, 0]],
    [2500, 0.0667, null, [0.3, 0]],
    [2550, 0.05, null, [0.3, 0]],
    [2600, 0.05, null, [0.3, 0]],
    [2650, 0.05, null, [0.3, 0]],
    [2700, 0.05, null, [0.3, 0]],
    [2750, 0.05, null, [0.3, 0]],
    [2800, 0.05, null, [0.3, 0]],
  ],
};
/** 길의 첫 레이팅(이 아래 명단 봇은 길을 따르지 않는다, `apply-path.ts`). */
export const PATH_FROM = 1350;
/** 초반 손실 한도 없음(거리 조건만, `definition.ts` 의 한도 상한). */
export const OPEN_FREE = { maxLoss: 20, keep: 1 } as const;

/**
 * 두 한도 사이를 잇는다. 한도는 선형, 한쪽이 없으면(null) 그쪽의 «그래도 둠»을 1 로 보고 한도는 있는 쪽 값을 쓴다 —
 * 예전 기하 보간은 «없음»을 한도 20 으로 이어 13단계 한도가 9.4 로짓(사실상 꺼짐)이 되고 단계 순서가 흐트러졌다
 * (2026-12-14 전수 조사 §2.5).
 */
function lerpGuard(a: Guard | null, b: Guard | null, t: number) {
  if (!a && !b) return null;
  const ma = a?.[0] ?? b![0];
  const mb = b?.[0] ?? a![0];
  const keep = +((a?.[1] ?? 1) + t * ((b?.[1] ?? 1) - (a?.[1] ?? 1))).toFixed(3);
  return { maxLoss: +(ma + t * (mb - ma)).toFixed(3), keep };
}

export function pathSkill(r: number): {
  tier: "M" | "H";
  nodes: number;
  s: number;
  openGuard: { maxLoss: number; keep: number };
  midGuard?: { maxLoss: number; keep: number };
} {
  const tier = r < 2000 ? "M" : "H";
  const path = S_PATH[tier];
  const i = Math.max(
    0,
    Math.min(
      path.length - 2,
      path.findLastIndex(([x]) => r >= x),
    ),
  );
  const [a, b] = [path[i]!, path[i + 1]!];
  const t = Math.min(1, Math.max(0, (r - a[0]) / (b[0] - a[0])));
  const open = lerpGuard(a[2], b[2], t);
  const mid = lerpGuard(a[3], b[3], t);
  return {
    tier,
    nodes: Math.round(Math.min(N_CAP, 1585 * 10 ** (Math.max(0, r - 1500) / 400))),
    s: a[1] * (b[1] / a[1]) ** t,
    openGuard: open && open.keep < 1 ? open : { ...OPEN_FREE },
    ...(mid && mid.keep < 1 ? { midGuard: mid } : {}),
  };
}

const base = (id: string, r: number) => ({
  id: `anchor-${id.toLowerCase()}`,
  version: 1,
  name: { ko: `앵커 ${id}`, en: `Anchor ${id}` },
  category: "engine",
  color: "#667788",
  target: r,
  rating: null,
  ratingCi: null,
  style: { attack: 0, defense: 0, center: 0, trap: 0, window: 0.3 },
  think: { minMs: 0, maxMs: 0 },
  lines: {},
});

/** L 구간 앵커(모양 점수). 1000 위도 만들 수 있다 — 경계에서 M 과 견주려고. */
export function shapeAnchor(r: number): BotDefinition {
  const x = (1000 - r) / 750;
  const clip = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  return parseBot({
    ...base(`${r}L`, r),
    tier: "L",
    skill: {
      theta: r / 1000,
      nodes: 1,
      nbest: 1,
      s: 0.1 * 10 ** x,
      c: 1,
      vcfVision: null,
      lapse: {
        rates: {
          // 250 아래는 4 놓침 상한을 넓힌다(2026-12-15 final-fix: 1단계 목표 250 이 0.1 상한 · 판당 3번에서 닿지 않았다).
          // 250 위의 정의는 그대로다.
          four: clip((450 - r) / 2000, 0, r < 250 ? 0.25 : 0.1),
          openThree: clip(0.1 + 0.4 * x, 0.02, 0.6),
          splitThree: clip(0.15 + 0.45 * x, 0.03, 0.7),
          indirect: 0,
        },
        diagonalFactor: 1.3,
        multiFactor: 1.2,
        nearFactor: 0.7,
        scale: 1,
        // 250 아래는 판당 횟수도 늘린다(4 놓침 상한과 같은 까닭, 250 위는 그대로).
        perGame: r >= 600 ? 1 : r >= 250 ? 3 : 5,
        swingThreshold: NO_LAPSE.swingThreshold,
      },
    },
  });
}

/** 공칭 레이팅 `r` 의 M · H 앵커. */
export function anchor(r: number): BotDefinition {
  const { tier, nodes, s, openGuard, midGuard } = pathSkill(r);
  const indirect = tier === "M" ? 0.3 * ((2000 - r) / 1000) : 0;
  return parseBot({
    ...base(`${r}`, r),
    tier,
    skill: {
      theta: r / 1000,
      nodes,
      nbest: tier === "M" ? 8 : 6,
      s,
      c: 1.5,
      vcfVision: visionFor(nodes),
      openGuard,
      ...(midGuard ? { midGuard } : {}),
      lapse: {
        ...NO_LAPSE,
        rates: {
          four: +(humanMiss("four", r) / DIAGONAL_SHARE).toFixed(5),
          openThree: +(humanMiss("openThree", r) / DIAGONAL_SHARE).toFixed(5),
          splitThree: +(humanMiss("splitThree", r) / DIAGONAL_SHARE).toFixed(5),
          indirect,
        },
        diagonalFactor: 2,
        multiFactor: 1.2,
        scale: 1,
        perGame: 3,
      },
    },
  });
}

/**
 * 노드 상한에서 엔진의 1순위(또는 거의 같은 2순위)를 두는 봇. 4단계 `final` 의 25단계였다 — 그 판의 앵커로 남긴다.
 * 지금 25단계는 `bestBot` 이다.
 */
export function maxBot(): BotDefinition {
  const top = anchor(2800);
  // 거의 늘 1순위라 중반 확인은 쓸 일이 없다(정의에서도 뺀다). 후보 둘 중 «같은 수»(`EQUAL_BAND` 안)끼리는 섞는다 —
  // 후보 하나로는 같은 국면에서 늘 같은 수라 수순을 외워 이길 수 있었다(2026-12-14 전수 조사 §2.10).
  const skill = { ...top.skill, nbest: 2, s: 0.001, vcfVision: null };
  delete skill.midGuard;
  delete skill.openGuard;
  return parseBot({
    ...top,
    ...base("max", 3000),
    skill,
  });
}

/**
 * 25단계(2026-12-15 사용자 결정 «Option B»): 노드 상한에서 늘 엔진의 1순위 한 수만 둔다. 후보 하나 · 지각 실수 없음 ·
 * 확인 읽기 없음 · 섞음 없음. 세기는 잰 값을 그대로 보인다. 아레나 이름 `best`.
 */
export function bestBot(): BotDefinition {
  const top = anchor(2800);
  const skill = { ...top.skill, nbest: 1, s: 0.001, vcfVision: null, lapse: { ...NO_LAPSE } };
  delete skill.midGuard;
  delete skill.openGuard;
  delete skill.lossGuard;
  return parseBot({ ...top, ...base("best", 3000), skill });
}

/**
 * 모양 점수 봇과 엔진 봇 사이를 잇는 손잡이(§4.4 «경계 근처»). 모양 점수 봇은 1,140 근처에서 더 세지지 않고, 엔진 봇은
 * 후보를 늘려도 1,585노드에서는 17개 넘게 나오지 않아 1,295 아래로 내려가지 않는다. 그래서 엔진 봇에 바로 보이는 3 과
 * 간접 위협을 못 보는 실수를 `u`(0~1)만큼 더한다. 비율은 B1h 의 1600~1700 값(열린 3 2.8% · 띈 3 3.8% · 숨은 위협 약 50%)
 * 을 아래로 늘인 눈대중이고, 세기는 아레나가 잰다.
 */
export function bridgeLapse(u: number): BotDefinition["skill"]["lapse"] {
  return {
    rates: { four: 0, openThree: 0.12 * u, splitThree: 0.18 * u, indirect: 0.18 + 0.42 * u },
    diagonalFactor: 1.3,
    multiFactor: 1.2,
    nearFactor: 1,
    scale: 1,
    perGame: 1 + Math.round(2 * u),
    swingThreshold: NO_LAPSE.swingThreshold,
  };
}

/** 명단 봇의 아레나 이름: `bot:<id>@<세기 해시>`. 정의를 바꾸면 이름이 바뀌어 옛 판이 섞이지 않는다. */
export const rosterName = (b: BotDefinition): string => `bot:${b.id}@${strengthHash(b)}`;

/**
 * 봇 이름 → 정의. 명단 봇은 `rosterName`(지금 정의와 해시가 같아야 한다). `1700` · 모양 점수 `700L` · `max`, 엔진 봇 뒤에는 손잡이를 붙인다: 후보 수 `x3`, s `s0.2`,
 * 경계 실수 `b0.5`(`bridgeLapse`), 패배 가드 `g`(`skill.lossGuard`, B4 마감), 중반 확인 읽기의 손실 한도 `m1.5` 와 그래도
 * 두는 확률 `k0.1`(`skill.midGuard`, `k` 가 없으면 0), 초반 확인의 손실 한도 `o2` 와 그래도 두는 확률 `q0.3`
 * (`skill.openGuard`, 2026-12-15 final-fix). 예: `2800x2s0.05`, `1400x16b0.5`, `1957g`, `1957gm1.5k0.1`, `1484go2q0.3`.
 * `best` 는 25단계(`bestBot`).
 */
export function arenaBot(name: string): BotDefinition {
  if (name === "max") return maxBot();
  if (name === "best") return bestBot();
  if (name.startsWith("bot:")) {
    const b = ROSTER.find((x) => rosterName(x) === name);
    if (!b) throw new Error(`명단에 없거나 정의가 바뀐 봇: ${name}`);
    return b;
  }
  const m = /^(\d+)(?:(L)|((?:[xsbmkoq]\d+(?:\.\d+)?|g)*))$/.exec(name);
  if (!m) throw new Error(`모르는 봇: ${name}`);
  if (m[2]) return shapeAnchor(Number(m[1]));
  const bot = anchor(Number(m[1]));
  if (!m[3]) return bot;
  const skill = { ...bot.skill };
  for (const [, k, v] of m[3].matchAll(/([xsbmkgoq])(\d+(?:\.\d+)?)?/g)) {
    const x = Number(v);
    if (k === "g") skill.lossGuard = true;
    else if (k === "x") skill.nbest = x;
    else if (k === "s") skill.s = x;
    else if (k === "m") skill.midGuard = { maxLoss: x, keep: skill.midGuard?.keep ?? 0 };
    else if (k === "k") skill.midGuard = { maxLoss: skill.midGuard?.maxLoss ?? 20, keep: x };
    else if (k === "o") skill.openGuard = { maxLoss: x, keep: skill.openGuard?.keep ?? 0 };
    else if (k === "q") skill.openGuard = { maxLoss: skill.openGuard?.maxLoss ?? 20, keep: x };
    else skill.lapse = bridgeLapse(x);
  }
  return parseBot({ ...bot, id: `anchor-${name.toLowerCase().replace(/\./g, "-")}`, skill });
}
