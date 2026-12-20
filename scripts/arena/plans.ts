/** 아레나 대진표. 이름 하나가 판 목록 하나이고, 판 번호로 작업을 나눈다(같은 쌍은 늘 같은 작업). */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strengthHash, type BotDefinition } from "../../src/core/bots/definition";
import { ROSTER } from "../../src/core/bots/roster";
import { arenaBot, rosterName } from "./anchors";
import type { GameSpec } from "./game";
import { LEVELS, MEASURED, MEASURED_6050, nearestMeasured, toArena } from "./levels";
import { WASM_FILE, sha } from "./pool";

const openings = (
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../bench/sprt/openings-balanced.json", import.meta.url)),
      "utf8",
    ),
  ) as { openings: { name: string; moves: [number, number][] }[] }
).openings;

/** 자유 렌주: 흑 첫 수만 가운데(§4.5). */
const FREE_OPENING = { name: "free", moves: [[7, 7]] as [number, number][] };

/** 두 봇을 균형 개시(`free` 면 가운데 한 점)에서 흑백 바꿔 `pairs` 쌍. 판 번호 2k · 2k+1 이 한 쌍이다. */
function match(
  a: string,
  b: string,
  pairs: number,
  from: number,
  free: boolean | { name: string; moves: [number, number][] } = false,
): GameSpec[] {
  return Array.from({ length: pairs }, (_, p) => {
    const o =
      typeof free === "object" ? free : free ? FREE_OPENING : openings[p % openings.length]!;
    const spec = (id: number, black: string, white: string): GameSpec => ({
      id,
      black,
      white,
      opening: o.moves.map(([x, y]) => y * 15 + x),
      openingName: o.name,
    });
    return [spec(from + 2 * p, a, b), spec(from + 2 * p + 1, b, a)];
  }).flat();
}

/** 약한 쪽부터. 모양 점수 봇(L) 뒤에 엔진 봇(사람 1400~2700 에 맞춘 값)이 이어지고, 끝은 실수 없는 봇이다. */
export const LADDER: readonly string[] = [
  ...[250, 400, 550, 700, 850, 1000, 1150, 1300].map((r) => `${r}L`),
  ...[1400, 1500, 1600, 1700, 1800, 1900, 2000, 2100, 2200, 2300, 2400, 2500, 2600, 2700].map(
    String,
  ),
  "max",
];

/** 사다리에서 200점 넘게 벌어진 두 곳 — 모양 점수와 엔진의 경계, 맨 위. 후보 수를 바꿔 사이를 메워 본다. */
export const GAP_LOW: readonly string[] = [
  "1150L",
  "1300L",
  "1450L",
  "1400x16",
  "1400x12",
  "1400",
  "1500",
];
export const GAP_TOP: readonly string[] = [
  "2500",
  "2700",
  "2800",
  "2800x4",
  "2800x3",
  "2800x2",
  "max",
];

/** 봇 점수를 사람 레이팅으로 옮기는 식(§4.1)을 맞출 앵커. 둔 수를 채점해 손실 분포가 닮은 사람 레이팅을 찾는다. */
export const SCALE: readonly string[] = [
  "1400x16",
  ...LADDER.filter((n) => /^\d+$/.test(n)),
  "2800x4",
  "2800x2",
  "max",
];

/** 앞뒤 `reach` 칸까지의 상대와 모두 `pairs` 쌍씩. */
function ladder(names: readonly string[], reach: number, pairs: number, from: number): GameSpec[] {
  const out: GameSpec[] = [];
  names.forEach((a, i) => {
    for (let j = i + 1; j <= Math.min(names.length - 1, i + reach); j++)
      out.push(...match(a, names[j]!, pairs, from + out.length));
  });
  return out;
}

/**
 * 잰 값이 없는 단계 봇은 목표를 아레나로 옮겨 쓴다. 두 차례 모두 첫 환산식(표시 = 1.030 × 아레나 − 21)으로 상대를
 * 골랐다 — 대진표가 지금 `arena-scale.json` 에 따라 바뀌지 않게 그 식을 적어 둔다.
 */
const guess = (bot: string, target: number | null, table: Readonly<Record<string, number>>) =>
  table[bot] ?? (target === null ? table.max! : (target + 21) / 1.0295);

/**
 * 경계 · 꼭대기에서 손잡이의 기울기를 보려고 단계 봇 옆에 함께 재는 봇과 그 상대. 단계가 목표에서 벗어나면 이 값으로
 * 손잡이를 다시 정한다.
 */
export const LEVEL_PROBES: readonly [string, string[]][] = [
  ["1400x16b0.25", ["1450L", "1400x16"]],
  ["1400x16b1", ["1300L", "1450L"]],
  ["2800x4s0.3", ["2800", "2800x4"]],
  ["2800x2s0.15", ["2800x3", "2800x2"]],
  ["2800x2s0.02", ["2800x2", "max"]],
];

