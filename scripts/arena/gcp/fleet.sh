#!/bin/bash
# 4단계 아레나를 GCP 선점형 VM 여러 대로 나눠 돌린다(docs/봇-대국-설계.md §8 «4단계»). gcloud 의 기본 프로젝트를 쓴다.
#
#   scripts/arena/gcp/fleet.sh up <이름> <bucket> "<job>"     VM 을 띄워 job 을 몫마다 돌린다(커밋은 지금 HEAD, push 돼 있어야 한다)
#   scripts/arena/gcp/fleet.sh status <이름>                   VM 상태 · 끝난 몫
#   scripts/arena/gcp/fleet.sh resume <이름>                   선점돼 멈춘 VM 을 다시 켠다
#   scripts/arena/gcp/fleet.sh pull <이름> <bucket> <폴더>      결과를 내려받는다
#   scripts/arena/gcp/fleet.sh down <이름>                     VM 을 지운다
#
# 자리(ZONES)는 vCPU 한도에 맞췄다: us-central1 에 두 대, 아시아 두 리전에 한 대씩(N2 Ice Lake 96 vCPU). 환경 변수
# ZONES(빈칸으로 나눔)로 바꾼다. 한도는 리전마다 N2 200 · 전체 512 vCPU 예요(2026-12-14 확인).
set -euo pipefail
cmd=$1 name=$2
here=$(cd "$(dirname "$0")" && pwd)
# 윈도 Git Bash 의 gcloud 는 /tmp · /c 꼴 경로를 못 읽는다.
win() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
read -r -a ZONES <<< "${ZONES:-us-central1-a us-central1-b asia-northeast3-a asia-northeast1-b}"
TYPE=${TYPE:-n2-highcpu-96}
vm() { echo "$name-$1"; }
case $cmd in
  up)
    bucket=$3 commit=$(git rev-parse HEAD) parts=${#ZONES[@]}
    jobf=$(mktemp) && printf "%s\n" "$4" > "$jobf"
    for i in "${!ZONES[@]}"; do
      gcloud compute instances create "$(vm "$i")" --zone "${ZONES[$i]}" --machine-type "$TYPE" \
        --min-cpu-platform "Intel Ice Lake" --provisioning-model SPOT --instance-termination-action STOP \
        --image-family debian-12 --image-project debian-cloud --boot-disk-size 30GB --scopes storage-rw \
        --metadata-from-file startup-script="$(win "$here/startup.sh")",job="$(win "$jobf")" \
        --metadata "commit=$commit,bucket=$bucket,prefix=$name,part=$i,parts=$parts" -q &
    done
    wait ;;
  status)
    gcloud compute instances list --filter "name~^$name-" --format "table(name,zone.basename(),status)" ;;
  resume)
    for i in "${!ZONES[@]}"; do
      s=$(gcloud compute instances describe "$(vm "$i")" --zone "${ZONES[$i]}" --format 'value(status)' 2>/dev/null || true)
      [ "$s" = TERMINATED ] && gcloud compute instances start "$(vm "$i")" --zone "${ZONES[$i]}" -q --async || true
    done ;;
  pull)
    mkdir -p "$4" && gcloud storage rsync -r "gs://$3/$name" "$4" -q ;;
  down)
    for i in "${!ZONES[@]}"; do
      gcloud compute instances delete "$(vm "$i")" --zone "${ZONES[$i]}" -q &
    done
    wait ;;
  *) echo "모르는 명령: $cmd"; exit 1 ;;
esac
