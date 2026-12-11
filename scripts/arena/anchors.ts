/**
 * 앵커 봇의 시작 정의(docs/봇-대국-설계.md §3.5 · §4.4). «공칭 레이팅»에서 RenjuNet 기보의 값으로 세기를 정한다.
 * 아직 재기 전의 값이라 이름의 숫자는 목표일 뿐이고, 실제 레이팅은 아레나가 정한다.
 *
 *   s · c       `content/bots/regan-curve.json` 의 레이팅 곡선. 기보가 얇은 1600 아래는 그 자리의 기울기로 늘인다
 *   노드        1000 에 1,000, 1000점마다 10배(위는 `N_cap` 을 재고 다시 정한다)
 *   시야        공격하는 쪽의 수. 숨은 위협을 놓치는 비율이 레이팅을 따라 줄어드는 것을 본뜬 직선(M · H)
 *   간접 위협   M 만. 1000 에 30%, 2000 에 0
 *
 * L 구간(모양 점수, 250~1000)은 기보가 닿지 않아 눈대중 시작값이다. x = (1000 − r) / 750 로 s 는 0.1 에서 1 로,
 * 열린 3 · 띈 3 을 못 보는 비율은 기보의 추세(1400대 8~9%, 낮을수록 늘어남)를 이어 10~50% · 15~60% 로 늘린다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NO_LAPSE, parseBot, type BotDefinition } from "../../src/core/bots/definition";

interface Curve {
  s: { rating: number[]; ply: number[] };
  c: { rating: number[]; ply: number[] };
  flat: { s: number[]; c: number[] };
}
const curve = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../content/bots/regan-curve.json", import.meta.url)),
    "utf8",
  ),
) as Curve;

/** 기보로 잰 구간의 아래 끝. */
const DATA_FROM = 1600;

export function ratingCurve(k: readonly number[], r: number): number {
  const at = (x: number) => k[0]! + k[1]! * x + k[2]! * x * x;
  const x = (r - 2200) / 400;
  const x0 = (DATA_FROM - 2200) / 400;
  return Math.exp(x >= x0 ? at(x) : at(x0) + (k[1]! + 2 * k[2]! * x0) * (x - x0));
}

export interface ArenaBot {
  bot: BotDefinition;
  /** 끄면 수 번호 곡선 없이 둔다(대조군). */
  plyCurve: boolean;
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
export function shapeAnchor(r: number): ArenaBot {
  const x = (1000 - r) / 750;
  const clip = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const bot = parseBot({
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
  return { bot, plyCurve: false };
}

/** 공칭 레이팅 `r` 의 M · H 앵커. `flat` 은 수 번호를 넣지 않고 맞춘 s · c 를 쓰는 대조군이다. */
export function anchor(r: number, flat = false): ArenaBot {
  const tier = r < 2000 ? "M" : "H";
  const indirect = tier === "M" ? 0.3 * ((2000 - r) / 1000) : 0;
  const bot = parseBot({
    ...base(`${r}${flat ? "-flat" : ""}`, r),
    tier,
    skill: {
      theta: r / 1000,
      nodes: Math.round(1000 * 10 ** ((r - 1000) / 1000)),
      nbest: tier === "M" ? 8 : 6,
      s: ratingCurve(flat ? curve.flat.s : curve.s.rating, r),
      c: ratingCurve(flat ? curve.flat.c : curve.c.rating, r),
      // 1000 아래(경계 메우기)에서도 바로 이기는 수는 본다.
      vcfVision: Math.max(1, 2 + (r - 1000) / 150),
      lapse: {
        ...NO_LAPSE,
        rates: { ...NO_LAPSE.rates, indirect },
        scale: 1,
        perGame: 1,
      },
    },
  });
  return { bot, plyCurve: !flat };
}

/** 봇 이름(`1700` · `1700-flat` · 모양 점수는 `700L`) → 정의. */
export function arenaBot(name: string): ArenaBot {
  const m = /^(\d+)(L|-flat)?$/.exec(name);
  if (!m) throw new Error(`모르는 봇: ${name}`);
  return m[2] === "L" ? shapeAnchor(Number(m[1])) : anchor(Number(m[1]), m[2] !== undefined);
}
