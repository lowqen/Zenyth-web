import { describe, expect, it } from "vitest";
import { RifStreamParser } from "./rif-parse";

const XML = `<?xml version="1.0"?>
<database version="1.0" date="2026-12-05">
<rules><rule id="1" name="Classic" category="1" /><rule id="11" name="Gomoku - Swap 2" category="2" /></rules>
<players>
<player id="1" disp_id="090006" name="Ando" surname="Meritee" country="1" city="1" gender="1" />
<player id="2" name="Kim" surname="Lee" country="6" city="1" gender="1" />
</players>
<tournaments>
<tournament id="1" name="WC" country="1" city="1" year="2006" month="4" start="2006-04-29" end="2006-05-05" rule="1" rated="1" />
<tournament id="2" name="Blitz" country="1" city="1" year="2007" month="1" start="0000-00-00" end="0000-00-00" rule="1" rated="1" type="2" />
</tournaments>
<games>
<game id="1" publisher="1" tournament="1" round="F2" rule="1" black="1" white="2" bresult="0.5" btime="136" wtime="126" opening="21" alt="i8" swap="R-"><move>h8 h9 i8</move></game>
<game id="2" publisher="1" tournament="2" rule="1" black="2" white="1" bresult="1" opening="3" alt="" swap=""><move>h8 i9</move></game>
<game id="3" publisher="1" tournament="2" rule="1" black="2" white="1" bresult="1" opening="3" alt="" swap=""><move></move></game>
</games>
</database>`;

describe("rif 덧붙임 칸(B1h)", () => {
  it("켜면 판마다 시간 · 개시 · 교환 · 라운드와 선수 disp_id · 대회 날짜를 모은다", () => {
    const p = new RifStreamParser(15, 0, { extras: true });
    p.push(XML);
    const r = p.finish();
    expect(r.games.count).toBe(2);
    const x = r.extras!;
    expect(x.btime).toEqual([136, -1]);
    expect(x.wtime).toEqual([126, -1]);
    expect(x.opening).toEqual([21, 3]);
    expect(x.swap).toEqual(["R-", ""]);
    expect(x.alt).toEqual(["i8", ""]);
    expect(x.round).toEqual(["F2", ""]);
    expect(x.playerDisp.get(1)).toBe("090006");
    expect(x.playerDisp.get(2)).toBe("2");
    expect(x.tournaments.get(1)).toEqual({
      month: 4,
      start: "2006-04-29",
      end: "2006-05-05",
      rule: 1,
      type: 0,
    });
    expect(x.tournaments.get(2)?.type).toBe(2);
    expect(r.ruleCategories.get(11)).toBe(2);
  });

  it("끄면(기본) 덧붙임 칸이 없다 — 앱 변환기의 메모리는 그대로", () => {
    const p = new RifStreamParser();
    p.push(XML);
    const r = p.finish();
    expect(r.extras).toBeUndefined();
    expect(r.players.get(1)).toEqual({ name: "Ando", surname: "Meritee", country: 1 });
  });
});
