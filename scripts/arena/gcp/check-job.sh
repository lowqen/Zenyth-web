# 재조사 전 확인 표본(docs/봇-전수조사-2026-12-14.md §5 B): 맞춘 정책으로 이웃 단계 · 명단 봇 10쌍씩 두고 모두 채점한다.
#   ZONES=... scripts/arena/gcp/fleet.sh up check <bucket> "$(cat scripts/arena/gcp/check-job.sh)"
set -e
export PATH=/usr/local/bin:$PATH
N=$(nproc)
T=./node_modules/.bin/tsx
$T scripts/arena/run.ts --plan check --part "$PART/$PARTS" --engines "$N" --out "$OUT/games" --trace >> "$OUT/games.log" 2>&1
$T scripts/arena/run.ts --plan check --part "$PART/$PARTS" --engines "$N" --out "$OUT/score" \
  --games-from "$OUT/games" --score work/score-engine/pbrain-rapfi --score-nodes 3000000 >> "$OUT/score.log" 2>&1