/** 첫 측정 때의 단계 봇(2026-12-12, 실행 48915729786). 대진표가 늘 같은 판을 내도록 얼려 둔다. */
const LEVELS_1: readonly string[] = [
  "457L",
  "595L",
  "720L",
  "868L",
  "976L",
  "1102L",
  "1240L",
  "1400x16b0.5",
  "1400x16",
  "1400",
  "1485",
  "1556",
  "1640",
  "1749",
  "1851",
  "1957",
  "2055",
  "2189",
  "2355",
  "2552",
  "2734",
  "2800x4s0.2",
  "2800x3",
  "2800x2s0.05",
  "max",
];

/** B4 마감의 단계 봇(2026-12-12): 사람 1500 이상(11~24단계)에 패배 가드를 켰다. 25단계는 후보가 하나라 그대로다. */
export const LEVELS_3: readonly string[] = [
  "457L",
  "595L",
  "720L",
  "868L",
  "976L",
  "1102L",
  "1240L",
  "1400x16b0.7",
  "1400x16",
  "1400",
  "1500g",
  "1556g",
  "1640g",
  "1749g",
  "1851g",
  "1957g",
  "2055g",
  "2189g",
  "2355g",
  "2552g",
  "2734g",
  "2800x4s0.2g",
  "2800x3g",
  "2800x2s0.05g",
  "max",
];

/**
 * 단계 측정(§4.2): 이웃 단계끼리, 그리고 단계마다 이미 잰 봇 가장 가까운 둘과 `pairs` 쌍씩. 잰 봇이 이어 주어 지난
 * 대국과 한 번에 맞출 수 있다. `only` 가 있으면 그 봇이 낀 대진만(바뀐 단계만 다시 잴 때).
 */
function levels(
  bots: readonly string[],
  pairs: number,
  from: number,
  table: Readonly<Record<string, number>>,
  only?: ReadonlySet<string>,
): GameSpec[] {
  const out: GameSpec[] = [];
  const add = (a: string, b: string) => {
    if (!only || only.has(a) || only.has(b)) out.push(...match(a, b, pairs, from + out.length));
  };
  bots.forEach((bot, i) => {
    const next = bots[i + 1];
    if (next) add(bot, next);
    if (only && !only.has(bot)) return;
    // 두 차례 모두 24단계 목표가 2750(첫 max 2835 로 나눈 값)이었다.
    const target = i === 23 ? 2750 : LEVELS[i]!.target;
    for (const ref of nearestMeasured(guess(bot, target, table), 2, bot, table)) add(bot, ref);
  });
  return out;
}

/** 자유 렌주 흑 이점(§4.5): 사다리 봇마다 자기 자신과, 그리고 바로 위 봇과 가운데 한 점에서. */
function free(pairs: number, from: number): GameSpec[] {
  const out: GameSpec[] = [];
  LADDER.forEach((a, i) => {
    out.push(...match(a, a, pairs, from + out.length, true));
    const b = LADDER[i + 1];
    if (b) out.push(...match(a, b, pairs, from + out.length, true));
  });
  return out;
}

/**
 * 기준 폰 확인(§4.4 «같은지 확인»): 폰(`/dev/bot-check`)과 CI 가 같은 판을 두고 결과를 견준다. [단계, 단계, 쌍 수].
 * 노드가 적은 단계 · 중간 · 상한 단계에서 하나씩. 폰에서 약 30분.
 */
export const DEVICE_MATCHES: readonly [number, number, number][] = [
  [10, 11, 10],
  [14, 15, 10],
  [19, 20, 8],
];

function device(from: number): GameSpec[] {
  const out: GameSpec[] = [];
  const bot = (k: number) => LEVELS[k - 1]!.bot;
  for (const [a, b, pairs] of DEVICE_MATCHES)
    out.push(...match(bot(a), bot(b), pairs, from + out.length));
  return out;
}

/** 고정한 앵커 표(`levels-fit.ts --anchors`). 새 봇은 이 값에 대어 잰다(§4.4). */
export const ANCHOR_TABLE = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../content/bots/arena-anchors.json", import.meta.url)),
    "utf8",
  ),
) as {
  engine: { sha256: string };
  /** 잰 때의 정책 지문 해시(`policyHash`). null 은 지문이 생기기 전에 잰 표예요. */
  policy: string | null;
  games: number;
  blackAdvantage: number;
  /** `def`: 잰 때의 세기 해시(`strengthHash`). */
  ratings: Record<string, { arena: number; se: number; games: number; def: string }>;
};

const POLICY_FILE = fileURLToPath(
  new URL("../../content/bots/policy-fingerprint.json", import.meta.url),
);

/** 지금 정책 지문(`fingerprint.ts`)의 해시. 지문 파일이 없으면 null. */
export function policyHash(): string | null {
  if (!existsSync(POLICY_FILE)) return null;
  const j = JSON.parse(readFileSync(POLICY_FILE, "utf8")) as { engine: string; bots: unknown };
  return createHash("sha256")
    .update(JSON.stringify([j.engine, j.bots]))
    .digest("hex")
    .slice(0, 16);
}

