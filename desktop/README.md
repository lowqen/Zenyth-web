# Zenyth Desktop

Zenyth Web(렌주 분석 워크벤치, 이 저장소의 루트)을 Windows 데스크톱 앱으로 감싼 **Tauri 셸**이다.
화면은 웹과 한 벌이고, 데스크톱이 더하는 것은 셸 쪽 기능이다.

- 공식 Rapfi 네이티브 엔진 동봉 — CPU 에 맞는 빌드(AVX-512 VNNI · AVX-512 · AVX-VNNI · AVX2 · SSE)를 자동으로 고른다
- 원격 엔진(TCP), 파일 연결(기보 형식), 단일 인스턴스, 창 상태 기억, 커스텀 타이틀바
- 자동 업데이트(서명 검증) · 포터블판

2026-11-14 ~ 11-30 에는 lowqen/Zenyth-desktop 에 따로 있었고, 이력째 이 `desktop/` 으로 돌아왔다
(`docs/engineering-notes.md` §12 · §14).

## 구조

```
desktop/src-tauri/  셸(Rust) — main.rs(창 · 파일 연결 · 업데이트) · engine.rs(네이티브 엔진 · 원격) · settings.rs
                    · library.rs(라이브러리 폴더 소스 — 원자적 쓰기 · 이름 바꾸기 · OS 휴지통)
desktop/tests/      셸 설정 ↔ 웹 원본 대조(헤더 · 기보 형식 · 엔진 빌드 id · 업데이트 주소 · 동봉 엔진 판)
src/ · public/      화면(루트) — 셸이 `pnpm build` 의 dist/ 를 싣는다(tauri.conf.json `frontendDist: ../../dist`)
```

**데스크톱 전용 화면 코드는 루트에 있다** — `src/app/desktop/`(타이틀바 · 셸 다리 · 업데이트),
`src/engine/`의 네이티브 엔진 전송 등. 웹에서 셸 밖이면 꺼지는 코드다. 셸 쪽 짝(명령 이름 · 엔진 빌드 id)이
어긋나지 않는지는 `desktop/tests/tauri-config.test.ts` 가 본다.

## 빌드

개발 기기에는 Rust · MSVC 를 깔지 않고 **CI(Windows 러너)가 빌드한다**(`.github/workflows/desktop.yml`).

- `desktop/` 이나 셸에 구워지는 화면 파일(`src/` · `public/` · 빌드 설정)이 바뀐 `main` 푸시 · PR — 빌드와 시험만,
  산출물은 Actions 아티팩트(14일). 문서 · 엔진 도구만 바뀐 푸시에서는 돌지 않는다
- 수동 실행(`workflow_dispatch`) — 고른 브랜치의 화면과 셸로
- `desktop-v<버전>` 태그 — 릴리스(설치판 · 서명 · 포터블)와 `desktop-latest` 의 `latest.json` 갱신

버전은 `desktop/src-tauri/tauri.conf.json` 과 `desktop/src-tauri/Cargo.toml` 을 함께 올린다(시험이 대조한다).
웹 · 데스크톱 분기 규칙과 브라우저 미리 보기(`?desktop`)는 `docs/engineering-notes.md` §13.

로컬에서 설정 대조만 돌리려면(저장소 루트에서):

```bash
pnpm install          # 루트와 desktop/ 을 함께(pnpm 작업 공간)
pnpm --dir desktop test
```

## 시크릿

| 이름 | 쓰임 |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | 자동 업데이트 서명 개인키(minisign). 공개키는 `tauri.conf.json` `plugins.updater.pubkey` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 그 암호 |

키가 없으면 빌드는 서명 없이 돌고(경고), 릴리스 잡은 멈춘다. **설치된 앱은 이 공개키로만 업데이트를 받으므로
키를 바꾸면 기존 설치는 자동 업데이트가 끊긴다.**

## 자동 업데이트

설치된 앱은 모두 이 저장소의 릴리스 `desktop-latest` 의 `latest.json` 을 읽는다(1.0.3 까지 여기서 냈고, Zenyth-desktop
에서는 릴리스를 낸 적이 없다). `desktop-latest` 와 `desktop-v1.0.3` 릴리스는 옛 설치가 남아 있는 동안 지우지 않는다.

## 라이선스

GPL-3.0-or-later(저장소 루트 `LICENSE`). 동봉 엔진 Rapfi 도 GPL-3.0-or-later 이고, 설치 폴더 `engine/SOURCE.txt` 가
대응 소스를 가리킨다. 가중치는 rapfi-networks 의 CC0 자료다.
