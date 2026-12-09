#!/usr/bin/env bash
# =====================================================================
# B1h 서버 실행 — vast-b1h.ps1 up 이 묶음을 올리고 GO 를 만든 뒤 띄운다.
#   1. CPU 에 맞는 엔진(avx512vnni → avx2 → sse)을 GitHub 릴리스에서 받아 SHA256 대조
#   2. ISA 동치 검사(CI 의 sse 기준 답과 64국면이 같아야 함, 다르면 다음 빌드로) · 이력 탐침
#   3. 채점(b1h-run.mjs) — 2분마다 상태, 15분마다 결과를 R2 로
#   4. 끝나면 마지막 업로드, FINISHED(종료 코드) · UPLOADED → watchdog 이 인스턴스를 지운다
# =====================================================================
set -uo pipefail
B=/root/b1h
P="$B/pkg"
# shellcheck disable=SC1091
. "$B/conf.env"
log() { echo "[$(date -u +%H:%M:%S)] $*" | tee -a "$B/go.log"; }
fail() {
  log "실패: $*"
  bash "$P/server/upload.sh" final >> "$B/go.log" 2>&1
  echo 1 > "$B/FINISHED"
  exit 1
}

flags="$(grep -m1 '^flags' /proc/cpuinfo)"
has() { for f in "$@"; do echo " $flags " | grep -q " $f " || return 1; done; }
CANDS=""
has avx512f avx512bw avx512vl avx512_vnni && CANDS="$CANDS avx512vnni"
has avx2 bmi2 && CANDS="$CANDS avx2"
CANDS="$CANDS sse"
log "CPU: $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs) · nproc $(nproc) · 후보 ISA:$CANDS · node $(node -v)"

E="$B/engine"
mkdir -p "$E"
base="https://github.com/$REPO/releases/download/$TAG"
curl -fsSL --retry 5 -o "$E/SHA256SUMS" "$base/SHA256SUMS" || fail "릴리스 $TAG 의 SHA256SUMS 를 못 받음"
for f in b1h-weights.tar.gz isa-golden.json; do curl -fsSL --retry 5 -o "$E/$f" "$base/$f" || fail "$f 못 받음"; done
ISA=""
for isa in $CANDS; do
  exe="pbrain-rapfi-linux-$isa"
  curl -fsSL --retry 5 -o "$E/$exe" "$base/$exe" || fail "$exe 못 받음"
  (cd "$E" && grep -E " ($exe|b1h-weights.tar.gz|isa-golden.json)\$" SHA256SUMS | sha256sum -c --quiet -) \
    || fail "SHA256 불일치($exe)"
  tar -xzf "$E/b1h-weights.tar.gz" -C "$E"
  chmod +x "$E/$exe"
  if node "$P/b1h-isa.mjs" --engine "$E/$exe" --compare "$E/isa-golden.json" \
    --openings "$P/openings-balanced.json" --out "$B/isa-$isa.json" 2>&1 | tee -a "$B/go.log"; then
    ISA="$isa"
    break
  fi
  log "$isa 빌드가 기준 답과 달라 다음 빌드로"
done
[ -n "$ISA" ] || fail "ISA 동치 검사를 통과한 빌드가 없음"
EXE="$E/pbrain-rapfi-linux-$ISA"
node "$P/b1h-probe.mjs" "$EXE" --cwd "$E" --nodes 3000,20000 > "$B/probe.txt" 2>&1
tee -a "$B/go.log" < "$B/probe.txt" > /dev/null
grep -q "판정: 이력 무관" "$B/probe.txt" || fail "이력 탐침: 이력 의존"
log "엔진 $ISA 확정 · $(sha256sum "$EXE" | cut -c1-16)"

# 옛 배포판(0.43.01) — 대조 표본. 같은 ISA 이름(sse · avx2 · avx512vnni)이 있다.
O="$B/old"
mkdir -p "$O"
cp "$P/old/pbrain-rapfi-linux-clang-$ISA" "$P/old/config.toml" "$P/old/"*.bin* "$O/" || fail "옛 엔진 파일 없음"
chmod +x "$O/pbrain-rapfi-linux-clang-$ISA"
# 옛 엔진도 채점 전에 한 번 띄워 본다 — 표본 국면에서 죽으면 그 판 전체가 실패로 남는다.
node "$P/b1h-probe.mjs" "$O/pbrain-rapfi-linux-clang-$ISA" --cwd "$O" --nodes 3000 > "$B/probe-old.txt" 2>&1
tee -a "$B/go.log" < "$B/probe-old.txt" > /dev/null
grep -q "판정:" "$B/probe-old.txt" || fail "옛 엔진(0.43.01)이 돌지 않음"

RIF="/dev/shm/b1h/renjunet.rif"
[ -f "$RIF" ] || RIF="$P/renjunet.rif"
NOW="$(date +%s)"
SPENT="$(awk -v n="$NOW" -v c="$CREATED" -v d="$DPH" 'BEGIN{printf "%.3f", (n-c)/3600*d}')"
mkdir -p "$B/out"
(
  i=0
  while sleep 120; do
    i=$((i + 1))
    if [ $((i % 8)) -eq 0 ]; then bash "$P/server/upload.sh" ckpt >> "$B/go.log" 2>&1; else bash "$P/server/upload.sh" status > /dev/null 2>&1; fi
  done
) &
CK=$!
log "채점 시작 · 파트 $PART/$PARTS · 마감 $(date -u -d "@$((B1H_DEADLINE - 900))" +%H:%M)Z · 지금까지 \$$SPENT"
node "$P/b1h-run.mjs" --rif "$RIF" --plan "$P/plan.json" --engine "$EXE" \
  --old-engine "$O/pbrain-rapfi-linux-clang-$ISA" --out "$B/out" --part "$PART/$PARTS" ${WEIGHTS:+--weights "$WEIGHTS"} \
  ${CHUNKS_FILE:+--chunks-file "$B/$CHUNKS_FILE"} \
  --deadline "$((B1H_DEADLINE - 900))" --dph "$DPH" --spent-usd "$SPENT" --status-sec 30 2>&1 | tee -a "$B/go.log"
code="${PIPESTATUS[0]}"
kill "$CK" 2> /dev/null
log "채점 종료 코드 $code — 마지막 업로드"
if bash "$P/server/upload.sh" final >> "$B/go.log" 2>&1; then touch "$B/UPLOADED"; fi
echo "$code" > "$B/FINISHED"
