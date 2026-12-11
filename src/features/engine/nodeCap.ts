/**
 * `N_cap` 계산(docs/봇-대국-설계.md §4.3) — 느린 국면의 95번째 백분위에서도 한 수가 2초 안에 끝나는 노드 수.
 */
export interface CapSample {
  nodes: number;
  ms: number;
}

export const CAP_MS = 2000;

/** 오름차순 자리(가장 가까운 순위). */
export function percentile(values: readonly number[], p: number): number {
  const v = [...values].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))]!;
}

/**
 * 국면마다 걸린 시간 → 노드 상한(1,000 단위로 내림). 노드를 다 쓰지 않고 끝난 국면(외길 · 짧은 승리)은 속도를 말해
 * 주지 않으니 `minNodes` 로 거른다. 남는 것이 없으면 null.
 */
export function nodeCap(samples: readonly CapSample[], minNodes: number): number | null {
  const perNode = samples.filter((s) => s.nodes >= minNodes).map((s) => s.ms / s.nodes);
  if (perNode.length === 0) return null;
  return Math.floor(CAP_MS / percentile(perNode, 0.95) / 1000) * 1000;
}
