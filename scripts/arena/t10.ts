/**
 * 아레나의 타라구치-10 협상(4단계 P4, docs/봇-대국-설계.md §7.1). 두 봇이 앱과 같은 판단(`opening-bot.ts`)으로 1 ~ 5수
 * 협상을 하고, 협상이 끝난 국면과 그때의 흑 · 백 봇을 돌려준다. 그 뒤는 보통 아레나 판이다(`game.ts`).
 *
 * 차례: 흑을 쥔 쪽이 천원 → n 수 뒤(n = 1 · 2 · 3)에는 다음에 둘 쪽이 교환을 정하고, 다음 수는 영역 안에 둔다.
 * 4수 뒤에는 흑을 쥔 쪽이 교환(→ 선택 1) · 선택 1 · 선택 2(후보 열 개) 중에서 고른다. 선택 1 은 흑이 9×9 안에 5수를
 * 두고 백을 쥔 쪽이 교환을 정한다. 선택 2 는 흑이 열 개를 내고 백이 하나를 남긴다(그 뒤 교환 없음).
 * 교환하면 정하는 쪽이 방금 수를 둔 색을 갖는다. 난수는 판 번호에서 결정마다 따로 뽑는다.
 */
import type { EnginePort } from "../../src/core/bots/engine-port";
import {
  botOffer,
  botOffersTen,
  botPick,
  botWantsSwap,
  botZoneMove,
} from "../../src/core/bots/opening-bot";
import { seededRng } from "../../src/core/bots/rng";
import type { Move } from "../../src/core/model/move";
import { mix32 } from "../b1h/common";
import { arenaBot } from "./anchors";

export interface T10Result {
  black: string;
  white: string;
  moves: Move[];
  /** 교환이 일어난 «n 수 뒤». */
  swaps: number[];
  option: 1 | 2;
}

export async function negotiateT10(a: {
  id: number;
  black: string;
  white: string;
  engine: EnginePort;
}): Promise<T10Result> {
  let hold = { black: a.black, white: a.white };
  const moves: Move[] = [{ x: 7, y: 7 }];
  const swaps: number[] = [];
  let option: 1 | 2 = 1;
  const rng = (k: number) => seededRng(mix32(a.id, 300 + k));
  /** 다음에 둘(그리고 지금 결정할) 쪽. */
  const toMove = () => arenaBot(moves.length % 2 === 0 ? hold.black : hold.white);
  const swap = (n: number) => {
    hold = { black: hold.white, white: hold.black };
    swaps.push(n);
  };
  const ask = (k: number) => botWantsSwap({ bot: toMove(), engine: a.engine, moves, rng: rng(k) });
  const zone = async (k: number) =>
    moves.push(await botZoneMove({ bot: toMove(), engine: a.engine, moves, rng: rng(k) }));

  for (let n = 1; n <= 3; n++) {
    if (await ask(n)) swap(n);
    await zone(10 + n);
  }
  // 4수 뒤: 흑을 쥔 쪽(다음에 둘 쪽)이 고른다.
  if (await ask(4)) {
    swap(4);
    option = 1;
  } else if (botOffersTen(toMove(), rng(40))) {
    option = 2;
  }
  if (option === 1) {
    await zone(14);
    if (await ask(5)) swap(5);
  } else {
    const offers = await botOffer({ bot: toMove(), engine: a.engine, four: moves, rng: rng(41) });
    const pick = await botPick({
      bot: arenaBot(hold.white),
      engine: a.engine,
      four: moves,
      offers,
      rng: rng(42),
    });
    moves.push(pick);
  }
  return { ...hold, moves, swaps, option };
}