/** 이름이 가리키는 지금 정의의 세기 해시. 명단 봇은 이름에 든 해시, 없어진 이름은 null. */
export function currentDef(name: string): string | null {
  // 명단 봇의 이름은 잰 때의 세기 해시를 담고 있다(`rosterName`). 정의가 바뀌어 지금 명단에 없는 옛 이름도 그 해시가 정의다.
  const at = /^bot:[^@]+@([0-9a-f]{16})$/.exec(name);
  if (at) return at[1]!;
  try {
    return strengthHash(arenaBot(name));
  } catch {
    return null;
  }
}

/**
 * 앵커 표의 값을 지금 쓸 수 없는 까닭(docs/봇-전수조사-2026-12-14.md §2.12). 이름이 같아도 정의 · 정책 · 엔진이 바뀌면
 * 그 값은 지금 봇의 세기가 아니에요. `names` 를 주면 그 이름만 봐요.
 */
export function anchorIssues(names?: readonly string[]): string[] {
  const out: string[] = [];
  if (ANCHOR_TABLE.engine.sha256 !== ENGINE_SHA) out.push("엔진이 배포 엔진과 달라요");
  const p = policyHash();
  if (ANCHOR_TABLE.policy === null || ANCHOR_TABLE.policy !== p)
    out.push(`정책 지문이 달라요(표 ${ANCHOR_TABLE.policy ?? "없음"} · 지금 ${p ?? "없음"})`);
  for (const n of names ?? Object.keys(ANCHOR_TABLE.ratings)) {
    const r = ANCHOR_TABLE.ratings[n];
    if (!r) out.push(`${n}: 표에 없어요`);
    else if (r.def !== currentDef(n)) out.push(`${n}: 정의가 바뀌었어요`);
  }
  return out;
}

/** 앵커 표에 대어 맞추기 전에 불러요. 낡은 값에 맞추면 틀린 레이팅이 나와서 멈춰요. */
export function assertFreshAnchors(names?: readonly string[]): void {
  const bad = anchorIssues(names);
  if (bad.length)
    throw new Error(
      `앵커 표를 지금 쓸 수 없어요(${bad.length}개). 앵커를 다시 잰 뒤에 맞춰요(4단계 P1).\n  ` +
        bad.slice(0, 20).join("\n  ") +
        (bad.length > 20 ? `\n  … ${bad.length - 20}개 더` : ""),
    );
}

const ENGINE_SHA = sha(fileURLToPath(new URL(`../../${WASM_FILE}`, import.meta.url)));

/** 다시 재야 하는 명단 봇: 잰 적이 없거나, 세기 칸 · 대국 엔진이 잰 때와 다르다. */
export const isStale = (b: BotDefinition): boolean =>
  !b.measured || b.measured.defHash !== strengthHash(b) || b.measured.engine !== ENGINE_SHA;

const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};

/** 대진(두 이름 · 차례)마다 정해진 판 번호 묶음 — 어느 대진표로 돌려도 같은 대진은 같은 판이다. */
export const rosterBase = (a: string, b: string, round: number): number =>
  5_000_000 + (fnv(`${a}|${b}|${round}`) % 400_000) * 100;

/**
 * 명단 봇의 상대: 지난 측정(없으면 목표를 아레나로 옮긴 값)에 가장 가까운 앵커 `k` 개. 표에는 정의를 바꾸기 전의 명단 봇
 * (`bot:<id>@<옛 해시>`)도 남아 있는데, 그 봇은 이제 둘 수 없으니 상대로 고르지 않는다(지금 정의의 명단 봇과 손잡이 봇만).
 */
export function rosterRefs(b: BotDefinition, k = 3): string[] {
  const guess = b.measured?.arena ?? toArena(b.target);
  const current = new Set(ROSTER.map(rosterName));
  const self = rosterName(b);
  return Object.entries(ANCHOR_TABLE.ratings)
    .filter(([n]) => n !== self && (!n.startsWith("bot:") || current.has(n)))
    .sort((x, y) => Math.abs(x[1].arena - guess) - Math.abs(y[1].arena - guess))
    .slice(0, k)
    .map(([n]) => n);
}

/**
 * 명단 봇 측정(§4.4 «다른 봇»): 봇마다 가까운 앵커 셋과 `pairs` 쌍씩. `roster` 는 다시 재야 하는 봇만, `roster:a,b`
 * 는 그 봇들, `roster-all` 은 모두. 이름 뒤 숫자(`roster2:a`)는 차례라서, 같은 봇을 한 번 더 잴 때 다른 판이 나온다.
 */
