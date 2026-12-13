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

/** 노드 상한. 기준 폰(갤럭시 A16)에서 한 수 약 2초(§4.3). */
export const N_CAP = BOT_NODE_CAP;

export const visionFor = (nodes: number): number => Math.max(1, 2 + 6.7 * Math.log10(nodes / 1000));

/**
 * [레이팅, s, 중반 확인 한도(로짓, null 은 확인 없음), 그래도 두는 확률]. 2000 에서 후보 수가 8 → 6 으로 바뀌어 M · H 를
 * 따로 둔다. 2026-12-13 다시 맞춤(`fit-guard.ts`, 확인 4,000노드): 중반에 한 수로 판을 터뜨리는 비율을 같은 레이팅대
 * 사람(1500 29% · 1900 15% · 2100 8%)에 맞추고, 남는 약함은 작고 중간 크기의 손실로 채운다. 1600 아래는 확인 없이도
 * 사람과 같았다. 2500 위는 사람 자료가 얇아 s 를 그전 길 그대로 두고 확인만 더했다.
 */
type PathRow = readonly [number, number, number | null, number];
const S_PATH: Record<"M" | "H", readonly PathRow[]> = {
  M: [
    [1400, 9.5, null, 1],
    [1500, 2.5, null, 1],
    [1600, 1.55, null, 1],
    [1700, 1.9, 3, 0.3],
    [1800, 1.4, 3, 0.5],
    [1900, 2.1, 1.5, 0.2],
    [2000, 1.9, 1.5, 0],
  ],
  H: [
    [2000, 1.15, null, 1],
    [2100, 1.5, 0.75, 0.5],
    [2200, 0.85, 1.5, 0],
    [2300, 0.75, 1, 0.1],
    [2400, 0.75, 0.75, 0],
    [2500, 0.5, 0.75, 0],
    [2600, 0.3, 0.75, 0],
    [2700, 0.2, 0.75, 0],
    [2800, 0.09, 0.75, 0],
  ],
};
/** 확인 없음을 길 위에서 잇는 값: 한도 20 로짓 · 그래도 1 (`definition.ts` 의 한도 상한). */
const NO_GUARD = { maxLoss: 20, keep: 1 } as const;

export function pathSkill(r: number): {
  tier: "M" | "H";
  nodes: number;
  s: number;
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
  const geo = (x: number, y: number) => x * (y / x) ** t;
  const [ma, mb] = [a[2] ?? NO_GUARD.maxLoss, b[2] ?? NO_GUARD.maxLoss];
  const keep = +(a[3] + t * (b[3] - a[3])).toFixed(3);
  return {
    tier,
    nodes: Math.round(Math.min(N_CAP, 1585 * 10 ** (Math.max(0, r - 1500) / 400))),
    s: geo(a[1], b[1]),
    ...(keep < 1 ? { midGuard: { maxLoss: +geo(ma, mb).toFixed(3), keep } } : {}),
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
          four: clip((450 - r) / 2000, 0, 0.1),
          openThree: clip(0.1 + 0.4 * x, 0.02, 0.6),
          splitThree: clip(0.15 + 0.45 * x, 0.03, 0.7),
          indirect: 0,
        },
        diagonalFactor: 1.3,
        multiFactor: 1.2,
        nearFactor: 0.7,
        scale: 1,
        perGame: r >= 600 ? 1 : 3,
        swingThreshold: NO_LAPSE.swingThreshold,
      },
    },
  });
}

/** 공칭 레이팅 `r` 의 M · H 앵커. */
export function anchor(r: number): BotDefinition {
  const { tier, nodes, s, midGuard } = pathSkill(r);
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
      ...(midGuard ? { midGuard } : {}),
      lapse: {
        ...NO_LAPSE,
        rates: { ...NO_LAPSE.rates, indirect },
        scale: 1,
        perGame: 1,
      },
    },
  });
}

/** 노드 상한에서 늘 엔진의 1순위를 두는 봇(25단계). */
export function maxBot(): BotDefinition {
  const top = anchor(2800);
  // 늘 1순위라 중반 확인은 쓸 일이 없다(정의에서도 뺀다).
  const skill = { ...top.skill, nbest: 1, s: 0.001, vcfVision: null };
  delete skill.midGuard;
  return parseBot({
    ...top,
    ...base("max", 3000),
    skill,
  });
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
 * 두는 확률 `k0.1`(`skill.midGuard`, `k` 가 없으면 0). 예: `2800x2s0.05`, `1400x16b0.5`, `1957g`, `1957gm1.5k0.1`.
 */
export function arenaBot(name: string): BotDefinition {
  if (name === "max") return maxBot();
  if (name.startsWith("bot:")) {
    const b = ROSTER.find((x) => rosterName(x) === name);
    if (!b) throw new Error(`명단에 없거나 정의가 바뀐 봇: ${name}`);
    return b;
  }
  const m = /^(\d+)(?:(L)|((?:[xsbmk]\d+(?:\.\d+)?|g)*))$/.exec(name);
  if (!m) throw new Error(`모르는 봇: ${name}`);
  if (m[2]) return shapeAnchor(Number(m[1]));
  const bot = anchor(Number(m[1]));
  if (!m[3]) return bot;
  const skill = { ...bot.skill };
  for (const [, k, v] of m[3].matchAll(/([xsbmkg])(\d+(?:\.\d+)?)?/g)) {
    const x = Number(v);
    if (k === "g") skill.lossGuard = true;
    else if (k === "x") skill.nbest = x;
    else if (k === "s") skill.s = x;
    else if (k === "m") skill.midGuard = { maxLoss: x, keep: skill.midGuard?.keep ?? 0 };
    else if (k === "k") skill.midGuard = { maxLoss: skill.midGuard?.maxLoss ?? 20, keep: x };
    else skill.lapse = bridgeLapse(x);
  }
  return parseBot({ ...bot, id: `anchor-${name.toLowerCase().replace(/\./g, "-")}`, skill });
}
