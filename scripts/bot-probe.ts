/**
 * 봇 정책을 **진짜 엔진**에 물려 보는 점검(docs/봇-대국-설계.md §8 B1). 가짜 엔진으로 도는 단위 시험
 * (`src/core/bots/bots.test.ts`)이 못 보는 것 — 엔진이 YXNBEST 로 후보 · 평가 · 메이트를 실제로 내는지,
 * 못 본 판(PASS)을 봇 차례로 읽는지, 같은 씨앗 · 같은 노드면 같은 수인지 — 를 네이티브 Rapfi 로 본다.
 *
 *   pnpm exec tsx scripts/bot-probe.ts [pbrain 실행 파일 | Rapfi-engine 폴더]
 *
 * 인자가 없거나 폴더면 `rapfi-engine.ts` 가 그 폴더(기본 `../Rapfi-engine`)에서 이 기계가 돌리는 가장 빠른 빌드를 고른다.
 * 엔진은 그 실행 파일의 폴더를 cwd 로 띄운다(가중치 · config.toml). 결과 요약과 실패만 찍는다.
 * 엔진 틀은 `bot-native-port.ts`(아레나 B3 도 쓴다).
 */
import { statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { Engine } from "../bench/sprt/engine.mjs";
import { NO_LAPSE, type BotDefinition } from "../src/core/bots/definition";
import { blindPlacements, placementsFor } from "../src/core/bots/engine-port";
import { chooseMove, newBotGameState } from "../src/core/bots/policy";
import { seededRng } from "../src/core/bots/rng";
import type { Move } from "../src/core/model/move";
import { CoordMapper, serialize } from "../src/engine/engine-protocol";
import { nativePort } from "./bot-native-port";
import { pickRapfiEngine } from "./rapfi-engine";

const SIZE = 15;
const coord = new CoordMapper(SIZE);

const m = (x: number, y: number): Move => ({ x, y });
const label = (p: Move) => `${String.fromCharCode(97 + p.x)}${SIZE - p.y}`;

function bot(skill: Partial<BotDefinition["skill"]>): BotDefinition {
  return {
    id: "probe",
    version: 1,
    name: { ko: "점검", en: "Probe" },
    category: "intermediate",
    tier: "M",
    color: "#336699",
    target: 1400,
    rating: null,
    ratingCi: null,
    skill: {
      theta: 0,
      nodes: 3000,
      nbest: 8,
      s: 0.4,
      c: 1.2,
      vcfVision: null,
      lapse: NO_LAPSE,
      ...skill,
    },
    style: { attack: 0, defense: 0, center: 0, trap: 0, window: 0.3 },
    think: { minMs: 0, maxMs: 0 },
    lines: {},
  };
}

async function main() {
  const arg = process.argv[2];
  const exe =
    arg && statSync(resolve(arg)).isFile() ? resolve(arg) : (await pickRapfiEngine(arg)).exe;
  console.log(`엔진  ${basename(exe)}`);
  const engine = new Engine({ name: "rapfi", cmd: exe, cwd: dirname(exe) });
  await engine.start({ boardSize: SIZE, rule: 4 });
  await engine.send(serialize({ kind: "showDetail", level: 3 }, coord).join("\n"));
  const port = nativePort(engine);
  const fails: string[] = [];
  const check = (ok: boolean, what: string) => {
    if (!ok) fails.push(what);
    console.log(`${ok ? "통과" : "실패"}  ${what}`);
  };
  try {
    // 1. 후보 · 평가: 흔한 초반(흑 3수 뒤 백 차례).
    const opening = [m(7, 7), m(8, 6), m(8, 8)];
    const r = await port.search(placementsFor(opening), { nodes: 3000, nbest: 6 });
    check(
      r.candidates.length >= 3 && r.candidates.every((c) => c.ev !== null || c.mate !== null),
      `초반 후보 ${r.candidates.length}개 · 값 있음 (${r.candidates.map((c) => `${label(c.move)}:${c.ev ?? `M${c.mate}`}`).join(" ")})`,
    );

    // 2. 같은 씨앗 · 같은 노드 → 같은 수(엔진 + 정책).
    const pick = async () =>
      (
        await chooseMove({
          moves: opening,
          bot: bot({ s: 1.5 }),
          rng: seededRng(7),
          engine: port,
          state: newBotGameState(),
        })
      ).move;
    const a = await pick();
    const b = await pick();
    check(a.x === b.x && a.y === b.y, `같은 씨앗 두 번 → ${label(a)} · ${label(b)}`);

    // 3. 못 본 판: 흑이 열린 3 을 만든 뒤 백 차례. 진짜 판은 막는 수, PASS 판은 봇(백) 차례로 읽혀야 한다.
    const three = [m(5, 7), m(5, 9), m(6, 7), m(6, 9), m(7, 7)];
    const real = await port.search(placementsFor(three), { nodes: 3000, nbest: 6 });
    const blocks = (p: Move) => p.y === 7 && (p.x === 4 || p.x === 8 || p.x === 3 || p.x === 9);
    check(
      real.candidates.every((c) => blocks(c.move)),
      `진짜 판 후보가 모두 막는 수 (${real.candidates.map((c) => label(c.move)).join(" ")})`,
    );
    const blind = await port.search(blindPlacements(three), { nodes: 3000, nbest: 6 });
    const blindAllBlock = blind.candidates.every((c) => blocks(c.move));
    check(
      !blindAllBlock && blind.candidates.length > 0,
      `못 본 판 후보는 막는 수에 묶이지 않음 (${blind.candidates.map((c) => label(c.move)).join(" ")})`,
    );
    // 차례 확인: 백(봇)이 열린 3 을 가진 판에서 흑이 마지막에 딴 데 두었다. 못 본 판(그 수 → PASS)을
    // 백 차례로 읽으면 백이 열린 4 로 이긴다(+M). 흑 차례로 읽으면 흑이 막아야 해서 +M 이 아니다.
    const whiteThree = [m(5, 7), m(5, 9), m(6, 7), m(6, 9), m(0, 14), m(7, 9), m(12, 2)];
    const turn = await port.search(blindPlacements(whiteThree), { nodes: 3000, nbest: 4 });
    const wins = turn.candidates.some((c) => (c.mate ?? 0) > 0);
    check(
      wins,
      `못 본 판을 백(봇) 차례로 읽음 — 백의 승리 수순이 보임 (${turn.candidates.map((c) => `${label(c.move)}:${c.ev ?? `M${c.mate}`}`).join(" ")})`,
    );

    // 4. 지각 실수 정책 전체: 열린 3 확률 1 → 못 본 판에서 고른다.
    const lapse = { ...NO_LAPSE, rates: { ...NO_LAPSE.rates, openThree: 1 }, scale: 1, perGame: 1 };
    const d = await chooseMove({
      moves: three,
      bot: bot({ lapse }),
      rng: seededRng(1),
      engine: port,
      state: newBotGameState(),
    });
    // 고른 수가 우연히 막는 자리일 수는 있다(못 본 판에서도 붙는 자리). 후보가 못 본 판에서 왔는지를 본다.
    check(
      d.reason === "lapse" && d.considered.some((c) => !blocks(c.move)),
      `지각 실수: 못 본 판의 후보 ${d.considered.length}개에서 ${label(d.move)}`,
    );

    // 5. 메이트 수(plies): 백이 4 를 만들 수 있는 판에서 흑이 열린 4 를 맞은 상태 → −M 이 보인다.
    const open4 = [m(4, 7), m(4, 9), m(5, 7), m(5, 9), m(6, 7), m(0, 0), m(7, 7)];
    const lost = await port.search(placementsFor(open4), { nodes: 3000, nbest: 4 });
    const mates = [...lost.candidates.map((c) => c.mate)];
    check(
      lost.candidates.length === 0 || mates.some((x) => x !== null && x < 0),
      `열린 4 를 맞은 백: 메이트 값 ${JSON.stringify(mates)} · 최선 ${lost.best ? label(lost.best) : "없음"}`,
    );

    // 6. 금수: 흑 가로 6,7 · 7,7 과 세로 8,5 · 8,6 → 8,7 이 3·3.
    const ff = [m(6, 7), m(0, 0), m(7, 7), m(0, 2), m(8, 5), m(0, 4), m(8, 6), m(14, 14)];
    const ban = await port.forbidden(ff);
    check(
      ban.some((p) => p.x === 8 && p.y === 7),
      `3·3 금수 자리 (${ban.map(label).join(" ") || "없음"})`,
    );

    // 6-2. 막을 자리가 금수라 이미 진 판: 엔진은 값 없이 구석 칸을 내고, 봇은 모양 점수로 둔다.
    const lostFf = [
      m(2, 7),
      m(3, 7),
      m(7, 5),
      m(4, 7),
      m(7, 6),
      m(5, 7),
      m(8, 6),
      m(14, 14),
      m(9, 5),
      m(6, 7),
    ];
    const m0 = await port.search(placementsFor(lostFf), { nodes: 3000, nbest: 6 });
    const dead = await chooseMove({
      moves: lostFf,
      bot: bot({}),
      rng: seededRng(3),
      engine: port,
      state: newBotGameState(),
    });
    const corner = (p: Move) => (p.x === 0 || p.x === 14) && (p.y === 0 || p.y === 14);
    check(
      m0.best !== null && corner(m0.best) && !corner(dead.move),
      `-M0 판: 엔진 ${m0.candidates.map((c) => `${label(c.move)}:M${c.mate}`).join(" ") || "후보 없음"} · 최선 ${m0.best ? label(m0.best) : "없음"} → 봇 ${label(dead.move)}`,
    );

    // 7. 재현성: 같은 국면 40번(좌표 직후 다음 명령 — ZSYNC 가 없으면 10% 남짓 갈렸다).
    const seen = new Map<string, number>();
    for (let k = 0; k < 40; k++) {
      const x = await port.search(placementsFor(opening), { nodes: 3000, nbest: 6 });
      const key = x.candidates.map((c) => `${label(c.move)}:${c.ev ?? `M${c.mate}`}`).join(" ");
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    check(
      seen.size === 1,
      `같은 국면 40번 → 결과 ${seen.size}가지 · 버려진 동기화 ${port.resyncs}번`,
    );
  } finally {
    await engine.stop();
  }
  console.log(fails.length ? `\n실패 ${fails.length}개` : "\n모두 통과");
  process.exit(fails.length ? 1 : 0);
}

await main();