function roster(spec: string, pairs = 40): GameSpec[] {
  const m = /^roster(\d*)(?::(.+))?$/.exec(spec);
  if (!m) throw new Error(`모르는 대진표: ${spec}`);
  const round = Number(m[1] || 1);
  const bots = m[2]
    ? m[2].split(",").map((id) => {
        const b = ROSTER.find((x) => x.id === id);
        if (!b) throw new Error(`명단에 없는 봇: ${id}`);
        return b;
      })
    : ROSTER.filter(isStale);
  const out: GameSpec[] = [];
  const used = new Set<number>();
  for (const b of bots) {
    const name = rosterName(b);
    for (const ref of rosterRefs(b)) {
      let base = rosterBase(name, ref, round);
      while (used.has(base)) base += 100;
      used.add(base);
      out.push(...match(name, ref, pairs, base));
    }
  }
  return out;
}

/**
 * 4단계 최종 아레나(§8 «4단계: 판단 규칙»)의 단계 · 앵커 40개. 엔진 25단계와 환산식 앵커(`SCALE`)를 합쳐 세기 짐작
 * (`FINAL_GUESS`) 순서로 얼려 둔다 — 표를 새로 써도 대진표가 바뀌지 않는다. 2026-12-14 전수 조사 B 에서 단계 이름이
 * 바뀌어 다시 정렬했다.
 */
export const FINAL: readonly string[] = [
  "457L",
  "595L",
  "720L",
  "868L",
  "976L",
  "1102L",
  "1240L",
  "1400x16s9.5k1b0.7",
  "1400x16s9.5k1",
  "1391",
  "1484g",
  "1500",
  "1577g",
  "1600",
  "1670g",
  "1700",
  "1762g",
  "1800",
  "1855g",
  "1900",
  "1948g",
  "2000",
  "2041g",
  "2100",
  "2134g",
  "2200",
  "2227g",
  "2300",
  "2319g",
  "2400",
  "2403g",
  "2477g",
  "2500",
  "2600",
  "2700",
  "2800x4",
  "2800x3g",
  "2800x2",
  "2800x2s0.05g",
  "max",
];

/**
 * `FINAL` 봇의 아레나 값 짐작(순서와 명단 봇의 상대를 고르는 데만 쓴다). 2026-12-14 전수 조사 B 뒤 앵커 길이 사람에
 * 맞춰져 평범한 앵커는 이름 값 그대로, 노드 상한 위 손잡이 봇은 순서만 둔다.
 */
const FINAL_GUESS: Readonly<Record<string, number>> = {
  "457L": 359,
  "595L": 457,
  "720L": 591,
  "868L": 757,
  "976L": 888,
  "1102L": 1029,
  "1240L": 1126,
  "1400x16s9.5k1b0.7": 1215,
  "1400x16s9.5k1": 1318,
  "1391": 1391,
  "1484g": 1484,
  "1500": 1500,
  "1577g": 1577,
  "1600": 1600,
  "1670g": 1670,
  "1700": 1700,
  "1762g": 1762,
  "1800": 1800,
  "1855g": 1855,
  "1900": 1900,
  "1948g": 1948,
  "2000": 2000,
  "2041g": 2041,
  "2100": 2100,
  "2134g": 2134,
  "2200": 2200,
  "2227g": 2227,
  "2300": 2300,
  "2319g": 2319,
  "2400": 2400,
  "2403g": 2403,
  "2477g": 2477,
  "2500": 2500,
  "2600": 2600,
  "2700": 2700,
  "2800x4": 2720,
  "2800x3g": 2740,
  "2800x2": 2760,
  "2800x2s0.05g": 2780,
  max: 2800,
};

/** 4단계 최종 사다리: 앞뒤 3칸까지 150쌍씩. 대진마다 판 묶음을 돌려준다(채점 몫을 고를 때 쓴다). */
function finalLadder(): { a: string; b: string; games: GameSpec[] }[] {
  const out: { a: string; b: string; games: GameSpec[] }[] = [];
  let from = 1_000_000;
  FINAL.forEach((a, i) => {
    for (let j = i + 1; j <= Math.min(FINAL.length - 1, i + 3); j++) {
      out.push({ a, b: FINAL[j]!, games: match(a, FINAL[j]!, 150, from) });
      from += 300;
    }
  });
  return out;
}

/** 4단계 명단 봇: 시작 때의 측정값에 가장 가까운 `FINAL` 봇 셋과 80쌍씩. */
function finalRoster(): GameSpec[] {
  const out: GameSpec[] = [];
  ROSTER.forEach((b, i) => {
    const guess = b.measured?.arena ?? toArena(b.target);
    const refs = [...FINAL]
      .sort((x, y) => Math.abs(FINAL_GUESS[x]! - guess) - Math.abs(FINAL_GUESS[y]! - guess))
      .slice(0, 3);
    refs.forEach((ref, k) =>
      out.push(...match(rosterName(b), ref, 80, 2_000_000 + i * 1000 + k * 200)),
    );
  });
  return out;
}

