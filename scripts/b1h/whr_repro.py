"""B1h (파일 이름이 whr.py 면 pip 패키지 whr 를 가린다): rating.renju.net 의 WHR 을 그대로 재현하고, 판마다 두 선수의 그날 레이팅을 뽑는다.

  python scripts/b1h/whr_repro.py --rif ../renjunet_v10_20261205.rif --whr-dir work/b1h/whr_renju \
      --official work/b1h/official/index.html --out work/b1h

계산은 wind23/whr_renju(MIT)의 GameBase 와 pip 패키지 whr 를 **그대로** 부른다(docs/봇-대국-설계.md §5).
설정은 rating_config 의 renju 항목(w2 19.3, 가상 대국 2판, 보통 대회만, 표시 기준 +1900)이고, 판의 날짜는
대회 끝 날이다(GameBase.gen_games). 선수는 rif 의 id 가 아니라 disp_id 로 묶인다(같은 사람의 여러 id 를 합친 것).

내는 것(모두 work/ 아래, git 에 올리지 않는다):
  whr-games.tsv   game_id, day, black, white(disp_id), rb, sb, rw, sw — 표시 척도(+1900)의 레이팅과 불확도(1σ)
  whr-check.json  공식 목록과의 대조 결과(선수 수 · 대국 수 · 활동 선수 표의 레이팅 · ± 일치)

Windows 의 Python 3.15 에는 whr 휠이 없다 — 3.14 가상 환경을 쓴다(work/b1h/venv).
"""

import argparse
import html
import json
import os
import re
import sys
import time

BIAS = 1900.0


def parse_official(path):
    """rating.renju.net 첫 화면(활동 선수 표)의 disp_id → (레이팅, ±), 그리고 머리말의 선수 · 대국 수."""
    t = open(path, encoding="utf-8").read()
    head = re.search(r"Players:</b>\s*(\d+),\s*<b>Games:</b>\s*(\d+)", t)
    upd = re.search(r"Last update:</b>\s*(\d{4}-\d{2}-\d{2})", t)
    rows = {}
    for m in re.finditer(
        r'href="player_(\d+)\.html"[^>]*>([^<]*)</a></td><td class="num">(\d+)</td><td class="graynum">(\d+)</td>',
        t,
    ):
        rows[m.group(1)] = (int(m.group(3)), int(m.group(4)), html.unescape(m.group(2)))
    return {
        "players": int(head.group(1)) if head else None,
        "games": int(head.group(2)) if head else None,
        "date": upd.group(1) if upd else None,
        "rows": rows,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rif", required=True)
    ap.add_argument("--whr-dir", required=True)
    ap.add_argument("--official", default=None)
    ap.add_argument("--out", required=True)
    ap.add_argument(
        "--asof", default=None, help="공식 목록과 견줄 날(yyyy-mm-dd). 기본은 공식 머리말의 갱신일"
    )
    a = ap.parse_args()

    sys.path.insert(0, os.path.abspath(a.whr_dir))
    from game_base import GameBase  # noqa: E402
    from rating_config import RATINGS  # noqa: E402
    from whr import Base  # noqa: E402

    m = re.search(r"(\d{8})", os.path.basename(a.rif))
    if not m:
        sys.exit("rif 파일 이름에 날짜(yyyymmdd)가 없어요")
    ymd = m.group(1)
    cur = (int(ymd[:4]), int(ymd[4:6]), int(ymd[6:8]))
    cfg = RATINGS["renju"]
    wd = os.path.abspath(a.whr_dir)
    t0 = time.time()
    base = GameBase("renju", cur_date=cur)
    base.read_xml(
        a.rif,
        rated_tournaments=os.path.join(wd, "data", "rated_tournaments"),
        unrated_tournaments=os.path.join(wd, "data", "unrated_tournaments"),
    )
    games = base.gen_games()
    base.set_w2(cfg["w2"])
    whr = Base(config={"w2": cfg["w2"], "virtual_games": 2})
    whr.create_games(games)
    whr.iterate_until_converge(verbose=False)
    base.set_ratings(whr.get_ordered_ratings())
    t1 = time.time()

    os.makedirs(a.out, exist_ok=True)
    n = 0
    with open(os.path.join(a.out, "whr-games.tsv"), "w", encoding="utf-8", newline="\n") as f:
        f.write("game\tday\tblack\twhite\trb\tsb\trw\tsw\n")
        for gid, g in base.games.items():
            day = base.date_to_day(base.tournaments[g["tournament"]]["end"])
            rb = base.get_player_rating_on_day(g["black"], day)
            rw = base.get_player_rating_on_day(g["white"], day)
            if not rb or not rw:
                continue
            f.write(
                "%s\t%d\t%s\t%s\t%.2f\t%.2f\t%.2f\t%.2f\n"
                % (gid, day, g["black"], g["white"], rb[0] + BIAS, rb[1], rw[0] + BIAS, rw[1])
            )
            n += 1

    players = {g["black"] for g in base.games.values()} | {g["white"] for g in base.games.values()}
    check = {
        "rif": os.path.basename(a.rif),
        "whr_renju": cfg,
        "seconds": round(t1 - t0, 1),
        "players": len(players),
        "games": len(base.games),
        "games_written": n,
    }
    if a.official:
        off = parse_official(a.official)
        asof = a.asof or off["date"] or base.date.strftime("%Y-%m-%d")
        latest = base.get_ratings_on_day(base.date_to_day(asof))
        same_r = same_u = 0
        worst = []
        missing = []
        for pid, (r, u, name) in off["rows"].items():
            if pid not in latest:
                missing.append(pid)
                continue
            mr, mu = latest[pid]
            dr = round(mr + BIAS) - r
            du = round(mu) - u
            same_r += dr == 0
            same_u += du == 0
            worst.append((abs(dr) + abs(du), pid, name, r, round(mr + BIAS), u, round(mu)))
        worst.sort(reverse=True)
        top = sorted(off["rows"].items(), key=lambda kv: -kv[1][0])[:100]
        top_same = sum(
            1 for pid, (r, u, _) in top if pid in latest and round(latest[pid][0] + BIAS) == r
        )
        check["official"] = {
            "asof": asof,
            "players": off["players"],
            "games": off["games"],
            "active_rows": len(off["rows"]),
            "rating_equal": same_r,
            "pm_equal": same_u,
            "top100_rating_equal": top_same,
            "missing": missing[:20],
            "worst": [
                {"id": w[1], "name": w[2], "official": [w[3], w[5]], "ours": [w[4], w[6]]}
                for w in worst[:10]
                if w[0] > 0
            ],
        }
    with open(os.path.join(a.out, "whr-check.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(check, f, ensure_ascii=False, indent=2)
    o = check.get("official", {})
    print(
        "WHR %.0fs · 선수 %d · 대국 %d (공식 %s · %s) · 활동 표 %s명 중 레이팅 일치 %s · ± 일치 %s · 상위 100 일치 %s"
        % (
            check["seconds"],
            check["players"],
            check["games"],
            o.get("players"),
            o.get("games"),
            o.get("active_rows"),
            o.get("rating_equal"),
            o.get("pm_equal"),
            o.get("top100_rating_equal"),
        )
    )


if __name__ == "__main__":
    main()
