import { fromKey, type Move } from "../../core/model/move";
import raw from "./node-cap-positions.json";

/** 속도를 잴 국면 — 아레나의 봇끼리 둔 판에서 결판나지 않은 국면을 5~36수에서 골랐다(칸 번호 수순). */
export const NODE_CAP_POSITIONS: readonly (readonly Move[])[] = raw.map((g) =>
  g.map((k) => fromKey(k, 15)),
);

/** 돌이 겹치지 않고 판 안에 있나(자료 점검). */
export const positionsValid = (): boolean =>
  raw.every((g) => new Set(g).size === g.length && g.every((k) => k >= 0 && k < 225));
