/** B1h 집계가 같이 쓰는 레이팅 구간과 작은 셈. 구간은 왼쪽 끝 목록이고 마지막 9999 는 «끝 없음»이다. */
export const COARSE: readonly number[] = [0, 1800, 2100, 2400, 9999];

export function bandOf(r: number, edges: readonly number[]): number {
  let b = edges.length - 2;
  while (b > 0 && r < edges[b]!) b--;
  return b;
}

export const bandLabel = (b: number, edges: readonly number[]) => ({
  from: b === 0 ? null : edges[b]!,
  to: b === edges.length - 2 ? null : edges[b + 1]!,
});

export const rnd = (x: number, d = 3): number | null => (Number.isFinite(x) ? +x.toFixed(d) : null);

export function sum(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]!;
  return s;
}
