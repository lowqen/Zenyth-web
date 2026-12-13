/**
 * 작은 화면 기억(localStorage): 테마, 펼침, 탭, 보기 설정 같은 한 줄 값. 앱의 데이터(기보, 정석, 리뷰)는
 * Dexie 에 둔다(README).
 *
 * 저장소가 없거나(node 시험) 막혔으면(사생활 보호 모드는 접근 자체가 던진다) 읽기는 `null` 이고 쓰기는 조용히
 * 이번 방문만 기억한다. 그래도 화면은 정상으로 돈다.
 */
export function readPref(key: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** `null` 이면 지운다. 남기지 못했으면(저장소가 없거나 막혔거나 꽉 찼으면) `false`. */
export function writePref(key: string, value: string | null): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** JSON 값. 없거나 깨졌으면 `null` 이다. 모양은 부르는 쪽이 검사한다. */
export function readJsonPref(key: string): unknown {
  const raw = readPref(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export const writeJsonPref = (key: string, value: unknown): boolean =>
  writePref(key, JSON.stringify(value));
