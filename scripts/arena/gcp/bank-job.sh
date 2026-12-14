# 맞춤 국면 묶음(docs/봇-전수조사-2026-12-14.md §3 B): 전수 조사 판(버킷의 deep)에서 국면을 골라 노드 단계마다 봇 후보를
# 얻어 300만 노드로 채점하고(policy-score), 후보마다 두고 다시 읽은 값을 모은다(policy-confirm). fleet.sh 의 job 이다.
#   ZONES=... scripts/arena/gcp/fleet.sh up bank <bucket> "$(cat scripts/arena/gcp/bank-job.sh)"
set -e
export PATH=/usr/local/bin:$PATH
N=$(nproc)
B=$(curl -sf -H Metadata-Flavor:Google http://metadata.google.internal/computeMetadata/v1/instance/attributes/bucket)
mkdir -p work/deep-in
gcloud storage rsync -r "gs://$B/deep" work/deep-in -q -x '.*adaptive.*|.*\.log$|.*trace-.*'
LEVELS=1585x8,2114x8,2819x8,3759x8,5012x8,6684x8,8913x8,11886x8,15850x8,21136x8,28186x6,37586x6,50000x6,1585x16,50000x4,50000x3,50000x2
./node_modules/.bin/tsx scripts/arena/policy-score.ts --in work/deep-in --part "$PART/$PARTS" --engines "$N" \
  --out "$OUT/policy" --levels "$LEVELS" --keep 0.6,0.4,0.3 --keep-losing \
  --score work/score-engine/pbrain-rapfi >> "$OUT/policy.log" 2>&1
./node_modules/.bin/tsx scripts/arena/policy-confirm.ts --games work/deep-in --policy "$OUT/policy" \
  --nodes 4000,8000,12000 --part "$PART/$PARTS" --engines "$N" --out "$OUT/confirm" >> "$OUT/confirm.log" 2>&1
