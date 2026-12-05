import { create } from "zustand";

/**
 * «글 쓰다가 판을 누르면 좌표» — 해설 편집기(`CommentEditor`)가 초점을 받으면 자기를 여기 올리고, 판은 누르는
 * 순간(포인터가 내려가는 캡처 단계 — 아직 글칸이 초점을 쥐고 있을 때) 이것을 보고 그 탭을 «수 두기» 대신 «좌표
 * 넣기»로 쓴다(`StudioLesson`). 키보드로 판에 두는 것은 늘 수 두기다(그때 초점은 판에 있다).
 */
export interface WritingTarget {
  el: HTMLTextAreaElement;
  /** 커서 자리에 글을 넣고 초점을 돌려준다. */
  insert: (text: string) => void;
}

export const useWriting = create<{
  target: WritingTarget | null;
  /** 글칸에 초점이 있나 — 판 위의 «판을 누르면 좌표를 넣습니다» 표시. */
  focused: boolean;
}>(() => ({ target: null, focused: false }));

/** 지금 글칸이 초점을 쥐고 있으면 그 대상. */
export function activeWriting(): WritingTarget | null {
  const t = useWriting.getState().target;
  return t && document.activeElement === t.el ? t : null;
}

/** 넣을 글의 앞뒤 띄어쓰기 — 단어에 붙지 않게, 괄호 · 문장부호 앞뒤는 그대로. */
export function spaced(before: string, text: string, after: string): string {
  const pre = before && !/[\s(«[]$/.test(before) ? " " : "";
  const post = after && !/^[\s,.)»\]!?:;]/.test(after) ? " " : "";
  return pre + text + post;
}
