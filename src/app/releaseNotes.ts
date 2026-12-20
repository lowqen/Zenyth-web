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
  release: 20261220,
  intro: msg("봇과 대국에 초심자 · 중급 봇과 블라인드 대국이 생겼어요."),
  groups: [
    {
      title: msg("봇과 대국"),
      items: [
        msg(
          "초심자 봇 다섯과 중급 봇 다섯이 550 ~ 1450 사이를 채워요. 레이팅은 대국으로 잰 값이에요",
        ),
        msg("블라인드: 최근 몇 수만 보이고, 이 판은 레이팅 추정에 넣지 않아요"),
      ],
    },
    {
      title: msg("내 렌주 레이팅"),
      items: [
        msg("자유 렌주 · 첫 수 교환 · 타라구치-10 의 흑 이점을 새로 재서 레이팅 추정에 넣어요"),
      ],
    },
  ],
};
