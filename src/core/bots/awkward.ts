import type { Move } from "../model/move";
import { Grid, WHITE, colorToMove, opponentOf } from "./grid";
import { RENJU, fivePoints, threatsAt, threatsIfPlaced, type FiveRule } from "./shapes";

/**
 * 사람 눈 검수(docs/봇-대국-설계.md §8 B4)를 돕는 «어색해 보이는 수» 검출기. 눈에 보이는 모양만 본다(§3.1) —
 * 엔진 없이 판 수천 개를 훑어 봇마다 비율을 내고(`scripts/arena/awkward.ts`), 검수 화면(`/dev/bot-review`)이 수 목록에
 * 표시를 단다. 표시는 «사람이 볼 곳»이지 실수 판정이 아니다: 맞공격으로 열린 3 을 두고 가는 건 고수도 한다.
 *
 *   far         둘레 2칸 안에 돌이 하나도 없는 수(5수 뒤)
 *   missedFive  바로 5 가 되는 자리를 두고 다른 데 둠
 *   ignoredFour 백이 흑의 4(5 자리 하나)를 막지도, 이기지도 않음. 흑은 세지 않는다: 막을 자리가 금수면 못 막는데
 *               금수는 엔진만 안다(아레나 4,640판에서 엔진 봇의 «안 막음» 554번이 모두 흑이었다)
 *   ignoredThree 상대가 방금 만든 열린 3 을 막지도 않고 자기 4 도 만들지 않음
 */
export type AwkwardKind = "far" | "missedFive" | "ignoredFour" | "ignoredThree";
export const AWKWARD_KINDS: readonly AwkwardKind[] = [
  "far",
  "missedFive",
  "ignoredFour",
  "ignoredThree",
];

export interface AwkwardMark {
  /** 수 번호(0부터). */
  ply: number;
  kind: AwkwardKind;
}

const cheb = (a: Move, b: Move) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** 수순 전체를 훑는다. `from` 앞(개시)은 보지 않는다. */
export function awkwardMoves(
  moves: readonly Move[],
  from = 0,
  rule: FiveRule = RENJU,
  size = 15,
): AwkwardMark[] {
  const out: AwkwardMark[] = [];
  const g = new Grid(size);
  moves.forEach((m, i) => {
    if (i >= from) {
      const me = colorToMove(i);
      const opp = opponentOf(me);
      const mine = fivePoints(g, me, rule);
      const theirs = fivePoints(g, opp, rule);
      const wins = mine.some((p) => p.x === m.x && p.y === m.y);
      if (mine.length > 0 && !wins) out.push({ ply: i, kind: "missedFive" });
      else if (
        theirs.length === 1 &&
        me === WHITE &&
        !wins &&
        !theirs.some((p) => p.x === m.x && p.y === m.y)
      )
        out.push({ ply: i, kind: "ignoredFour" });
      else if (theirs.length === 0 && mine.length === 0 && i > 0) {
        const last = moves[i - 1]!;
        const open = threatsAt(g, last, rule).filter((t) => t.kind === "three" && !t.split);
        if (open.length > 0) {
          const blocks = open.some((t) => t.points.some((p) => cheb(p, m) === 0));
          // 열린 3 의 끝(이어진 돌 바로 옆 · 한 칸 너머)에 막아도 막은 것으로 본다.
          const nearLine = open.some((t) => t.points.some((p) => cheb(p, m) <= 1));
          const counter = threatsIfPlaced(g, m, me, rule).some(
            (t) => t.kind === "four" || t.kind === "openFour" || t.kind === "five",
          );
          if (!blocks && !nearLine && !counter) out.push({ ply: i, kind: "ignoredThree" });
        }
      }
      if (i >= 5) {
        let near = false;
        for (let k = 0; k < i && !near; k++) near = cheb(moves[k]!, m) <= 2;
        if (!near) out.push({ ply: i, kind: "far" });
      }
    }
    g.set(m.x, m.y, colorToMove(i));
  });
  return out;
}
