import { label, type Move } from "../../../core/model/move";
import { t } from "../../../i18n/i18n";

/** 말풍선 머리의 «어디» — 빈 판이면 시작 국면, 아니면 수 번호와 마지막 수. */
export function whereText(moves: readonly Move[], size: number): string {
  return moves.length === 0
    ? t("시작 국면")
    : `${t("{n}수", { n: moves.length })} ${label(moves.at(-1)!, size)}`;
}
