# 재조사 = 4단계 최종 아레나(docs/봇-전수조사-2026-12-14.md §5 «재조사 = 최종 아레나»). fleet.sh 의 job 이다.
#   ZONES=... scripts/arena/gcp/fleet.sh up survey <bucket> "$(cat scripts/arena/gcp/survey-job.sh)"
# 몫마다 같은 판 번호(pairOf)를 맡아, 채점 몫(final-score · final-profile)은 이 VM 이 둔 판에서 바로 고른다.
#   1. 대국(배포 WASM, 수 기록): final(P1) · final-free · final-swap · final-t10(P4)
#   2. 적응형 연속 판
#   3. 300만 노드 채점: final-score(P2 · P3 의 봇 국면) → final-profile(명단 · 자유 렌주 · 타라구치-10 사람 닮음)
set -e
export PATH=/usr/local/bin:$PATH
N=$(nproc)
T=./node_modules/.bin/tsx
for p in final final-free final-swap final-t10; do
  $T scripts/arena/run.ts --plan "$p" --part "$PART/$PARTS" --engines "$N" --out "$OUT/games/$p" --trace >> "$OUT/games.log" 2>&1
done
$T scripts/arena/adaptive-sim.ts --part "$PART/$PARTS" --engines "$N" --out "$OUT/adaptive" >> "$OUT/adaptive.log" 2>&1
for p in final-score final-profile; do
  $T scripts/arena/run.ts --plan "$p" --part "$PART/$PARTS" --engines "$N" --out "$OUT/score/$p" \
    --games-from "$OUT/games" --score work/score-engine/pbrain-rapfi --score-nodes 3000000 >> "$OUT/score.log" 2>&1
done
