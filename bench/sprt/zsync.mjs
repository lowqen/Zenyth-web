/**
 * **ZSYNC 핸드셰이크** — «엔진이 생각을 끝내고 명령을 받는 상태다»를 시간 대신 엔진의 답으로 확인한다.
 *
 * Rapfi 의 탐색 끝 콜백은 좌표를 **먼저** 찍고 그다음에 `thinking = false` 로 바꾼다(gomocup.cpp `think`). 그동안 프로토콜
 * 스레드는 STOP · END 를 뺀 명령을 **조용히 버린다**(«Any other command is dropped while thinking»; 옛 배포본은 그 줄의 나머지
 * 낱말까지 명령으로 읽는다). 그래서 좌표를 받자마자 보낸 YXHASHCLEAR · YXBOARD 가 가끔 사라진다 — 2026-12-06 실측: 같은 국면
 * 40번 중 5~6번이 갈렸다. 고정 대기(50 · 100ms)는 느린 기계에서 모자라고 빠른 기계에서는 시간을 버린다.
 *
 * 방법: `INFO ZSYNC<n>` 을 보낸다. 모르는 INFO 키는 GUI 모드와 상관없이 `MESSAGE Unknown Info Parameter: ZSYNC<n>` 으로
 * 되돌아온다 — 이 답이 왔다면 엔진은 그 줄을 생각 중이 아닌 상태에서 읽었다. 정해진 시간 안에 답이 없으면 **새 번호로**
 * 다시 보내고, **가장 최근에 보낸 번호의 답만** 끝으로 인정한다(앞 번호의 늦은 답을 오판하지 않게).
 * 같은 결과로 80번 모두 같았고, 버려진 동기화가 40번에 4~5번 잡혔다(갈림 비율과 같음).
 *
 * **꼬리표**: 한 엔진에 동기화하는 쪽이 둘일 수 있다(멀티 WASM 의 명령 관문 + 그 위의 `Engine.sync`). 번호가 겹치지 않게
 * 쪽마다 글자 꼬리표를 붙이고(`ZSYNCG7` 은 관문), 자기 꼬리표의 답만 자기 것으로 본다. 앱 워커는 꼬리표 없이 쓴다.
 */
export const SYNC_ECHO = /Unknown Info Parameter:\s*ZSYNC([A-Z]*)(\d+)/i;
export const syncCommand = (n, tag = "") => `INFO ZSYNC${tag}${n}`;
/** 이 줄이 `tag` 꼬리표의 동기화 답이면 번호, 아니면 null */
export function syncEchoId(line, tag = "") {
  const m = SYNC_ECHO.exec(line);
  return m && m[1].toUpperCase() === tag.toUpperCase() ? Number(m[2]) : null;
}
