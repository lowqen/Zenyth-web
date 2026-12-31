# 도구 버전표

CI 의 도구는 모두 **판으로 고정**하고, 새 판은 PR 로만 들어온다. "항상 최신" 으로 두지 않는 이유는 스크린샷 골든 ·
엔진 결과 대조가 도구가 바뀌면 실패하거나 의미를 잃기 때문이다. 원칙과 절차는 워크스페이스의
`docs/ci-toolchain-playbook.md`(lowqen/gomoku-dev), 참조 구현은 lowqen/Zenyth 다.

새 판을 알아채는 장치는 셋이다.

| 장치 | 보는 것 | 알리는 방법 |
|---|---|---|
| Dependabot (`.github/dependabot.yml`) | npm(pnpm 작업 공간: 루트 + desktop/) · cargo(`desktop/src-tauri`) · GitHub Actions | 매주 월요일 PR |
| 월간 점검 (`toolchain-watch.yml`, `.github/scripts/toolchain_watch.py`) | 아래 표에서 «월간 점검» 인 것 | 라벨 `toolchain` 이슈 하나 — 뒤처지면 열거나 고치고, 다 따라잡으면 닫는다 |
| 주간 카나리 (`latest-canary.yml`) | `ubuntu-latest` · `windows-latest` · 최신 Node · Rust stable 로 빌드 · 시험 | 실패하면 라벨 `canary` 이슈 |

## 버전표 (2026-12-04)

| 도구 | 판 | 고정 위치 | 감시 |
|---|---|---|---|
| Ubuntu 러너 | 26.04 | 워크플로 `runs-on: ubuntu-26.04` (engine-release 는 입력 기본값) | 월간 점검 · 카나리 |
| Windows 러너 (데스크톱 셸) | 2025 | `desktop.yml` `runs-on: windows-2025` | 월간 점검 · 카나리 |
| Node.js | 26 (LTS) | `setup-node` `node-version: "26"` (`.github/actions/setup`, desktop · engine 워크플로) | 월간 점검 · 카나리 |
| pnpm | 12.31.0 | `package.json` `packageManager` (pnpm/action-setup 이 읽는다) | 월간 점검 |
| Rust (데스크톱 셸) | 1.101.0 | `desktop/src-tauri/rust-toolchain.toml` | 월간 점검 · 카나리(stable) |
| emsdk (분석 엔진) | 7.0.1 | `engine-zdb.yml` 의 `EMSDK_VERSION` | 월간 점검 — **엔진을 올릴 때 같이만 올린다** |
| emsdk (봇 엔진) | 6.0.13 | `tools/build_engine_wasm.sh` · `engine-release.yml` · `engine-patch.yml` 의 `EMSDK_VERSION` | 없음 — 레이팅을 지키려고 묶어 둔다 |
| npm 패키지 (Vite · React · Tauri CLI · Playwright …) | 잠금 파일 | `pnpm-lock.yaml` (하나 — 작업 공간) | Dependabot |
| Rust 크레이트 (Tauri …) | 잠금 파일 | `desktop/src-tauri/Cargo.lock` | Dependabot |
| GitHub Actions | 커밋 SHA | 워크플로 `uses:` | Dependabot |
| 동봉 네이티브 Rapfi (데스크톱) | `RAPFI_NATIVE_TAG` | `desktop.yml` | `upstream-watch.yml` (매주) |
| 분석 엔진 upstream · 가중치 | `RAPFI_COMMIT` · `NETWORKS_COMMIT` | `engine-zdb.yml` · `tools/build_engine_wasm.sh` | `upstream-watch.yml` (매주) |

- **스크린샷 골든**은 러너 이미지의 글꼴 래스터에 묶여 있다. Ubuntu 러너를 올리면 `screenshots.yml` 이 실패할 수 있고, 그때는
  record 모드로 다시 찍어 사람이 확인한 뒤 골든을 바꾼다.
- **emsdk** 를 올리면 배포 `.wasm` 의 바이트가 바뀐다. `engine-release.yml` 로 새 엔진 릴리스를 내고 BENCH 해시 · 기준선을
  확인하는 PR 로 한다(사용자 병합).

## 올리는 절차

1. 도구 하나당 PR 하나. 월간 점검 이슈의 표가 무엇이 뒤처졌는지 말한다.
2. 위 표의 고정 위치를 고치고 이 표의 판도 같이 고친다.
3. PR 의 CI(web · screenshots · desktop)가 통과하면 병합한다.
4. pnpm 메이저를 올릴 때는 로컬에서 `pnpm install` 로 잠금 파일을 다시 쓰고, 설정이 `pnpm-workspace.yaml` 로 옮겨 갔는지
   (pnpm 10+ 는 `package.json` 의 `pnpm` 칸을 읽지 않는다) · 설치 스크립트 허용(`allowBuilds`)을 확인한다.
