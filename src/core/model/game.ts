import type { Move } from "./move";
import { localized, msg, t } from "../../i18n/i18n";

/**
 * 대국 자체가 아닌 모든 것 — `core/model/GameModels.kt` 의 이식본.
 *
 * **웹은 렌주 전용이다.** 기반 규칙은 언제나 렌주이고, 그 위에 얹히는 것이
 * 오프닝 협상(`OpeningProtocol`)이다. 앱도 같은 구조다 — 데스크톱의 `specialrule`
 * 이 기반 규칙 위에 얹히는 층이라, 「7종 규칙」 중 렌주 계열만 남긴다는 것은
 * 곧 **기반은 렌주 하나 + 협상 다섯**을 뜻한다.
 */

export type StoneColor = "black" | "white";

export const other = (c: StoneColor): StoneColor => (c === "black" ? "white" : "black");

/** 수 번호(0부터)로 색을 정한다. 흑이 먼저다. */
export const colorAt = (index: number): StoneColor => (index % 2 === 0 ? "black" : "white");

// ── 데스크톱 settings.txt 의 대국 칸 ─────────────────────────────────────

/**
 * 데스크톱의 `computerside`(main.c:74, settings.txt 4·5행)와 `specialrule` 중 렌주 개시 셋. 보드의 [대국] 탭을
 * 봇 대국으로 옮긴 뒤(2026-12-12) 웹에는 이 둘에 맞는 값이 없다 — settings.txt 를 가져오고 내보낼 때 그 칸을 그대로
 * 들고 있기 위해서만 남긴다(`core/settings/desktop-bridge.ts`). 봇 대국의 개시는 `features/play` 가 따로 안다.
 */
export type ComputerSide = "none" | "black" | "white" | "both";
export type OpeningProtocol = "none" | "rif" | "swapFirst";

// ── 결과 ─────────────────────────────────────────────────────────────

/** 판이 끝나는 길. */
export type GameEnd = "five" | "boardFull" | "resigned" | "drawAgreed";

export const GAME_END_LABEL: Readonly<Record<GameEnd, string>> = localized({
  five: msg("5목 완성"),
  boardFull: msg("판이 다 찼습니다"),
  resigned: msg("기권"),
  drawAgreed: msg("무승부 합의"),
});

export interface GameResult {
  end: GameEnd;
  /** 무승부면 `null`. */
  winner: StoneColor | null;
}

export function describeResult(r: GameResult): string {
  if (r.winner === null) return GAME_END_LABEL[r.end];
  const who = r.winner === "black" ? t("흑 승") : t("백 승");
  return `${who} · ${GAME_END_LABEL[r.end]}`;
}

// ── 물어보는 것들 ─────────────────────────────────────────────────────

/**
 * 게임이 사용자에게 물어보는 것, 또는 알려 주는 것. 각 항목이 데스크톱의 대화상자
 * 하나에 대응한다.
 *
 * 개시 협상의 물음(교환 · 개시 영역)은 [대국] 탭과 함께 봇 대국으로 옮겼다(`features/play`).
 */
export type GamePrompt =
  /** `show_dialog_forbidden_info` — 렌주 금수를 눌렀다. */
  { kind: "forbidden"; cell: Move } | { kind: "info"; text: string };

/** 보드를 눌렀을 때 무슨 일이 있었나. */
export type TapResult =
  { kind: "placed" } | { kind: "ignored" } | { kind: "rejected"; reason: string };