/** 채점 몫(P2): 두 봇 모두 L 도 `max` 도 아닌 대진의 앞 `pairs` 쌍. */
function finalScore(pairs: number): GameSpec[] {
  const plain = (n: string) => !n.endsWith("L") && n !== "max";
  return finalLadder()
    .filter((m) => plain(m.a) && plain(m.b))
    .flatMap((m) => m.games.slice(0, 2 * pairs));
}

/**
 * 재조사 · 4단계의 사람 닮음 채점 몫(2026-12-14 전수 조사 «재조사 = 최종 아레나»): 균형 개시는 `final-score` 가 맡고,
 * 여기는 명단 봇(`final` 의 명단 대진마다 앞 15쌍)과 자유 렌주 · 타라구치-10(`final-free` · `final-t10` 의 대진마다 앞
 * 10쌍, 두 봇 모두 L 도 `max` 도 아닌 대진)이다. 판은 `final` · `final-free` · `final-t10` 이 둔 것을 쓴다(`--games-from`).
 */
function finalProfile(): GameSpec[] {
  const plain = (g: GameSpec) => [g.black, g.white].every((n) => !n.endsWith("L") && n !== "max");
  const firstPairs = (games: GameSpec[], per: number, pairs: number) =>
    games.filter((_, k) => k % (2 * per) < 2 * pairs);
  return [
    ...firstPairs(finalRoster(), 80, 15),
    ...firstPairs(finalColor("free", 1_100_000), 40, 10).filter(plain),
    ...firstPairs(finalColor("t10", 1_300_000), 40, 10).filter(plain),
  ];
}

/**
 * 4단계 P4 흑백 이점: 엔진 25단계가 자기 자신과 · 바로 위 단계와 40쌍씩. `free` 는 가운데 한 점, `swap` 은 첫 수 이후
 * 교환에서 봇이 흑일 때의 첫 수(가장자리 h2, 백은 교환하지 않는다 — `swapAfterFirstMove`), `t10` 은 빈 판에서 협상부터.
 * 첫 수 이후 교환에서 흑이 가운데 쪽에 두면 봇이 교환해 흑을 가져가니 그때는 자유 렌주(가운데 한 점)와 같다.
 */
function finalColor(kind: "free" | "swap" | "t10", from: number): GameSpec[] {
  const o =
    kind === "free"
      ? FREE_OPENING
      : kind === "swap"
        ? { name: "swap-h2", moves: [[7, 1]] as [number, number][] }
        : { name: "t10", moves: [] as [number, number][] };
  const bots = LEVELS.map((l) => l.bot);
  const out: GameSpec[] = [];
  bots.forEach((a, i) => {
    out.push(...match(a, a, 40, from + out.length, o));
    const b = bots[i + 1];
    if (b) out.push(...match(a, b, 40, from + out.length, o));
  });
  return out;
}

/**
 * 4단계 `final` 을 한 번에 맞춘 아레나 값(2026-12-15 P1, `final` 39,480판만, `2000` 고정). `final-fix` 의 상대를 고르는
 * 데만 쓴다 — 레이팅은 `final-fit.ts --extra` 가 `final` 판으로 다시 맞춘 표에 고정해 낸다. 얼려 둬서 대진표가 바뀌지 않는다.
 */
export const FINAL_ARENA: Readonly<Record<string, number>> = {
  "bot:kongi@5bedba12d1b2fd20": 398,
  "457L": 471,
  "bot:baram@880be0beeaa05d0b": 496,
  "bot:dotori@6611f34c1ca7a745": 524,
  "595L": 545,
  "bot:byeori@292d529dec989066": 598,
  "bot:morae@26ae8df8b606aaa1": 605,
  "720L": 667,
  "868L": 845,
  "976L": 971,
  "1102L": 1112,
  "1240L": 1211,
  "1400x16s9.5k1": 1232,
  "1400x16s9.5k1b0.7": 1244,
  "bot:bulkkot@4033b6f95a69a1cb": 1249,
  "1391": 1436,
  "1484g": 1477,
  "bot:miro@c0dcf1e1d431bb90": 1483,
  "1500": 1506,
  "1577g": 1554,
  "1600": 1562,
  "bot:seongbyeok@a52448d088c6eeff": 1573,
  "1700": 1660,
  "1670g": 1661,
  "bot:beongae@30fc9ffba4ffebff": 1716,
  "1762g": 1742,
  "1800": 1754,
  "bot:yeou@6392aa108672b8ea": 1848,
  "1855g": 1852,
  "1900": 1902,
  "1948g": 1983,
  "2000": 2000,
  "2041g": 2050,
  "2100": 2109,
  "bot:seogo@06db764e1996689d": 2139,
  "2134g": 2139,
  "2200": 2186,
  "2227g": 2215,
  "2300": 2256,
  "2319g": 2265,
  "2403g": 2316,
  "2400": 2327,
  "2477g": 2357,
  "2700": 2386,
  "2500": 2393,
  "2600": 2399,
  "2800x4": 2467,
  "2800x3g": 2514,
  "2800x2s0.05g": 2588,
  "2800x2": 2597,
  max: 2618,
};

