# 4단계 final-fix 검증(docs/봇-대국-설계.md §8 «4단계» · docs/봇-전수조사-2026-12-14.md §5). fleet.sh 의 job 이다.
#   ZONES=... scripts/arena/gcp/fleet.sh up fix <bucket> "$(cat scripts/arena/gcp/fix-job.sh)"
# 재조사(survey)의 대국 · 300만 노드 채점은 그대로 쓰고, 바뀐 것만 새로 둔다.
#   1. 대국(배포 WASM, 수 기록): final-fix(새 봇 × final 앵커 셋, 80쌍) · fix-free · fix-t10(새 단계 이름 · 바뀐 5수)
#   2. 적응형 연속 판(바뀐 옮김 규칙)
#   3. 300만 노드 채점: final-fix-score(L 밖 새 봇의 대진마다 앞 15쌍)
set -e
export PATH=/usr/local/bin:$PATH
N=$(nproc)
T=./node_modules/.bin/tsx
for p in final-fix fix-free fix-t10; do
  $T scripts/arena/run.ts --plan "$p" --part "$PART/$PARTS" --engines "$N" --out "$OUT/games/$p" --trace >> "$OUT/games.log" 2>&1
done
$T scripts/arena/adaptive-sim.ts --part "$PART/$PARTS" --engines "$N" --out "$OUT/adaptive" >> "$OUT/adaptive.log" 2>&1
$T scripts/arena/run.ts --plan final-fix-score --part "$PART/$PARTS" --engines "$N" --out "$OUT/score/final-fix-score" \
  --games-from "$OUT/games" --score work/score-engine/pbrain-rapfi --score-nodes 3000000 >> "$OUT/score.log" 2>&1
