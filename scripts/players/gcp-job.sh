# 옮겨 적은 대회 기보 채점 GCP 일(scripts/players/score-games.ts). 입력은 이름을 뺀 수순만 버킷에 둔다.
#   gcloud storage cp work/am15/moves.jsonl gs://<bucket>/am15-in/moves.jsonl
#   ZONES=asia-northeast3-a scripts/arena/gcp/fleet.sh up am15 <bucket> "$(cat scripts/players/gcp-job.sh)"
set -e
export PATH=/usr/local/bin:$PATH
B=$(curl -sf -H Metadata-Flavor:Google http://metadata.google.internal/computeMetadata/v1/instance/attributes/bucket)
P=$(curl -sf -H Metadata-Flavor:Google http://metadata.google.internal/computeMetadata/v1/instance/attributes/prefix)
mkdir -p work/players
gcloud storage cp "gs://$B/$P-in/moves.jsonl" work/players/moves.jsonl -q
./node_modules/.bin/tsx scripts/players/score-games.ts --in work/players/moves.jsonl \
  --engine work/score-engine/pbrain-rapfi --engines "$(nproc)" --out "$OUT" >> "$OUT/score.log" 2>&1
