import { useEffect, useRef, useState } from "react";
import { t } from "../../../i18n/i18n";
import { spaced, useWriting } from "./writing";

/**
 * 해설 편집기 — 글칸 하나와 그 위의 도구 줄(굵게 · 기울임 · 목록 · 템플릿 단락).
 *
 *   - **좌표 칩**: 초점을 받으면 `useWriting` 에 자기를 올린다. 그동안 판을 누르면 그 자리의 좌표(`h8`)가 커서에
 *     들어가고 초점이 돌아온다(`StudioLesson`). 학습자 화면에서는 그 글이 누르면 그 수로 가는 칩이 된다.
 *   - **실시간**: 치는 동안의 글을 `onDraft` 로 바로 올려 미리보기가 따라오고, 쉬는 동안(0.4초) · 초점을 잃을 때
 *     `onCommit`(초안 · 되돌리기 한 칸). 같은 마디를 이어 치면 스토어가 되돌리기 한 칸으로 묶는다.
 *   - 도구 단추는 누를 때 초점을 빼앗지 않는다(`mousedown` 막기) — 고른 글자가 그대로 남는다.
 */
export function CommentEditor({
  value,
  lang,
  label,
  placeholder,
  sections,
  skeleton,
  onCommit,
  onDraft,
}: {
  value: string;
  lang: "ko" | "en";
  label: string;
  placeholder: string;
  /** 템플릿 단락 머리(이 언어). */
  sections: readonly string[];
  /** 비어 있을 때 «템플릿 넣기»로 넣을 뼈대. */
  skeleton?: string | undefined;
  onCommit: (v: string) => void;
  onDraft?: (v: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraftState] = useState(value);
  const draftRef = useRef(value);
  const last = useRef(value);
  const report = useRef(onDraft);
  const commitRef = useRef(onCommit);
  useEffect(() => {
    report.current = onDraft;
    commitRef.current = onCommit;
  });

  const setDraft = (v: string) => {
    draftRef.current = v;
    setDraftState(v);
    report.current?.(v);
  };
  // 밖에서 바뀌면(되돌리기 · 다른 마디) 따라간다.
  useEffect(() => {
    if (value === last.current) return;
    last.current = value;
    draftRef.current = value;
    setDraftState(value);
    report.current?.(value);
  }, [value]);
  const commit = (v = draftRef.current) => {
    if (v === last.current) return;
    last.current = v;
    commitRef.current(v);
  };
  useEffect(() => {
    if (draft === last.current) return;
    const h = setTimeout(() => commit(draft), 400);
    return () => clearTimeout(h);
  }, [draft]);

  /** 고른 글(없으면 커서)을 바꾸고 커서를 놓는다. */
  const edit = (
    fn: (before: string, sel: string, after: string) => { text: string; caret: [number, number] },
  ) => {
    const el = ref.current;
    if (!el) return;
    const v = draftRef.current;
    const s = el.selectionStart;
    const e = el.selectionEnd;
    const r = fn(v.slice(0, s), v.slice(s, e), v.slice(e));
    setDraft(r.text);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(r.caret[0], r.caret[1]);
    });
  };
  const insert = (text: string) =>
    edit((b, _sel, a) => {
      const ins = spaced(b, text, a);
      return { text: b + ins + a, caret: [(b + ins).length, (b + ins).length] };
    });
  const wrap = (mark: string) =>
    edit((b, sel, a) => ({
      text: b + mark + sel + mark + a,
      caret: [b.length + mark.length, b.length + mark.length + sel.length],
    }));
  const list = () =>
    edit((b, sel, a) => {
      const start = b.lastIndexOf("\n") + 1;
      const line = b.slice(start);
      if (line.startsWith("- "))
        return { text: b + sel + a, caret: [b.length, b.length + sel.length] };
      const nb = b.slice(0, start) + "- " + line;
      return { text: nb + sel + a, caret: [nb.length, nb.length + sel.length] };
    });
  const heading = (h: string) =>
    edit((b, sel, a) => {
      const lead = b === "" ? "" : b.endsWith("\n\n") ? "" : b.endsWith("\n") ? "\n" : "\n\n";
      const head = `${lead}**${h}**\n`;
      return { text: b + head + sel + a, caret: [(b + head).length, (b + head).length] };
    });

  // 초점을 받으면 판의 좌표 넣기 대상으로.
  const onFocus = () => {
    const el = ref.current;
    if (el) useWriting.setState({ target: { el, insert }, focused: true });
  };
  useEffect(
    () => () => {
      if (useWriting.getState().target?.el === ref.current)
        useWriting.setState({ target: null, focused: false });
    },
    [],
  );

  const keep = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div className="ceditor">
      <div className="ceditor__bar" role="toolbar" aria-label={t("서식")}>
        <button
          type="button"
          className="ceditor__tool ceditor__tool--b"
          title={t("굵게")}
          aria-label={t("굵게")}
          onMouseDown={keep}
          onClick={() => wrap("**")}
        >
          B
        </button>
        <button
          type="button"
          className="ceditor__tool ceditor__tool--i"
          title={t("기울임")}
          aria-label={t("기울임")}
          onMouseDown={keep}
          onClick={() => wrap("*")}
        >
          I
        </button>
        <button
          type="button"
          className="ceditor__tool"
          title={t("목록")}
          aria-label={t("목록")}
          onMouseDown={keep}
          onClick={list}
        >
          <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
            <path d="M4 10.5c-.83 0-1.5.67-1.5 1.5s.67 1.5 1.5 1.5 1.5-.67 1.5-1.5-.67-1.5-1.5-1.5zm0-6c-.83 0-1.5.67-1.5 1.5S3.17 7.5 4 7.5 5.5 6.83 5.5 6 4.83 4.5 4 4.5zm0 12c-.83 0-1.5.68-1.5 1.5s.68 1.5 1.5 1.5 1.5-.68 1.5-1.5-.67-1.5-1.5-1.5zM7 19h14v-2H7v2zm0-6h14v-2H7v2zm0-8v2h14V5H7z" />
          </svg>
        </button>
        <span className="ceditor__sep" aria-hidden="true" />
        <div className="ceditor__sections" role="group" aria-label={t("템플릿 단락")}>
          {sections.map((h) => (
            <button
              key={h}
              type="button"
              className="ceditor__section"
              lang={lang}
              title={t("단락 머리 넣기")}
              onMouseDown={keep}
              onClick={() => heading(h)}
            >
              {h}
            </button>
          ))}
        </div>
      </div>
      <textarea
        ref={ref}
        className="ceditor__text"
        value={draft}
        lang={lang}
        aria-label={label}
        placeholder={placeholder}
        rows={7}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={onFocus}
        onBlur={() => {
          useWriting.setState({ focused: false });
          commit();
        }}
      />
      {skeleton && draft.trim() === "" && (
        <button
          type="button"
          className="ceditor__skeleton"
          data-k="studio-skeleton"
          onClick={() => {
            setDraft(skeleton);
            commit(skeleton);
          }}
        >
          {t("템플릿 단락 넣기")}
        </button>
      )}
    </div>
  );
}
