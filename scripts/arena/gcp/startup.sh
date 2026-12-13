#!/bin/bash
# 4단계 아레나 VM 시작 스크립트(docs/봇-대국-설계.md §8 «4단계»). GCP 선점형 VM 이 켜질 때마다(선점 뒤 다시 켤 때도) 돈다.
# 메타데이터: commit(저장소 커밋) · bucket · prefix · job(저장소 루트에서 돌 bash, $PART $PARTS $OUT 를 쓴다) · part · parts.
# 결과(`$OUT`)는 2분마다 gs://$bucket/$prefix/part-$part 로 올리고, 일이 끝나면 DONE 을 남기고 VM 을 끈다.
# 끊긴 일은 같은 명령이 이어서 한다(아레나는 끝난 판을 건너뛴다). VM 의 서비스 계정에 그 버킷 쓰기 권한이 있어야 한다.
set -uo pipefail
exec > >(tee -a /var/log/arena.log) 2>&1
echo "== $(date -Is) 시작"
M() { curl -sf -H Metadata-Flavor:Google "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"; }
COMMIT=$(M commit) BUCKET=$(M bucket) PREFIX=$(M prefix) PART=$(M part) PARTS=$(M parts)
M job > /opt/job.sh
W=/opt/arena
REPO=$W/repo
# 일(prefix)마다 따로: 같은 VM 에 다른 일을 맡겨도 지난 일의 DONE · 결과가 섞이지 않게.
OUT=$W/out-$PREFIX
DEST="gs://$BUCKET/$PREFIX/part-$PART"
export PATH=/usr/local/bin:$PATH
export PART PARTS OUT HOME=${HOME:-/root}
mkdir -p "$W" "$OUT"

finish() {
  cp /var/log/arena.log "$OUT/vm.log"
  gcloud storage rsync -r "$OUT" "$DEST" -q
  echo "== $(date -Is) 끝: $(cat "$OUT/DONE" 2>/dev/null)"
  shutdown -h now
  exit 0
}

# 준비는 한 단계라도 실패하면 멈추고(로그를 올리고 끈다), 다 되어야 ready 를 남긴다.
setup() {
  set -ex
  apt-get update -q
  apt-get install -yq git curl xz-utils ca-certificates libatomic1
  if ! command -v node >/dev/null; then
    f=$(curl -fsSL https://nodejs.org/dist/latest-v26.x/SHASUMS256.txt | awk '/linux-x64.tar.xz$/{print $2}')
    curl -fsSL "https://nodejs.org/dist/latest-v26.x/$f" | tar xJ -C /usr/local --strip-components=1
  fi
  npm i -g pnpm@12.25.1 > /dev/null
  rm -rf "$REPO"
  git clone -q https://github.com/lowqen/Zenyth-web.git "$REPO"
  cd "$REPO"
  git checkout -q "$COMMIT"
  CI=1 pnpm install --frozen-lockfile --ignore-scripts > /dev/null
  rel=https://github.com/lowqen/Zenyth-web/releases/download
  curl -fsSL -o public/engine/rapfi.data "$rel/engine-1387d113-a6/rapfi.data"
  mkdir -p work/score-engine
  cd work/score-engine
  flags="$(grep -m1 '^flags' /proc/cpuinfo)"
  isa=avx2
  if grep -qw avx512_vnni <<< "$flags" && grep -qw avx512bw <<< "$flags"; then isa=avx512vnni; fi
  for a in "pbrain-rapfi-linux-$isa" b1h-weights.tar.gz SHA256SUMS; do curl -fsSL -o "$a" "$rel/b1h-engine-3/$a"; done
  sha256sum --check --ignore-missing SHA256SUMS
  tar xzf b1h-weights.tar.gz
  mv "pbrain-rapfi-linux-$isa" pbrain-rapfi
  chmod +x pbrain-rapfi
  echo "채점 엔진 $isa · $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2)"
  touch "$W/ready-$COMMIT"
}
# `! (setup)` · `if (setup)` 처럼 결과를 검사하는 자리에서는 set -e 가 꺼진다 — 따로 부르고 $? 를 본다.
if [ ! -f "$W/ready-$COMMIT" ]; then
  (setup)
  if [ $? -ne 0 ]; then
    echo "setup-failed $(date -Is)" > "$OUT/DONE"
    finish
  fi
fi

cd "$REPO"
gcloud storage rsync -r "$DEST" "$OUT" -q 2> /dev/null || true
( while sleep 120; do gcloud storage rsync -r "$OUT" "$DEST" -q; done ) &
SYNC=$!
# 지난 실행이 실패로 끝났으면(0 이 아니면) 다시 한다.
if ! grep -q "^0 " "$OUT/DONE" 2> /dev/null; then
  rm -f "$OUT/DONE"
  bash /opt/job.sh
  echo "$? $(date -Is)" > "$OUT/DONE"
fi
kill $SYNC
finish
