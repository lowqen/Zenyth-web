#!/usr/bin/env bash
# =====================================================================
# B1h GCP 부팅 스크립트 — gcp-b1h.ps1 이 VM 메타데이터 startup-script 로 싣는다. 부팅할 때마다 돈다.
#   1. node 가 없으면 받는다(nodejs.org 의 최신 v24, SHA256 대조)
#   2. 메타데이터의 watchdog.sh 를 띄운다(마감 · 끝 · 업로드 실패 때 VM 을 지운다)
#   3. Spot 회수로 꺼졌다 다시 켜진 경우(GO 있음 · FINISHED 없음) 채점을 이어 돌린다.
#      디스크는 회수 때도 남으므로(종료 동작 STOP) 결과 out/ 와 묶음 pkg/ 가 그대로 있다.
# 처음 부팅에서는 PC 가 SSH 로 묶음을 올린 뒤 start.sh 로 시작한다.
# =====================================================================
set -u
B=/root/b1h
mkdir -p "$B"
MD=http://metadata.google.internal/computeMetadata/v1/instance/attributes
md() { curl -fsS -m 10 -H "Metadata-Flavor: Google" "$MD/$1"; }
log() { echo "[$(date -u +%H:%M:%S)] boot: $*" | tee -a "$B/go.log"; }

if [ ! -x /opt/node/bin/node ]; then
  for i in 1 2 3 4 5; do
    sums="$(curl -fsSL -m 60 https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt)" && break
    sleep 10
  done
  nv="$(printf '%s\n' "$sums" | grep -o 'node-v[0-9.]*-linux-x64.tar.xz' | head -1)"
  curl -fsSL -m 300 --retry 5 -o /tmp/node.tar.xz "https://nodejs.org/dist/latest-v24.x/$nv"
  (cd /tmp && printf '%s\n' "$sums" | grep " $nv\$" | sed "s| $nv\$| node.tar.xz|" | sha256sum -c --quiet -) || {
    log "node SHA256 불일치"
    exit 1
  }
  rm -rf /opt/node && mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1
  rm -f /tmp/node.tar.xz
fi
export PATH="/opt/node/bin:$PATH"
# 옛 배포판(0.43.01, clang 빌드)은 libatomic.so.1 이 있어야 켜진다. Ubuntu 기본 이미지에는 없다(2026-12-08 소형 시험).
if ! ldconfig -p | grep -q 'libatomic.so.1'; then
  export DEBIAN_FRONTEND=noninteractive
  for i in 1 2 3; do
    apt-get -o DPkg::Lock::Timeout=180 install -y -q libatomic1 > /dev/null 2>&1 && break
    apt-get -o DPkg::Lock::Timeout=180 update -q > /dev/null 2>&1
  done
  ldconfig -p | grep -q 'libatomic.so.1' || log "libatomic1 설치 실패"
fi

md b1h-watchdog > "$B/watchdog.sh"
B1H_DEADLINE="$(md b1h-deadline)"
B1H_GO_MIN="$(md b1h-go-min)"
export B1H_DEADLINE B1H_GO_MIN
pgrep -f "$B/watchdog.sh" > /dev/null || nohup bash "$B/watchdog.sh" > /dev/null 2>&1 &

cat > "$B/start.sh" << 'EOF'
#!/usr/bin/env bash
export PATH="/opt/node/bin:$PATH"
cd /root/b1h || exit 1
nohup bash /root/b1h/pkg/server/go.sh > /dev/null 2>&1 &
echo started
EOF
chmod +x "$B/start.sh"
log "부팅 · node $(node -v) · nproc $(nproc)"

if [ -f "$B/GO" ] && [ ! -f "$B/FINISHED" ] && [ ! -f "$B/DESTROYING" ]; then
  log "다시 켜짐(Spot 회수 뒤) — 끝난 판은 건너뛰고 이어 돌림"
  bash "$B/start.sh" > /dev/null
fi
