/**
 * 화면이 번역할 수 있는 엔진 오류. 워커에는 사용자가 고른 언어가 없다(저장소 · 화면 스토어를 들이지 않는다).
 * 그래서 워커는 한국어 원문 열쇠와 끼울 값을 그대로 보내고(`FromWorker` 의 `fatal.fault`), 메인 스레드가
 * `t` 로 옮긴다. 열쇠는 `fault("…")` 로 적는다. 다국어 시험이 `t` · `msg` 처럼 이것도 훑어 영어가 있는지 본다.
 *
 * `Error.message` 는 원문을 채운 한국어다(콘솔 · 시험 · 옛 경로가 읽는다).
 */
export type FaultArg = string | number | FaultText;
export interface FaultText {
  key: string;
  vars?: Record<string, FaultArg>;
}

export const fault = (key: string, vars?: Record<string, FaultArg>): FaultText =>
  vars ? { key, vars } : { key };

/** 열쇠를 옮기고(`tr`) 자리를 채운다. 끼운 값이 문구면 그것도 옮긴다. */
export function fillFault(f: FaultText, tr: (ko: string) => string = (ko) => ko): string {
  return tr(f.key).replace(/\{(\w+)\}/g, (m, k: string) => {
    const v = f.vars?.[k];
    if (v === undefined) return m;
    return typeof v === "object" ? fillFault(v, tr) : String(v);
  });
}

export class EngineFault extends Error {
  constructor(readonly fault: FaultText) {
    super(fillFault(fault));
    this.name = "EngineFault";
  }
}
