import josekiJson from "../../../content/bots/joseki-book.json";
import openingsJson from "../../../content/bots/human-openings.json";
import { fromKey, sameMove, type Move } from "../model/move";
import { inverse, tf as posTf } from "../model/pos-key";
import type { BotBook } from "./definition";
import type { Rng } from "./rng";

/**
 * 오프닝 북(docs/봇-대국-설계.md §3.3). RenjuNet 렌주 대국의 10수 나무(`human-openings.json`, B1h)에서 그 레이팅대
 * 사람이 둔 빈도로 다음 수를 뽑는다. 나무는 대칭 여덟 개를 하나로 합쳐 두었다: 수마다 «아직 같은 수순을 내는
 * 대칭들» 중 가장 작은 칸 번호를 남긴 꼴(`scripts/b1h/game-stats.ts` 의 `canonicalLine`)이라, 판의 수순을 같은
 * 방법으로 접어 마디를 찾고, 다음 수는 남은 대칭으로 판 위에 되돌린다.
 */
type Node = [string, number[], ...unknown[]];

interface OpeningsFile {
  bands: { from: number | null; to: number | null }[];
  plies: number;
  tree: Node[];
}
const OPENINGS = openingsJson as unknown as OpeningsFile;

/** 나무의 깊이(수). */
export const BOOK_PLIES = OPENINGS.plies;

const SIZE = 15;

/** 대칭 t(0..7): 1 이면 x 뒤집기, 2 면 y 뒤집기, 4 면 그다음 x · y 맞바꾸기 — `game-stats.ts` 의 `T8` 과 같다. */
function tf(t: number, m: Move): Move {
  let { x, y } = m;
  if (t & 1) x = SIZE - 1 - x;
  if (t & 2) y = SIZE - 1 - y;
  return t & 4 ? { x: y, y: x } : { x, y };
}
const idx = (m: Move) => m.y * SIZE + m.x;
/** 나무의 칸 이름(`h8` = x 7, y 7). 열은 a 부터, 행은 위에서 15 부터 센다. */
const nameOf = (m: Move) => String.fromCharCode(97 + m.x) + String(SIZE - m.y);

/** 레이팅대(0 ~ 3). 나무의 대 경계(1800 · 2100 · 2400)를 쓴다. */
export function bookBand(rating: number): number {
  return OPENINGS.bands.filter((b) => b.from !== null && rating >= b.from).length;
}

export interface BookChoice {
  move: Move;
  /** 그 레이팅대에서 그 마디를 지난 판 수. */
  games: number;
  /** 공식 정석의 수였나. */
  joseki?: boolean;
}

/** 수순이 닿는 마디의 다음 수들(판 위 좌표, 같은 마디로 가는 대칭 수는 모두). 나무 밖이면 null. */
export function bookOptions(moves: readonly Move[]): { node: Node; boards: Move[] }[] | null {
  if (moves.length >= BOOK_PLIES || SIZE !== 15) return null;
  let alive = [0, 1, 2, 3, 4, 5, 6, 7];
  let kids: Node[] = OPENINGS.tree;
  for (const m of moves) {
    const best = Math.min(...alive.map((t) => idx(tf(t, m))));
    alive = alive.filter((t) => idx(tf(t, m)) === best);
    const name = nameOf({ x: best % SIZE, y: Math.floor(best / SIZE) });
    const next = kids.find((k) => k[0] === name);
    if (!next) return null;
    kids = next.slice(2) as Node[];
  }
  if (kids.length === 0) return null;
  const taken = new Set(moves.map(idx));
  const out: { node: Node; boards: Move[] }[] = [];
  for (const node of kids) {
    const boards = new Map<number, Move>();
    for (let k = 0; k < SIZE * SIZE; k++) {
      const m = { x: k % SIZE, y: Math.floor(k / SIZE) };
      if (taken.has(k)) continue;
      if (alive.some((t) => nameOf(tf(t, m)) === node[0])) boards.set(k, m);
    }
    if (boards.size > 0) out.push({ node, boards: [...boards.values()] });
  }
  return out.length > 0 ? out : null;
}

const JOSEKI = (josekiJson as { lines: number[][] }).lines.map((l) =>
  l.map((k) => fromKey(k, SIZE)),
);

/**
 * 공식 정석 수순 위의 다음 수들(판 위 좌표). 지금 수순이 어떤 정석 수순의 앞부분과 대칭 하나로 겹치면 그 수순의 다음
 * 수를 그 대칭으로 되돌린다. 없으면 빈 목록.
 */
export function josekiNext(moves: readonly Move[]): Move[] {
  const out: Move[] = [];
  for (const line of JOSEKI) {
    if (line.length <= moves.length) continue;
    for (let t = 0; t < 8; t++) {
      if (!moves.every((m, i) => sameMove(posTf(t, SIZE, m), line[i]!))) continue;
      const next = posTf(inverse(t), SIZE, line[moves.length]!);
      if (!out.some((o) => sameMove(o, next)) && !moves.some((m) => sameMove(m, next)))
        out.push(next);
    }
  }
  return out;
}

/**
 * 북의 한 수. 정의의 `joseki` 확률로 공식 정석의 다음 수를 먼저 보고(§3.3), 아니면 사람 기보 나무에서 뽑는다. 무게는 (그 레이팅대 판 수 + ½)^temperature 이고, 같은 마디로 가는 대칭 수 사이는 고르게 뽑는다.
 * 북을 쓰지 않을 수 번호이거나 나무 밖이면 null. 둘 수 없는 칸(흑의 금수)은 `blocked` 로 거른다.
 */
export function bookMove(a: {
  book: BotBook;
  rating: number;
  moves: readonly Move[];
  rng: Rng;
  blocked?: (m: Move) => boolean;
}): BookChoice | null {
  const { book, moves, rng } = a;
  if (moves.length >= Math.min(book.depth, BOOK_PLIES)) return null;
  if ((book.joseki ?? 0) > 0) {
    const j = josekiNext(moves).filter((m) => !a.blocked?.(m));
    // 정석이 있을 때만 난수를 쓴다 — 정석이 없는 국면에서는 예전과 같은 수가 나온다.
    if (j.length > 0 && rng.next() < book.joseki!)
      return {
        move: j[Math.min(j.length - 1, Math.floor(rng.next() * j.length))]!,
        games: 0,
        joseki: true,
      };
  }
  const opts = bookOptions(moves)
    ?.map((o) => ({ ...o, boards: o.boards.filter((m) => !a.blocked?.(m)) }))
    .filter((o) => o.boards.length > 0);
  if (!opts || opts.length === 0) return null;
  const band = book.band ?? bookBand(a.rating);
  const temp = book.temperature ?? 1;
  const w = opts.map((o) => Math.pow((o.node[1][band] ?? 0) + 0.5, temp));
  const total = w.reduce((s, v) => s + v, 0);
  let r = rng.next() * total;
  let i = 0;
  while (i < w.length - 1 && r >= w[i]!) r -= w[i++]!;
  const o = opts[i]!;
  const move = o.boards[Math.min(o.boards.length - 1, Math.floor(rng.next() * o.boards.length))]!;
  return { move, games: o.node[1][band] ?? 0 };
}
