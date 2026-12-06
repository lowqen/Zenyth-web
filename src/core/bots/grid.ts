import { DEFAULT_SIZE, isPass, type Move } from "../model/move";

/**
 * 봇이 모양을 셀 때 쓰는 가벼운 판. 수순(흑부터 번갈아, PASS 는 차례만 넘김)으로 만든다.
 * 렌주 판정(금수)은 하지 않는다 — 그건 엔진의 몫이다(docs/봇-대국-설계.md §3.1).
 */
export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;
export type Color = typeof BLACK | typeof WHITE;
export type Cell = typeof EMPTY | Color;

export const opponentOf = (c: Color): Color => (c === BLACK ? WHITE : BLACK);
/** 수순 길이로 둘 차례를 정한다. 0수 = 흑. */
export const colorToMove = (plies: number): Color => (plies % 2 === 0 ? BLACK : WHITE);

export class Grid {
  readonly cells: Uint8Array;

  constructor(readonly size: number = DEFAULT_SIZE) {
    this.cells = new Uint8Array(size * size);
  }

  static fromMoves(moves: readonly Move[], size: number = DEFAULT_SIZE): Grid {
    const g = new Grid(size);
    moves.forEach((m, i) => {
      if (!isPass(m)) g.set(m.x, m.y, colorToMove(i));
    });
    return g;
  }

  inBoard(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  /** 판 밖은 -1. */
  at(x: number, y: number): Cell | -1 {
    return this.inBoard(x, y) ? (this.cells[y * this.size + x] as Cell) : -1;
  }

  set(x: number, y: number, c: Cell): void {
    this.cells[y * this.size + x] = c;
  }

  isEmpty(x: number, y: number): boolean {
    return this.at(x, y) === EMPTY;
  }

  clone(): Grid {
    const g = new Grid(this.size);
    g.cells.set(this.cells);
    return g;
  }

  stoneCount(): number {
    let n = 0;
    for (const c of this.cells) if (c !== EMPTY) n++;
    return n;
  }
}
