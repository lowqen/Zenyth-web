import { msg } from "../i18n/i18n";

/**
 * «새로워진 점»의 글(Z8 — 앱 `assets/whatsnew/<versionCode>.txt` 와 같은 모양): 환영 한 문장, 그리고 제목 붙은
 * 짧은 묶음. 사전 열쇠라 그릴 때 `t()` 를 거친다. `release` 가 `firstVisit.ts` 의 `RELEASE` 와 같아야 한다
 * (`firstVisit.test.ts`) — 번호만 올리고 글을 잊는 일이 없게.
 */
export interface ReleaseNotes {
  release: number;
  intro: string;
  groups: readonly { title: string; items: readonly string[] }[];
}

export const RELEASE_NOTES: ReleaseNotes = {
  release: 20261212,
  intro: msg("이제 봇과 둘 수 있어요. 보드는 분석에 집중해요."),
  groups: [
    {
      title: msg("봇과 대국"),
      items: [
        msg("레일의 «대국»에서 엔진 봇 25단계와 둬요"),
        msg("입문 봇 다섯과 성격이 다른 스타일 봇 여섯도 있어요"),
        msg("봇이 인사하고 대국 중에 가끔 말을 걸어요"),
        msg("적응형 봇 다섯은 판 흐름과 내 실력에 맞춰 세기를 바꿔요"),
        msg("봇 대국 기록으로 내 렌주 레이팅을 오차 범위와 함께 추정해요"),
        msg("렌주(자유 · RIF · 첫 수 교환)와 타라구치-10 을 골라요"),
        msg("도전 · 친선 · 사용자 정의 모드가 있고, 친선은 힌트와 무르기가 세 번씩이에요"),
        msg("끝난 판은 기록으로 남고 곧바로 리뷰할 수 있어요"),
      ],
    },
    {
      title: msg("보드"),
      items: [msg("보드의 [대국] 탭은 봇과 대국으로 옮겼어요. 보드는 분석 판 하나예요")],
    },
  ],
};
