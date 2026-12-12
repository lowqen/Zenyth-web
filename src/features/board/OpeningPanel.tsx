import { useEffect, useId, useRef, type ReactNode } from "react";
import { t } from "../../i18n/i18n";
import { useGameStore } from "./gameStore";
import { label } from "../../core/model/move";

/**
 * 물음 상자 — 금수를 눌렀을 때 같은 안내. 답하기 전까지 `tap` 이 「먼저 위 물음에 답해 주세요」로 거절하므로
 * 늘 보여야 한다. 개시 협상(교환 · 개시 영역)의 물음은 [대국] 탭과 함께 봇 대국으로 옮겼다(`features/play`).
 */
export function PromptPanel() {
  const p = useGameStore((s) => s.prompt);
  if (!p) return null;
  return (
    <section className="panel panel--prompt">
      <Prompt />
    </section>
  );
}

/** 지금 물어보고 있는 것. 데스크톱의 대화상자 하나에 대응한다. */
function Prompt() {
  // 물음만 구독한다 — 스토어 통째로 구독하면 로그 한 줄마다 다시 그렸다.
  const p = useGameStore((s) => s.prompt);
  const g = useGameStore.getState();
  if (!p) return null;

  switch (p.kind) {
    case "forbidden":
      return (
        <Ask kind={p.kind} text={t("{cell} 은 흑의 금수입니다.", { cell: label(p.cell) })}>
          <button type="button" onClick={g.dismissPrompt}>
            {t("확인")}
          </button>
        </Ask>
      );

    case "info":
      return (
        <Ask kind={p.kind} text={p.text}>
          <button type="button" onClick={g.dismissPrompt}>
            {t("확인")}
          </button>
        </Ask>
      );
  }
}

/**
 * 물음 하나 — 답하기 전까지 판이 잠기는 대화상자다(`role="alertdialog"`). 뜨는 순간 첫 버튼으로 초점을
 * 옮겨 키보드로 곧바로 답하게 하고(Enter · Space), 스크린 리더는 물음 글을 읽는다(W10 접근성).
 */
function Ask({ kind, text, children }: { kind: string; text: string; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [kind, text]);
  return (
    // `data-prompt` 는 스모크가 «지금 무엇을 묻고 있나»를 문구가 아니라
    // 종류로 집게 한다 — 문구는 다듬을 수 있고 종류는 프로토콜의 것이다.
    <div
      ref={box}
      className="ask panel-enter"
      data-prompt={kind}
      role="alertdialog"
      aria-labelledby={id}
    >
      <p className="ask__text" id={id}>
        {text}
      </p>
      <div className="ask__actions">{children}</div>
    </div>
  );
}
