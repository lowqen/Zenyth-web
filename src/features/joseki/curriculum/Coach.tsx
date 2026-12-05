import type { ReactNode } from "react";
import { t } from "../../../i18n/i18n";

/**
 * 레슨의 코치 말풍선 — 학습자 화면(`LessonView`)과 스튜디오의 실시간 미리보기가 **같은 부품**을 쓴다(정석 확장
 * P2). 관리자가 쓰는 동안 보는 것이 배포했을 때 학습자가 보는 것 그대로이게.
 */

/**
 * 코치 말풍선 — 체스닷컴 레슨의 «선생님 + 말풍선» 자리. 머리에 둘 차례 돌과 짧은 상황, 몸에 해설 · 판정.
 * 선생님 그림은 돌 두 알을 겹친 원이다(사람 얼굴을 지어내지 않는다).
 */
export function Coach({
  side,
  where,
  children,
}: {
  side: "black" | "white";
  where: string;
  children: ReactNode;
}) {
  return (
    <div className="coach">
      <svg className="coach__avatar" viewBox="0 0 40 40" aria-hidden="true">
        <circle className="coach__bg" cx="20" cy="20" r="20" />
        <circle className="books__black" cx="16" cy="18" r="8" />
        <circle className="books__white" cx="25" cy="23" r="8" />
      </svg>
      <div className="coach__bubble">
        <p className="coach__head">
          <span className="coach__stone" data-side={side} aria-hidden="true" />
          {side === "black" ? t("흑 차례") : t("백 차례")}
          <span className="coach__where tnum">{where}</span>
        </p>
        {children}
      </div>
    </div>
  );
}