/**
 * ±50 규칙 · 사람 닮음의 `final-fix`(§8 «4단계» P1, 2026-12-15): `final` 에 없는 새 봇(지금 `LEVELS` · 명단 중 이름이
 * `FINAL_ARENA` 에 없는 것)마다 `final` 의 사다리 봇 중 아레나 값이 짐작(목표의 아레나 값)에 가장 가까운 셋과 80쌍씩,
 * 균형 개시. 짐작은 단계 목표(25단계는 `max` 값), 명단은 목표다.
 */
export function finalFixBots(): { bot: string; guess: number; L: boolean }[] {
  const out: { bot: string; guess: number; L: boolean }[] = [];
  for (const l of LEVELS)
    out.push({
      bot: l.bot,
      guess: l.target === null ? FINAL_ARENA["max"]! : toArena(l.target),
      L: l.bot.endsWith("L"),
    });
  for (const b of ROSTER)
    out.push({ bot: rosterName(b), guess: toArena(b.target), L: b.tier === "L" });
  return out.filter(
    (x, i) => !(x.bot in FINAL_ARENA) && out.findIndex((y) => y.bot === x.bot) === i,
  );
}

function finalFix(): { bot: string; L: boolean; games: GameSpec[] }[] {
  const ladder = FINAL.filter((n) => n in FINAL_ARENA);
  return finalFixBots().map((x, i) => {
    const refs = [...ladder]
      .sort((p, q) => Math.abs(FINAL_ARENA[p]! - x.guess) - Math.abs(FINAL_ARENA[q]! - x.guess))
      .slice(0, 3);
    return {
      bot: x.bot,
      L: x.L,
      games: refs.flatMap((ref, k) => match(x.bot, ref, 80, 2_500_000 + i * 1000 + k * 200)),
    };
  });
}

/** `final-fix` 의 채점 몫: 모양 점수(L) 밖 새 봇의 대진마다 앞 15쌍(사람 닮음 · 숨은 위협 · 터짐). */
function finalFixScore(): GameSpec[] {
  return finalFix()
    .filter((x) => !x.L)
    .flatMap((x) => x.games.filter((_, k) => k % 160 < 30));
}

/**
 * 알려진 문제 고치기(2026-12-19, §8 «4단계» 남은 문제): 21 · 22단계 후보와 견줄 지금 봇. 짐작은 목표의 아레나 값(지금
 * 봇은 잰 값)이다.
 *  - 21단계(목표 2490, `2477g` 중반 터짐 2028): 후보 6 → 5 로 후보마다 노드를 늘린 `2400x5g` · `2440x5g` · `2477x5g`.
 *  - 22단계(목표 2570, `2800x5g` 자유 렌주 되풀이 81%): 24단계와 같은 고침 s 0.05 → 0.07, `2800x5s0.07g`.
 *  - 견줄 지금 봇: 20단계 `2319g`(터짐 통과) · 21단계 `2477g` · 22단계 `2800x5g`(터짐 통과). 앵커 표에 있어도 고정하지
 *    않고 다시 재 앵커 고정 맞추기가 표의 값을 되찾는지 본다.
 */
export const FIX2_BOTS: readonly { bot: string; guess: number }[] = [
  { bot: "2400x5g", guess: toArena(2490) },
  { bot: "2440x5g", guess: toArena(2490) },
  { bot: "2477x5g", guess: toArena(2490) },
  { bot: "2800x5s0.07g", guess: toArena(2570) },
  { bot: "2319g", guess: FINAL_ARENA["2319g"]! },
  { bot: "2477g", guess: FINAL_ARENA["2477g"]! },
  { bot: "2800x5g", guess: toArena(2570) },
];

/** `fix2`: `FIX2_BOTS` 마다 `final` 사다리 봇(자기 빼고) 중 짐작에 가장 가까운 셋과 80쌍씩, 균형 개시. */
function fix2(): { bot: string; games: GameSpec[] }[] {
  const ladder = FINAL.filter((n) => n in FINAL_ARENA);
  return FIX2_BOTS.map((x, i) => {
    const refs = ladder
      .filter((n) => n !== x.bot)
      .sort((p, q) => Math.abs(FINAL_ARENA[p]! - x.guess) - Math.abs(FINAL_ARENA[q]! - x.guess))
      .slice(0, 3);
    return {
      bot: x.bot,
      games: refs.flatMap((ref, k) => match(x.bot, ref, 80, 2_800_000 + i * 1000 + k * 200)),
    };
  });
}

/**
 * `fix2-free`: 자유 렌주 되풀이(가운데 한 점). 22단계 · 21단계 후보와 지금 22단계가 자기와 · 아래 · 위 이웃과 40쌍씩
 * (`finalColor` 에서 한 봇이 만나는 대진과 같은 꼴). 21단계 후보의 위 이웃은 새 22단계, 22단계의 아래는 지금 21단계다.
 */
