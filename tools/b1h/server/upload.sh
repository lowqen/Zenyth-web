#!/usr/bin/env bash
# B1h 체크포인트 — 결과(out/)를 R2 의 서명 URL 로 올린다. 서버에는 R2 키가 없다(PC 가 7일짜리 PUT URL 만 넘긴다).
#   upload.sh status   상태 · 로그만(2분마다)
#   upload.sh ckpt     결과 묶음까지(15분마다)
#   upload.sh final    결과 묶음 · 상태 · 로그(끝날 때)
# 올리는 것은 판 id · 수 번호 · 엔진 값뿐인 파생 결과다(원본 기보는 올리지 않는다).
set -u
B=/root/b1h
# shellcheck disable=SC1091
. "$B/conf.env"
put() { curl -fsS -m 600 --retry 3 --retry-delay 5 -T "$1" "$2" > /dev/null; }
[ -f "$B/out/status.json" ] && put "$B/out/status.json" "$STATUS_PUT"
cat "$B"/watchdog.log "$B"/go.log 2> /dev/null | tail -c 2000000 > "$B/log-upload.txt"
put "$B/log-upload.txt" "$LOG_PUT"
case "${1:-status}" in
  ckpt | final)
    tar -C "$B" -czf "$B/ckpt.tmp.tar.gz" out && mv -f "$B/ckpt.tmp.tar.gz" "$B/ckpt.tar.gz"
    put "$B/ckpt.tar.gz" "$OUT_PUT" && echo "[$(date -u +%H:%M:%S)] 업로드 $1 $(du -h "$B/ckpt.tar.gz" | cut -f1)"
    ;;
esac
