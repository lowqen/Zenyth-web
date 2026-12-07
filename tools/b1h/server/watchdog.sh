#!/usr/bin/env bash
# =====================================================================
# B1h 서버 감시 — 인스턴스가 켜질 때 onstart 가 띄운다(vast-b1h.ps1 이 이 파일을 onstart 에 그대로 싣는다).
# PC 가 꺼져도 과금이 쌓이지 않게 서버가 스스로 지운다(KataGomo vast/server/watchdog.sh 와 같은 생각).
#
#   GO 가 B1H_GO_MIN 분 안에 안 생김(업로드 실패)        → 삭제
#   마감 B1H_DEADLINE(유닉스 초, 예산에서 계산)에 닿음    → 마지막 업로드 뒤 삭제
#   FINISHED=0 이고 마지막 업로드 끝(UPLOADED)           → 삭제(AUTO_DESTROY=1 일 때)
#   FINISHED≠0(실패)                                    → 15분 뒤 삭제(로그는 R2 에 먼저 올림)
# =====================================================================
set -u
B=/root/b1h
mkdir -p "$B"
pull_env() {
  local v val
  for v in "$@"; do
    if [ -z "${!v:-}" ]; then
      val="$(tr '\0' '\n' < /proc/1/environ 2> /dev/null | sed -n "s/^$v=//p" | head -1)"
      [ -n "$val" ] && export "$v=$val"
    fi
  done
}
pull_env CONTAINER_ID CONTAINER_API_KEY VAST_CONTAINERLABEL B1H_DEADLINE B1H_GO_MIN
log() { echo "[$(date -u +%H:%M:%S)] watchdog: $*" | tee -a "$B/watchdog.log"; }
instance_id() {
  local id="${CONTAINER_ID:-}"
  [ -n "$id" ] || id="$(printf '%s' "${VAST_CONTAINERLABEL:-}" | sed -n 's/^C\.\([0-9][0-9]*\)$/\1/p')"
  printf '%s' "$id"
}
# 로그 URL(LOG_PUT)은 업로드 뒤 conf.env 로 온다 — Vast 의 env 로는 & 가 든 URL 을 넘기지 않는다.
upload_logs() {
  [ -n "${LOG_PUT:-}" ] || return 0
  cat "$B"/watchdog.log "$B"/go.log 2> /dev/null | tail -c 2000000 > "$B/log-upload.txt"
  curl -fsS -m 60 --retry 2 -T "$B/log-upload.txt" "$LOG_PUT" > /dev/null 2>&1 || true
}
destroy_self() {
  local id key
  id="$(instance_id)"
  key="${CONTAINER_API_KEY:-}"
  log "삭제: $* (instance=$id)"
  # 원본 기보 · 중간 파일은 인스턴스와 함께 사라진다. 혹시 몰라 먼저 지운다.
  rm -rf /dev/shm/b1h "$B/pkg/renjunet.rif" 2> /dev/null
  upload_logs
  if [ -n "$id" ] && [ -n "$key" ]; then
    curl -fsS -m 20 -X DELETE -H "Authorization: Bearer $key" \
      "https://console.vast.ai/api/v0/instances/$id/" > /dev/null 2>&1 && {
      log "삭제 요청 완료"
      sleep 120
      exit 0
    }
    curl -fsS -m 20 -X PUT -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
      -d '{"state":"stopped"}' "https://console.vast.ai/api/v0/instances/$id/" > /dev/null 2>&1 \
      && log "정지 요청 완료"
  fi
  kill -TERM 1 2> /dev/null
  sleep 5
  kill -KILL -1 2> /dev/null
  exit 0
}

START="$(date +%s)"
GO_MIN="${B1H_GO_MIN:-40}"
log "시작 (마감 ${B1H_DEADLINE:-없음}, GO 대기 ${GO_MIN}분)"
while sleep 30; do
  NOW="$(date +%s)"
  AUTO_DESTROY=1
  # shellcheck disable=SC1091
  [ -r "$B/conf.env" ] && . "$B/conf.env"
  if [ ! -f "$B/GO" ] && [ $((NOW - START)) -ge $((GO_MIN * 60)) ]; then
    destroy_self "업로드(GO)가 ${GO_MIN}분 안에 없음"
  fi
  if [ -n "${B1H_DEADLINE:-}" ] && [ "$NOW" -ge "$B1H_DEADLINE" ]; then
    if [ ! -f "$B/FINISHED" ]; then
      log "마감 — 채점을 멈추고 마지막 업로드"
      pkill -TERM -f b1h-run.mjs 2> /dev/null
      sleep 90
      bash "$B/pkg/server/upload.sh" final >> "$B/watchdog.log" 2>&1 || true
    fi
    destroy_self "마감 시각"
  fi
  if [ -f "$B/FINISHED" ]; then
    code="$(cat "$B/FINISHED")"
    age=$((NOW - $(stat -c %Y "$B/FINISHED")))
    if [ "$code" != "0" ] && [ "$code" != "3" ] && [ "$age" -ge 900 ]; then destroy_self "실패($code) 뒤 15분"; fi
    if [ -f "$B/UPLOADED" ] && [ "$AUTO_DESTROY" = "1" ]; then destroy_self "끝(코드 $code) · 업로드 완료"; fi
  fi
done