function fix2Free(): GameSpec[] {
  const rows: [string, string, string][] = [
    ["2400x5g", "2319g", "2800x5s0.07g"],
    ["2440x5g", "2319g", "2800x5s0.07g"],
    ["2477x5g", "2319g", "2800x5s0.07g"],
    ["2800x5s0.07g", "2477g", "2800x3g"],
    ["2800x5g", "2477g", "2800x3g"],
  ];
  const out: GameSpec[] = [];
  rows.forEach(([a, lo, hi]) => {
    for (const b of [a, lo, hi]) out.push(...match(a, b, 40, 1_800_000 + out.length, true));
  });
  return out;
}

/**
 * `fix2-yeou`: 여우의 숨은 위협(final-fix 에서 사건 30번)을 더 많은 판으로. 지금 여우가 시작 측정값에 가장 가까운
 * `final` 봇 셋과 80쌍씩(`finalRoster` 와 같은 상대 고르기, 판 번호만 옮김). 모두 채점한다.
 */
function fix2Yeou(): GameSpec[] {
  const b = ROSTER.find((x) => x.id === "yeou")!;
  const guess = b.measured?.arena ?? toArena(b.target);
  return [...FINAL]
    .sort((x, y) => Math.abs(FINAL_GUESS[x]! - guess) - Math.abs(FINAL_GUESS[y]! - guess))
    .slice(0, 3)
    .flatMap((ref, k) => match(rosterName(b), ref, 80, 2_900_000 + k * 200));
}

/**
 * 정책 수정 확인 표본(2026-12-13 중반 확인 읽기): 엔진 25단계가 바로 위 단계와, 명단 봇은 목표가 가장 가까운 단계와
 * 균형 개시 20쌍씩. 모두 채점해 `blunder-diag.ts` 로 초반 · 중반 · 외길 표를 다시 낸다. 레이팅은 재지 않는다.
 */
function sample(from: number, pairs = 20): GameSpec[] {
  const out: GameSpec[] = [];
  LEVELS.forEach((l, i) => {
    const b = LEVELS[i + 1];
    if (b) out.push(...match(l.bot, b.bot, pairs, from + out.length));
  });
  for (const b of ROSTER) {
    const ref = [...LEVELS].sort(
      (x, y) => Math.abs((x.target ?? 3000) - b.target) - Math.abs((y.target ?? 3000) - b.target),
    )[0]!;
    out.push(...match(rosterName(b), ref.bot, pairs, from + out.length));
  }
  return out;
}

/**
 * 4단계 전 전수 조사(2026-12-14, 레이팅 확정이 아니라 진단): 지금 정의의 모든 봇을 균형 개시 · 자유 렌주 · 타라구치-10
 * 에서 둔다. `deep` 은 대국 전부, `deep-score` 는 그중 채점할 몫이다.
 *  - 사다리: 엔진 단계가 바로 위 단계와 60쌍, 두 칸 위와 40쌍(균형 개시).
 *  - 명단: 레이팅(없으면 목표)이 가장 가까운 단계 셋과 40쌍씩(균형 개시).
 *  - 자유 렌주(가운데 한 점): 단계가 바로 위와 15쌍, 명단 봇이 가장 가까운 단계와 10쌍.
 *  - 타라구치-10(빈 판에서 협상부터): 단계가 바로 위와 15쌍.
 * 채점 몫: 사다리 바로 위의 앞 30쌍, 명단의 앞 15쌍씩, 자유 렌주 · 타라구치-10 전부.
 */
function deep(): { games: GameSpec[]; score: GameSpec[] } {
  const games: GameSpec[] = [];
  const score: GameSpec[] = [];
  const from = 4_000_000;
  const add = (g: GameSpec[], scored: number) => {
    games.push(...g);
    score.push(...g.slice(0, 2 * scored));
  };
  const at = () => from + games.length;
  const nearest = (r: number, k: number) =>
    [...LEVELS]
      .sort(
        (x, y) =>
          Math.abs((x.bot === "max" ? 2830 : (x.target ?? 2830)) - r) -
          Math.abs((y.bot === "max" ? 2830 : (y.target ?? 2830)) - r),
      )
      .slice(0, k);
  LEVELS.forEach((l, i) => {
    const b = LEVELS[i + 1];
    const c = LEVELS[i + 2];
    if (b) add(match(l.bot, b.bot, 60, at()), 30);
    if (c) add(match(l.bot, c.bot, 40, at()), 0);
  });
  for (const r of ROSTER)
    for (const ref of nearest(r.rating ?? r.target, 3))
      add(match(rosterName(r), ref.bot, 40, at()), 15);
  LEVELS.forEach((l, i) => {
    const b = LEVELS[i + 1];
    if (b) add(match(l.bot, b.bot, 15, at(), true), 15);
  });
  for (const r of ROSTER)
    add(match(rosterName(r), nearest(r.rating ?? r.target, 1)[0]!.bot, 10, at(), true), 10);
  const t10 = { name: "t10", moves: [] as [number, number][] };
  LEVELS.forEach((l, i) => {
    const b = LEVELS[i + 1];
    if (b) add(match(l.bot, b.bot, 15, at(), t10), 15);
  });
  return { games, score };
}

