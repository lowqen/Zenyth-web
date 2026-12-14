import { sampleIndex, type Rng } from "./rng";
import { EV_SCALE } from "./values";

/**
 * 엔진 봇(M · H)이 «같은 수»로 보는 손실(승률 로짓). 이 안의 후보는 Regan 무게가 같다 — 높은 단계가 같은 국면에서
 * 늘 같은 수를 둬(자유 렌주 같은 국면에서 21~25단계 84~100%) 사람이 수순을 외워 이길 수 있었다(2026-12-14 전수 조사
 * §2.10). 엔진 잡음의 바닥(같은 노드로 읽어도 대칭인 두 수가 0.1 ~ 0.6 로짓 어긋남)보다 작게 잡았다.
 */
export const EQUAL_BAND = 0.1;

/**
 * Regan 식 선택(docs/봇-대국-설계.md §3.5). 후보 i 의 손실 δᵢ = (최선 − 값ᵢ) / EV_SCALE(승률 로짓 단위),
 * 무게 = exp(−(δᵢ / s)^c). s 가 작을수록 작은 차이도 알아보고, c 가 클수록 큰 실수가 드물다.
 * `band`(로짓)만큼은 손실을 0 으로 본다(`EQUAL_BAND`).
 * (Regan · Haworth, «Intrinsic Chess Ratings», AAAI 2011)
 */
export function reganWeights(values: readonly number[], s: number, c: number, band = 0): number[] {
  if (values.length === 0) return [];
  const best = Math.max(...values);
  const ss = s > 1e-6 ? s : 1e-6;
  return values.map((v) => {
    const delta = Math.max(0, (best - v) / EV_SCALE - band);
    return Math.exp(-Math.pow(delta / ss, c));
  });
}

export interface StyleFeatures {
  /** 이 수가 만드는 내 위협의 세기(0~1 남짓). */
  attack: number;
  /** 이 수가 막는 상대 위협의 세기(0~1 남짓). */
  defense: number;
  /** 가운데에 가까울수록 1. */
  center: number;
  /** 백이 흑을 금수로 몰아넣는 정도(0~1.5). 함정 스타일이 없으면 0. */
  trap?: number;
}

export interface StyleWeights {
  attack: number;
  defense: number;
  center: number;
  trap?: number;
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
      w *
      Math.exp(
        style.attack * f.attack +
          style.defense * f.defense +
          style.center * f.center +
          (style.trap ?? 0) * (f.trap ?? 0),
      )
    );
  });
}

export function pick(weights: readonly number[], rng: Rng): number {
  return sampleIndex(weights, rng);
}
