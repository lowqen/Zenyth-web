import { useEffect, useRef } from "react";

/** 수순 오가기: ← 한 수 뒤로, → 한 수 앞으로, Home 처음, End 끝. */
export interface StepKeys {
  back: () => void;
  forward: () => void;
  first: () => void;
  last: () => void;
}

/** 글자를 넣는 곳(입력칸 · 글칸 · 고르기 · contentEditable)에서는 방향키가 글자 이동이다. */
const typing = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement &&
  (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/**
 * 정석 화면들(편집기 · 스튜디오 레슨 · 검토)의 키보드 수순 이동. 보드에 초점이 있으면 방향키는 보드 커서의
 * 것이라(`defaultPrevented`) 넘긴다. `get` 이 `null` 을 돌려주면 지금은 받지 않는다(마법사가 떠 있다 등).
 * `get` 은 매번 새로 만들어도 된다. 마지막 것을 쓴다.
 */
export function useStepKeys(get: () => StepKeys | null): void {
  const latest = useRef(get);
  useEffect(() => {
    latest.current = get;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typing(e.target)) return;
      const keys = latest.current();
      if (!keys) return;
      if (e.key === "ArrowLeft") keys.back();
      else if (e.key === "ArrowRight") keys.forward();
      else if (e.key === "Home") keys.first();
      else if (e.key === "End") keys.last();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