export function plan(name: string): GameSpec[] {
  if (name === "deep") return deep().games;
  if (name === "deep-score") return deep().score;
  if (name === "sample") return sample(3_000_000);
  // 재조사 전 확인 표본(2026-12-14 전수 조사 B): 맞춘 값이 사람 닮음 쪽으로 갔는지 10쌍씩 채점해 본다.
  if (name === "check") return sample(3_500_000, 10);
  if (name === "final-free") return finalColor("free", 1_100_000);
  if (name === "final-swap") return finalColor("swap", 1_200_000);
  if (name === "final-t10") return finalColor("t10", 1_300_000);
  if (name === "final") return [...finalLadder().flatMap((m) => m.games), ...finalRoster()];
  if (name === "final-score") return finalScore(25);
  if (name === "final-profile") return finalProfile();
  // final-fix(2026-12-15): 새 봇의 세기 · 사람 닮음, 바뀐 정책(타라구치-10 5수)과 새 단계 이름으로 자유 렌주 · 타라구치-10 을
  // 다시(판 번호를 옮겨 재조사 판과 섞이지 않게).
  if (name === "final-fix") return finalFix().flatMap((x) => x.games);
  if (name === "final-fix-score") return finalFixScore();
  if (name === "fix-free") return finalColor("free", 1_500_000);
  if (name === "fix-t10") return finalColor("t10", 1_600_000);
  // P4(2026-12-18): 첫 수 이후 교환을 지금 단계 이름으로(재조사의 `final-swap` 은 final-fix 전 단계였다).
  if (name === "fix-swap") return finalColor("swap", 1_700_000);
  // 알려진 문제 고치기(2026-12-19): 21 · 22단계 후보 · 여우. `fix2-score` 는 `fix2` 대진마다 앞 40쌍(그 봇 차례의
  // 15~29수만 채점해서 판을 늘렸다).
  if (name === "fix2") return fix2().flatMap((x) => x.games);
  if (name === "fix2-score") return fix2().flatMap((x) => x.games.filter((_, k) => k % 160 < 80));
  if (name === "fix2-free") return fix2Free();
  if (name === "fix2-yeou") return fix2Yeou();
  // 21 · 22단계 사람 닮음 공식 판정(2026-12-20): `fix2` 의 두 봇 대진마다 앞 15쌍(final-fix-score 와 같은 몫)을 같은
  // 판 번호로 다시 두고 모든 수를 채점한다(`bot-arena.yml`). 판정은 사람 곡선이 있는 PC 에서 `human-check.ts`.
  if (name === "fix2-check")
    return fix2()
      .filter((x) => x.bot === "2400x5g" || x.bot === "2477x5g")
      .flatMap((x) => x.games.filter((_, k) => k % 160 < 30));
  if (name === "roster-all") return roster(`roster:${ROSTER.map((b) => b.id).join(",")}`);
  if (name.startsWith("roster")) return roster(name);
  switch (name) {
    case "ladder":
      return ladder(LADDER, 2, 40, 300_000);
    case "gap-low":
      return ladder(GAP_LOW, 2, 40, 400_000);
    case "gap-top":
      return ladder(GAP_TOP, 2, 40, 410_000);
    case "scale":
      return ladder(SCALE, 1, 25, 500_000);
    case "levels-1": {
      const out = levels(LEVELS_1, 40, 600_000, MEASURED_6050);
      for (const [bot, refs] of LEVEL_PROBES)
        for (const ref of refs) out.push(...match(bot, ref, 40, 600_000 + out.length));
      return out;
    }
    case "levels-2": {
      // 2차(실행 48919089633): 8 · 11 · 12단계를 바꾼 그때의 단계로 얼려 둔다.
      const now = LEVELS_1.map((b, i) => ({ 7: "1400x16b0.7", 10: "1500", 11: "1570" })[i] ?? b);
      return levels(now, 40, 610_000, MEASURED, new Set(now.filter((b) => !LEVELS_1.includes(b))));
    }
    case "levels-3":
      // B4 마감: 패배 가드(`g`)를 켠 11~24단계만 다시 잰다(이웃 단계 · 가장 가까운 잰 봇 둘과 40쌍씩).
      return levels(
        LEVELS_3,
        40,
        620_000,
        MEASURED,
        new Set(LEVELS_3.filter((b) => b.endsWith("g"))),
      );
    case "free":
      return free(40, 700_000);
    case "device":
      return device(800_000);
    case "smoke":
      return ladder(["700L", "1500", "2000", "max"], 1, 1, 900_000);
    default:
      throw new Error(`모르는 대진표: ${name}`);
  }
}

export const pairOf = (id: number): number => id >> 1;
