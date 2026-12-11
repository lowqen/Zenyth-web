import { sampleIndex, type Rng } from "./rng";
import { EV_SCALE } from "./values";

/**
 * Regan 식 선택(docs/봇-대국-설계.md §3.5). 후보 i 의 손실 δᵢ = (최선 − 값ᵢ) / EV_SCALE(승률 로짓 단위),
 * 무게 = exp(−(δᵢ / s)^c). s 가 작을수록 작은 차이도 알아보고, c 가 클수록 큰 실수가 드물다.
 * (Regan · Haworth, «Intrinsic Chess Ratings», AAAI 2011)
 */
export function reganWeights(values: readonly number[], s: number, c: number): number[] {
  if (values.length === 0) return [];
  const best = Math.max(...values);
  const ss = s > 1e-6 ? s : 1e-6;
  return values.map((v) => {
    const delta = Math.max(0, best - v) / EV_SCALE;
    return Math.exp(-Math.pow(delta / ss, c));
  });
}

/**
 * 수가 쌓일수록 사람은 작은 차이를 더 잘 알아보고(s 가 작아짐) 큰 실수의 꼬리는 길어진다(c 가 작아짐). RenjuNet 85만
 * 국면에서 맞춘 배율이고 레이팅과 거의 무관해서 모든 봇이 같이 쓴다(§3.5, `scripts/b1h/phase-compare.ts`).
 * ln 배율 = a·L + b·L², L = ln(판 위 돌 수 / 20). 정의의 s · c 는 돌 20개일 때의 값이다.
 * 값은 `content/bots/regan-curve.json` 과 같아야 한다(시험이 대조한다). 바꾸면 봇 레이팅을 다시 잰다.
 */
export const PLY_CURVE = {
  at: 20,
  from: 5,
  to: 60,
  s: [-0.883, -0.3],
  c: [-0.446, -0.143],
} as const;

/** 돌 `stones` 개인 판에서 쓸 s · c. 자료가 얇은 양 끝(5 미만 · 60 초과)은 끝값으로 묶는다. */
export function skillAtPly(s: number, c: number, stones: number): { s: number; c: number } {
  const l = Math.log(Math.min(PLY_CURVE.to, Math.max(PLY_CURVE.from, stones)) / PLY_CURVE.at);
  const k = ([a, b]: readonly [number, number]) => Math.exp(a * l + b * l * l);
  return { s: s * k(PLY_CURVE.s), c: c * k(PLY_CURVE.c) };
}

export interface StyleFeatures {
  /** 이 수가 만드는 내 위협의 세기(0~1 남짓). */
  attack: number;
  /** 이 수가 막는 상대 위협의 세기(0~1 남짓). */
  defense: number;
  /** 가운데에 가까울수록 1. */
  center: number;
}

export interface StyleWeights {
  attack: number;
  defense: number;
  center: number;
  /** 스타일을 곱할 손실의 한도(승률 로짓 단위). 이보다 나쁜 후보에는 스타일이 닿지 않는다. */
  window: number;
}

/** 손실이 작은 후보들 사이에서만 스타일을 곱한다 — 스타일이 세기를 크게 흔들지 않게(§3.3 7). */
export function applyStyle(
  weights: readonly number[],
  values: readonly number[],
  features: readonly StyleFeatures[],
  style: StyleWeights,
): number[] {
  if (weights.length === 0) return [];
  const best = Math.max(...values);
  return weights.map((w, i) => {
    const delta = (best - values[i]!) / EV_SCALE;
    if (delta > style.window) return w;
    const f = features[i]!;
    return (
      w * Math.exp(style.attack * f.attack + style.defense * f.defense + style.center * f.center)
    );
  });
}

export function pick(weights: readonly number[], rng: Rng): number {
  return sampleIndex(weights, rng);
}
