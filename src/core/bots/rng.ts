/**
 * 씨앗을 받는 난수(mulberry32). 봇의 모든 무작위(지각 실수 · 수 선택 · 생각 시간)는 이것 하나로 뽑는다.
 * 같은 씨앗 + 같은 엔진 응답이면 같은 수가 나와야 시험과 아레나 재현이 된다(docs/봇-대국-설계.md §8 B1).
 */
export interface Rng {
  /** [0, 1) */
  next(): number;
}

export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return {
    next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

/** 확률 배열(합이 1 이 아니어도 된다)에서 하나를 뽑는다. 모두 0 이면 첫 칸. */
export function sampleIndex(weights: readonly number[], rng: Rng): number {
  let total = 0;
  for (const w of weights) total += w > 0 ? w : 0;
  if (!(total > 0)) return 0;
  let r = rng.next() * total;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]! > 0 ? weights[i]! : 0;
    if (r < w) return i;
    r -= w;
  }
  return weights.length - 1;
}
