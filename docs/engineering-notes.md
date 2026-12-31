# 개발 기록 — 결정과 측정

2026-11 까지의 계획서 · 결과 보고서 열 개(W0 · W0c 스파이크, 엔진 최적화 마스터플랜, gomocalc 탑재 비교 · 대국 분석,
보안 강화, 오프닝 협상, 공식 커리큘럼 설계, 디자인 토큰 대조, 앱 디자인 정렬)를 압축한 것이다. 남긴 것은 **코드 주석이
근거로 가리키는 결정 · 측정 · 「하지 않은 것」 · 열린 일** 뿐이다. 단계별 진행 기록 · 원자료 표 · upstream 이슈 초안의
원문은 git 이력에 있다(`git log -- docs/`, 2026-11-02 정리 이전).

주석의 `§N ID` 는 이 문서의 절 번호와 그 절 안의 ID 다(예: `§2 A4` = 엔진 최적화 절의 A4). 계속 쓰는 문서는 따로 있다:
[`기능-안내.md`](기능-안내.md)(화면별 상세) · [`배포-cloudflare.md`](배포-cloudflare.md) · [`공식-정석-관리.md`](공식-정석-관리.md).

---

## §1. 엔진을 브라우저로 — W0 · W0c 스파이크 (2026-08-31 ~ 09-29)

기준 upstream `dhbloo/rapfi@3c94c2a9`, Networks `e32ad77a`, Emscripten 6.0.8.

| ID | 내용 | 결과 |
|---|---|---|
| W0-1 | stdin 왕복 | upstream `emscripten/preamble.js` 의 **펌프**(`sendCommand` → `gomocupLoopOnce`)를 쓴다 — 엔진이 stdin 에서 막히지 않아 단일 변형은 `Atomics.wait` 가 필요 없다. 기동 ~300ms, 메인 스레드 지연 0.5ms |
| W0-2 | Emscripten 빌드 | 변형은 **SIMD 둘**(`single` · `multi`) — `mix10nnue.cpp` 의 `static_assert` 가 스칼라 백엔드를 거부해 비SIMD 빌드가 없다. 지원 하한 Chrome/Edge 91 · Firefox 89 · Safari 16.4(보안 결정 뒤 97 · 102 · 16 — §4) |
| W0-3 | BENCH 해시가 폰과 다름 | **엔진의 답은 같다.** `benchmark.cpp` 가 `size_t nodes` 를 객체 표현 그대로 해시에 넣어 wasm32(4바이트)와 64비트(8바이트)의 스트림이 갈린다. 확정 실험 run 33469545091. 웹 BENCH 는 웹 전용 기준선(`spike/web-baseline.json`)으로 회귀만 막는다. upstream 이슈는 **미제출**(초안은 git 이력의 `docs/W0-결과.md` 부록) |
| W0-4 | `.data` 는 렌주 가중치만 | Cloudflare 파일당 25MB 상한 → 40.3MB 를 19.87MB 로(2026-09-03). BENCH 국면 10개 중 7개가 프리스타일 · 스탠다드라 폴백으로 돌아 노드 4,391,204 → 7,170,518, 해시가 바뀌었다(엔진이 아니라 준 가중치가 바뀐 것). 그래서 BENCH 는 렌주 회귀 신호로 약하다 — 배포 구성의 기능 게이트는 `scripts/engine-smoke.ts` |
| C1 | 멀티 변형이 도는가 | chromium · firefox · webkit 셋 다, **COOP/COEP 격리 아래에서만**(헤더 없으면 셋 다 무응답 — `public/_headers` 가 그래서 있다). 격리가 안 되면 앱은 단일 변형으로 물러선다. 멀티 빌드의 1 스레드는 단일과 잡음 안에서 같다 |
| C2 | 전용 워커에서 무응답이던 이유 | `importScripts` 로 읽힌 글루에게 `self.location` 은 호스트 워커라, pthread 가 글루 대신 호스트 워커를 띄웠다. 해법: 워커 머리에서 `self.name === "em-pthread"` 면 글루만 읽고 비킨다(`engine-worker.ts`) |
| C3 | 정지 | `YXSTOP` → 좌표 1~9ms, 탐색 명령이 호출자를 붙드는 시간 0ms(멀티). 단일은 탐색 동안 호스트를 통째로 붙든다(그래서 500ms 조각) |
| C4 | **입력 경합**(2026-09-29) | 엔진은 좌표를 찍은 뒤에도 탐색 스레드가 잠깐 stdin 을 읽는다 — 그 틈의 명령이 토막 나거나(`ERROR Unknown command: 2`) 사라지고, 사라진 것이 탐색 명령이면 영원히 조용하다. 대응: 좌표 뒤 첫 명령 전에 **ZSYNC 핸드셰이크**(`quiet()`, 2026-12-06. `INFO ZSYNC<n>` 의 «Unknown Info Parameter» 답이 와야 다음 명령. 버려지면 새 번호로 다시 보내고 가장 최근 번호의 답만 인정. 3초 답이 없으면 예전 50ms 고정 대기로 물러섬. 원인은 엔진이 좌표를 찍고 `thinking` 을 끄기 전에 받은 명령을 버리는 것, docs/봇-대국-설계.md §2), 탐색 중에는 `YXSTOP` 만, 5초 무응답 감시, 멀티가 `fatal` 이면 단일로 자동 복구(`recoverToSingle`). 하네스 `bench/sprt`(`zsync.mjs` · `pbrain-gate.mjs`)도 같은 핸드셰이크, 옛 `spike/w0c/probe.js` · `bench/gomocalc/lib.mjs` 는 50ms 그대로 |

**재지 못한 것.** 4 스레드 이상의 효과(잰 기계가 모두 2코어), 실제 Safari · iOS. 멀티 탐색은 `MESSAGE Speed` 없이 끝나기도
해 속도는 `TOTALNODES/TOTALTIME` 으로 잰다.

---

## §2. 엔진 최적화 — 마스터플랜 (1부 2026-09-30 ~ 10-04, 2부 10-04 ~ 10-27)

**배포 구성.** `engine-3c94c2a9-a4` = upstream `3c94c2a9` + **P2-2 + A1 + P4-1 + A3 + A4 + W8**, `wasm-opt -O4 --converge`(P2-6),
변형 4종(multi/single × simd128/relaxed — 2-a), 렌주 흑/백 가중치(`rapfi.data` 19,865,582B). 웹 BENCH 기준선 **bb7888cc ·
7,465,395 노드**. 패치 목록의 정본은 `engine-release.yml` 의 `RAPFI_PATCHES` 와 `public/engine/ENGINE_VERSION.txt`.

| 릴리스 | 더한 것 |
|---|---|
| `-mt` · `-rx` | 멀티스레드 변형 · relaxed SIMD 변형(패치 없음) |
| `-p2` | P2-2 · P2-6 (BENCH 2b7c7da9) |
| `-a1` · `-a1n` · `-a3` · `-w8` | A1(BENCH → bb7888cc) · P4-1 · A3 · W8(글루가 `FS` 를 내보냄, 탐색 불변) |
| **`-a4`** | A4(모든 변형) · Emscripten 6.0.13 — 2026-10-27 배포 |

### 세 질문의 답(1부)

- **질문 1 — 전술 수읽기 격차(1 스레드 +M43 누락).** 모델 · 가지치기 매개변수 · VCF 제한이 아니다(가중치 SHA · `parameter.h`
  diff 0줄). 갈림은 ply 2 방어 하나를 증명하는 **순서**이고, 방어를 고정하면 우리가 더 빨리 푼다. 2 스레드에서는 루트 필승이
  3.4배 빠르다. 체계적 약화의 증거 없음.
- **질문 2 — 핫패스.** NNUE 가 **77%**: `Accumulator::move` 32.6% · `starBlock<64,64>` 30.1% · `evaluatePolicy` 11.6% ·
  `Board::move` 4.9% · 정렬 4.3%. 간접 호출 · TT · 스택은 각 **0.3% 미만** — 손대도 안 움직인다(`profile-engine.yml`).
  wasm 고유 손실은 i8 내적(8명령 → relaxed 1명령) · `mulhi` 3명령 · prefetch 소실.
- **질문 3 — 멀티스레드.** 가장 큰 손실은 동기화가 아니라 **T1: 스레드 재구성 = 가중치 재적재** — `setNumThreads` 가 스레드를
  모두 부수며 평가기가 사라져 다음 탐색이 lz4 를 다시 푼다(1→2 851ms, 2→1 733ms). 노드마다의 원자 연산은 −1%(B1).

### 항목

| ID | 내용 | 상태 · 근거 |
|---|---|---|
| 2-a | relaxed SIMD 변형 | **채택** — +18~20%(B2), 결과 불변(§3 G0) |
| P1-1 | `thread_num` · `hash_size` 를 **예열 전에**(`bootCommands`) | **완료** — 첫 탐색 재적재 3줄 → 0줄 |
| P1-2 | 스레드 수 변경을 「적용」으로 확정 | **완료** — `planThreadChange` |
| P1-3 | 필승 국면 묶음 `mate-suite.json` 50 · 지표 「첫 필승 시간」 | **완료** — 하드 묶음 `mate-suite-hard.json` 40(32~60초 칸은 비었다) |
| P2-1 · P2-5 | codebook gather 파이프라이닝 · 출력 줄 단위화 | **불채택** — NPS 개선 없음 |
| P2-2 | 스레드 재구성 때 평가기 인계 | **채택** — 재적재 12 → 0줄. 게이트 `thread-reload-probe.mjs` |
| P2-3 · P2-4 | `alignas(64)` · TT 적중 쓰기 조건화 | **불채택**(S1, 물리 4코어) — 모든 효과 ±1% 안, 떼어 낼 폴스 셰어링이 거의 없었다 |
| P2-6 | `wasm-opt -O4 --converge`(2-i) | **채택** — single t1 +1.20% · +1.56%. 기능은 변형별로만 켠다 |
| P2-7 | 게으른 평가 여유 `margin_scale` | **불채택** — 싼 확인 관문 미달(네이티브) |
| P3-1 | 위협 수 축소 완화 | **불채택** — SPRT 782판 Elo −6.7(−21.8 ~ +8.4) |
| P3-3 | 정책 헤드 얕은 노드 생략 | **불채택** — SPRT H0 · Elo −19.4 |
| P3-4 | 2 스레드 깊이 분산 | **불채택** — 잡음 바닥 안 |
| P3-5 | WASM PGO | **불채택** — NPS 개선 없음(커밋은 `tools/archive/p3-5-wasm-pgo/` 에 패치로 보관 — 2026-11-14 브랜치 정리) |
| P4-1 | 주기 노드 카운터(출력 전용) | **채택** — 격리 멀티의 NODE 멈춤 해소 |
| M1 | cachegrind 결정적 비용 지표 | **완료** — 같은 빌드 Ir 차 2×10⁻⁹ |
| M3 | 500ms 속도-Elo 환산 | **완료** — 속도 2배 = **+105.7 Elo**(+82.1 ~ +130.4) → **+1% ≈ +1.5 Elo**. 환산 = Elo(2배) × ln(1+p)/ln 2 |
| A1 | dwconv `mulhi` → `q15mulr` | **채택** — WASM SPRT H1 **Elo +20.2**(+6.6 ~ +33.9). 네이티브는 속도 이득 0이라 −8.8 — 앱(NEON) 이식은 ARM 측정 전까지 보류 |
| A2 | codebook 행 재배치 · 순서 정렬 | **기각** — M1: codebook 미스가 추정 사이클의 ~0.3% |
| A3 | `starBlock` 가중치 재사용 배치(relaxed 만) | **채택** — 같은 트리 +8.67%(+7.86 ~ +9.48), 재현 +11.15% |
| A4 | 정책 결과 캐시(스레드별 2^12 표, 결과 불변) | **채택** — 재사용 가능 29.4% · Ir/노드 −2.68% · 순서 회전 하네스로 **+5.01% · +5.46%**(A/A −0.12 · +0.04%). 앱 K3 로도 탑재 |
| N0 | 가중치 갱신 | **갱신 없음** — 배포 가중치가 공개된 최신(rapfi-networks `e32ad77a`) |
| N1 · N1b | 소형 값 헤드 증류 | **기각** — 보류 승률 차 p99 28.5%p(관문 5%p), float 512 폭 상한도 22.5%p: 싼 근사가 없다. N2 · N3 은 그래서 보류 |
| 1-e · 기타 | MCTS 전환, TT 32비트화 · 가상 호출 제거 · 스택 조정 | **기각** |

**판정 규칙.**
1. **결과 불변 변경**: BENCH 해시 · 노드가 같아야 하고, 1차 관문은 M1(결정적 Ir). M1 이 개선을 보이면 CI NPS 는 「악화 아님」만
   본다(±3~4% 순서 효과 안의 개선을 두 번 연속 요구하지 않는다). 대조는 같은 러너 · 같은 툴체인에서 A/B 를 함께 빌드하고
   (`bench-gomocalc.yml` 의 `patches` · `base_patches`), 두 번째 실행은 순서를 뒤집는다. **BENCH 의 nps 는 판정에 쓰지 않는다**.
2. **트리를 바꾸는 변경**: 주 지표는 **SPRT 하나**(`sprt.yml` · `bench/sprt/runner.mjs`, 네이티브가 2~4배 빠르다), 그리고 mate
   suite 의 첫 필승 시간 중앙값이 나빠지지 않을 것(`mate-suite.yml`). 주 지표는 착수 전에 적는다.
3. **CPU 의존 변경**(relaxed 등)은 Intel · AMD 각각에서. **SMP 판정은 물리 코어 러너에서만**(SMT 2 논리 러너는 기록만).
4. 양자화를 바꾸는 변경은 네이티브 · WASM · NEON 을 한 패치로 — SPRT 의 트리와 배포의 트리가 같아야 한다.
5. 관문을 못 넘으면 다음 단계(SPRT)를 돌리지 않는다. 로컬 Celeron 수치는 결론에 쓰지 않는다(잡음 ±30%).

**지표.** 결과 불변(`node spike/node-bench.mjs`) · NPS(국면 5 × 10초, 예열 뒤 기하 평균, `bench/gomocalc/run.mjs`) · 핫패스 ·
첫 필승 시간(`mate-probe.mjs`) · 기동(가중치 캐시 ~57ms · 예열 ~0.9s) · 재적재 · relaxed 건전성(`spike/relaxed-equivalence.mjs`) ·
강도(SPRT).

**빌드.** `-O3 -ffp-contract=off -fexceptions -flto -msimd128 [-mrelaxed-simd] [-pthread -sPROXY_TO_PTHREAD]`, 링크 `--closure=1
-sALLOW_MEMORY_GROWTH -sSTACK_SIZE=2MB`(`tools/build_engine_wasm.sh` → upstream CMake). 쓰이는 wasm 기능은 simd · sign-ext ·
nontrapping-float-to-int · reference-types · bulk-memory-opt(+멀티 threads · bulk-memory, +relaxed-simd) — 기능을 하나씩 끄고 쟀다.

**열린 일.** `EMSDK_VERSION=latest` 고정(릴리스 재현성) · 2-g 정렬 부분 선택 · 3-g `PTHREAD_POOL_SIZE` · M4 물리 코어 SMP 기준선
(1·2·4 스레드) → S4 기본 스레드 정책(지금 「자동」 = 코어 − 1, 최대 4) · S2 VCT 증명 보조 스레드(60~180초 하드 묶음부터) ·
A3 일반 변형 배치판 · SPRT 러너의 「판 가득」(렌주라면 패스로 비김 — 결과는 같다) · upstream BENCH 해시 이슈(§1 W0-3).

---

## §3. gomocalc 대조 (2026-09-29 탑재 비교 · 10-06 ~ 07 대국)

대상: [dhbloo/gomoku-calculator](https://github.com/dhbloo/gomoku-calculator)(a742d450)와 그 배포본(Rapfi 0.43.01).
하네스 `bench/gomocalc/`(원자료 `results/*.json`) · `bench/sprt/`.

| ID | 내용 | 결과 |
|---|---|---|
| G0 | 탑재 방식 · 속도 | 같은 국면 · 가중치에서 **NPS 는 사실상 같다**(96.5K ↔ 98.5K). 깊은 공통 깊이 도달은 우리가 빠르다(직접 개시 −63% 등). relaxed 빌드는 NPS +23% · BENCH 시간 −23.5% 이면서 **해시 · 노드가 비트 단위로 같다**(x86 두 기계 — 구현 정의라 다른 CPU 는 미확인). 냉 탐색(JIT 승격 전)은 첫 탐색이 **10~26% 느리다** + 가중치 적재 0.4~0.9초 → 선적재 · 예열(`engine-worker.ts`). wasm 은 같은 트리에서 네이티브 SSE 의 43%(relaxed 56%). 내려받기는 우리가 가볍다(.data 19.9 ↔ 40.3MB) |
| G1 | 대국 — 1 스레드 · 수당 500ms · 균형 개시 60 | **Elo +100.2(95% +76.3 ~ +124.9)**, 606판 · 361판에서 H1(Intel 8488C, run 37477685626). 같은 ISA 대조는 **+3.7(−27.4 ~ +34.9)** — 차이는 거의 전부 relaxed 변형(과 그 위의 A3)의 속도다: 대국 중 NPS ×1.635 의 M3 환산 몫 +75.0. AMD 7B13 에서 **+77.2**, 2 스레드 멀티 relaxed 끼리 **+34.4**(NPS ×1.260 의 몫 +35.2 와 같다). 2,578판 고장 0 |
| G1-r | relaxed 몫의 CPU 의존 | 같은 런 짝: Intel 8488C(VNNI) 전체 **+57.0%** · 균형 개시 +77.0% ↔ AMD 7B13 +32.5% · +42.8%(`variant-speed.yml`) — VNNI 가설과 정합, 인과 확정은 VNNI 만 다른 CPU 쌍이 필요 |

**한계.** 4 스레드 · 긴 시간 제어는 재지 않았다. 대조의 해상도는 ±31 Elo 라 「소스 · 패치 몫은 0」이 아니라 「±31 안」. G0 의 CI
러너는 논리 2개라 스레드 확장 절대값은 물리 4코어 이상에서 다시. 판 가득은 러너가 비김으로 친다.

**재현.** `gh workflow run match-gomocalc.yml -f test_variant=single-simd128-relaxed -f games=800` → `node bench/sprt/match-report.mjs
--games games.jsonl --summary summary.json --json showcase/src/data/match-relaxed.json` — 쇼케이스(`showcase/`)가 같은 숫자를 쓴다.

---

## §4. 보안 (2026-10-10, Phase 0 ~ 2)

**결론 한 줄: «숨기기»에 쓸 노력을 «지키기»로.** GPL-3.0 공개 저장소 · 정적 호스팅 · 온라인 대국 없음이라 난독화 · 데이터
암호화 · 안티 디버깅은 공격 비용을 올리지 못한다. 지킬 것은 조작된 기보 · 링크를 통한 스크립트 주입으로 IndexedDB(특히
**기기 밖으로 나가면 안 되는 RenjuNet 팩**)가 새는 것, 클릭재킹, 의존성 · CI 를 통한 공급망 변조다.

| ID | 결함 → 처리 |
|---|---|
| F1 | 리포트 HTML 의 `</script>` 탈출(`report.ts` `json()`) → `<` · U+2028 · U+2029 이스케이프, 회귀 시험 2건 |
| F2 | 프로덕션 소스맵 공개 → `sourcemap: "hidden"`, 배포에서 빼고 CI 아티팩트(90일)로만 · 「소스맵 게이트」 |
| F3 | 배포가 잠금 파일 무시(`--no-frozen-lockfile`) → 모든 워크플로 `--frozen-lockfile` |
| F4 | `wrangler@3` 주 버전만 고정 → `wrangler@3.114.17` |
| F5 | 액션 태그 고정 → `uses:` 전부 커밋 SHA + Dependabot(npm · actions 주 1회) |
| F6 | 헤더 없음 → Phase 1 |

**Phase 1 — 헤더.** 원본은 `public/_headers` 하나(`scripts/headers.ts` 가 읽어 개발 서버 · 미리보기 · 스모크 서버가 같은 헤더):
CSP `script-src 'self' 'wasm-unsafe-eval'` · `style-src 'self'` · `connect-src 'self'` · `frame-ancestors 'none'` 등, CORP · XFO ·
nosniff · Referrer-Policy · Permissions-Policy · HSTS. **CSP 는 `/*` 한 규칙에만** — 워커는 자기 응답의 CSP 를 따르고 WASM 컴파일이
엔진 워커 안에서 일어난다. 인라인 테마 스크립트는 `theme-init.js` 로 뺐다. 감시: 스모크의 `watchBrowser`(`csp-watch.ts`)가 페이지 ·
워커의 위반 하나면 실패, `headers.test.ts` 가 정책을 못 박고, `deploy.yml` 이 실제 응답의 헤더를 본다.

**Phase 2 — 공급망.** CODEOWNERS(워크플로 · `_headers` · `public/joseki/`) · 규칙 «main 보호 — 코드 소유자 검토»(관리자 우회) ·
`pnpm audit --prod --audit-level high` 차단 · 배포 · CI 는 GitHub 호스트 러너.

**결정.** 데이터 은폐는 목표가 아니다(오프닝 표는 공개 자료). 브라우저 하한 Chrome/Edge 97 · Firefox 102 · Safari 16
(`'wasm-unsafe-eval'` 의 하한).

**배운 것.** CSP 위반은 앱이 아니라 하네스에서 났다 — Playwright 의 문자열 `waitForFunction` 은 폴링마다 `eval` 한다(함수로 준다),
`innerHTML` 의 `style=` 속성. **Report-Only 에서는 워커 안 WASM 위반이 콘솔에 남지 않는다** — 강제 단계의 스모크가 최종 관문.
react-router 7 은 탐색을 `startTransition` 으로 감싸 URL 이 먼저 바뀐다 — 스모크는 URL 이 아니라 화면 요소를 기다린다.

**하지 않은 것.** Phase 3(선택) 오프닝 표 바이너리 패킹(비밀이 아니라 크기 · 속도 목적) · Trusted Types. Phase 4 — 코드 난독화 ·
안티 디버깅 · 개발자 도구 감지는 비권장.

---

## §5. 오프닝 협상과 엔진 지원 (W4, 2026-09-03)

**Rapfi 는 `yxswap2step<n>` · `yxsoosorvstep<n>`(Yixin 의 명령)을 구현하지 않고, GUI 모드에서는 모르는 명령을 오류 없이 삼킨다.**
그래서 **스왑2 · Soosorv-8 은 목록에서 내렸다** — 남은 개시는 자유 렌주 · RIF 오프닝 · 첫 수 이후 교환(협상 명령이 필요 없다).
화면이 이유를 말한다. 프로토콜 층(직렬화 · `MESSAGE SWAP2/SOOSORV` 파싱과 시험)은 남겨 두었다 — 엔진이 바뀌면 그대로 쓴다.

- 앱(Zenyth)에서 물려받은 맹점이었다 — 시험이 `FakeEngine` 으로 답을 만들어 넣어, **진짜 엔진을 붙인 스모크에서야** 드러났다.
- **감시견은 엔진 무응답 일반으로**(`gameStore.ts` `armWatchdog`): 답이 없으면 `YXSTOP` · 기다림을 풀고 알린다. 착수는 자기 예산
  + 10초, 협상이 돌아올 때를 위한 15초 바닥. 없을 때는 스왑2 가 판을 통째로 잠갔다.
- 보이지 않는 물음 상자가 판을 잠그던 것(개시 pane 안에 있어 자유 렌주에서 안 그려짐)도 함께 고쳤다.

---

## §6. 공식 정석 커리큘럼 (2026-10-11)

초보자가 전문가가 정한 오프닝 커리큘럼을 **읽기 전용으로** 받아 살펴보고, **직접 맞히며** 학습한다. 서버 · 계정 · DB 없음.

- **권한.** 경계는 git 이다. 설정의 «관리자 도구»는 편집 UI 를 보이게 할 뿐 비밀이 아니다 — 누구나 켜도 JSON 을 내려받는 것까지.
  배포본을 바꾸려면 저장소 쓰기 권한이 필요하고 `public/joseki/` 는 CODEOWNERS 검토 대상이다. 운영 절차는
  [`공식-정석-관리.md`](공식-정석-관리.md).
- **데이터.** `public/joseki/curriculum.json`(`format: "rapfiweb-curriculum"`, `schema: 1`) — 코스(`id` · 두 언어 제목 · 수준 · 요약
  · 레슨) → 레슨(`id` 는 파일 전체에서 유일 — 진도의 열쇠, `quiz.side`, 뿌리) → 마디(`move` · 두 언어 마크다운 해설 · 평가 기호 ·
  `role: "trap" | "refute"` · 자식). **내 정석 트리와 같은 모양**이라 그리기 · 덧그림을 그대로 쓰고 손실 없이 넘어간다.
  `children[0]` 이 추천 수, `!!` `!` `!?` 는 다른 좋은 수, `?!` `?` `??` 는 나쁜 수. 검증은 가져오기와 같은 규칙(`cleanTree`), 배포
  파일은 단위 시험이 매번 본다. 웹과 앱(Zenyth)이 **같은 파일**을 읽는다.
- **화면.** 체스닷컴 레슨의 세 층: 정석 홈 → 코스(`?course=`) → 레슨(`?lesson=` · `&mode=learn`, 판 왼쪽 · [살펴보기 | 학습] ·
  코치 말풍선 · 트리). 진도는 이 브라우저의 `rapfi.curriculum.progress`.
- **정석 홈(2026-12-05, [정석-확장-계획](정석-확장-계획.md) P1).** 입구가 둘이다 — 수준은 «차례», 주형은 «색인». 보기 셋
  [학습 경로 | 주형 도감 | 전체 코스](`?view=path|openings|all`, 도감의 고른 주형은 `&opening=D4`), 위에 «이어서 학습».
  코스의 선택 필드 `kind`(초보 가이드 · 필승 · 동등 · 함정·응징 · 백 방어 · 자유 주제) · `openings`(26주형 약호) · `side` ·
  `updated` 는 **schema 1 그대로** 더했다 — 앱 파서는 모르는 열쇠를 읽지 않는다(Zenyth `JosekiTest` 가 고정). 비면 레슨에서
  미룬다: 주형은 주 변화 첫 세 수의 분류, 관점은 학습자 색 다수(`core/curriculum/catalog.ts`). 도전 수 · 예상 시간도 트리에서
  센다. 학습 경로의 차례는 파일 차례(따로 `order` 를 두지 않는다). 코스 상한 100 은 앱과 같아 올리지 않는다.
- **학습.** 학습자 차례에 추천 · 좋은 수 → ✓ 그 갈래로(상대의 주 변화는 자동), 알려진 나쁜 수 · 함정 → ✗ 해설과 응징 수(그 마디의
  `[0]`), 트리에 없는 수 → «정석 밖». 두 번 틀리면 힌트. 점수 = 첫 시도 정답 / 학습자 수. 판정은 순수 함수(`core/curriculum/quiz.ts`).
- **엔진 사실 · 초안 검토(2026-12-05, [정석-확장-계획](정석-확장-계획.md) P3).** `pnpm joseki:facts` 가 레슨 마디마다 호스트에서
  엔진을 새 프로세스 · 1 스레드 · 깊이 고정으로 돌려 최선 수 · 수읽기 · 흑 승률 · 흑의 금수를, 계산으로 26주형 · 평가표 등급을 적는다
  (`core/curriculum/facts.ts`, 열쇠는 수순 글). 2026-12-06 부터 기본은 **호스트 네이티브 Rapfi(`../test-yixin/engine.exe`) · 깊이 30**(25 에서 올림) —
  WASM 빌드는 시간 제한을 다 꺼도 느렸던 실행에서 트리가 갈렸고(재현 안 됨) 네이티브는 같았다(재현, 6배 빠름). CI 골든만 WASM · 깊이
  14 · 띠([정석-확장-계획](정석-확장-계획.md) §5). `core/curriculum/claims.ts` 가 해설의 형세 주장 · 평가 기호를 사실과 맞대고
  (흑의 금수만 오류, 나머지는 경고), 요청 · 초안(`core/curriculum/draft.ts`)은 `content/joseki/`(gitignore)에만 둔다. 스튜디오
  «초안 검토»는 개발 서버 끝점(`/__studio/drafts`)으로 읽어 배포본에 얹은 차이 · 사실 · 검사를 보이고, 승인은 작업본에 얹는 것까지다.
- **CI 사실(2026-12-06).** `joseki-facts.yml`(수동 실행)이 초안의 국면을 `--shard k/n` 으로 러너 여러 대에 나눠 릴리스
  `rapfi-native-0.43.01` 의 공식 Linux 빌드(기본 AVX2 — 모든 러너가 지원, 몫을 합치려면 모두 같은 빌드여야 한다)로 풀고, 몫
  파일을 캐시로 한 번 더 돌려 합친다. `pnpm joseki:ci` 가 걸고 · 기다리고 · 받고 · 검사한다. 빌드가 다르면 값도 조금 다르다
  (Windows SSE 와 Linux AVX2 의 화월 3수: +M48 · +1543) — 사실 파일의 엔진 이름이 갈라 섞이지 않는다. 해설은 지금 사실을 따른다.
  `content/joseki/` 는 이제 커밋하고, 앱 CI · 배포는 그 경로를 건너뛴다.
- **Claude 초안(2026-12-06, P4).** `.claude/skills/joseki-draft` — 요청 → 원고(`core/curriculum/spec.ts`: 수순 글 + 마디별 해설,
  `pnpm joseki:draft new|build|show`) → 사실(CI, 깊이 35) → 한/영 해설(첫 화면은 목표만)(«~요» 말투, 대시 · 이어 쓴 좌표 없이 방향으로) → `--check` 오류 0 → 초안. 근거는 엔진 사실 · 평가표 · 규칙 ·
  관리자 메모뿐(RenjuNet 파생 데이터 금지), 승패 단정은 필승 읽기나 평가표 ±5 가 있을 때만.
- **하지 않는 것.** 예시 코스는 규칙과 앱 분류기에서 나온 사실만 — 깊은 수순 · 형세 판단 같은 전문 해설은 관리자가 채운다.

---

## §7. 디자인 토큰 — 앱과 같은 값 (2026-09-02, 11-01 재정렬)

기준값 `src/core/design/tokens.golden.json` 은 앱 `Oklch.kt` 을 Java 로 전사한 `tools/tone-dump/ToneDump.java`(CI `tone-dump.yml`)가
굽는다 — Kotlin `Float` = Java `float`, `kotlin.math` 는 `java.lang.Math` 로 위임하므로. 전사의 근거는 `Color.kt` 가 못 박은
앵커 `Clay.tone(76) = #DAB673` 을 정확히 재현하는 것.

- **W1 의 1비트 어긋남은 Float/double 이 아니었다.** 이식본 `toHex` 가 버림을 썼는데, 실효 반올림은 Compose `Color(r,g,b)` 생성자가
  8비트로 패킹하며 일어난다(`+0.5f`). `Math.floor(v * 255 + 0.5)` 로 고친 뒤 전부 일치. 두 채널이 모두 같은 방향으로 1씩 어긋난
  것은 규칙 차이의 신호였다.
- **`Clay.tone(42)` 의 앵커 주석이 틀렸다**(`#7B5E22` → 실제 `#7E5D14`). 앱은 주석만 고쳤다 — 값을 바꾸면 배포된 앱의 격자색이 바뀐다.
- **14램프 · 1,414값**(2026-11-01): 앱 UI 개편 2차의 `Maple` · `Violet` · `Lilac` · `Mist` · `MistVariant` 추가와 `WoodNight` 82° → 70°.
  `ramps.test.ts` 가 매 CI **정확히** 대조한다(±1 허용 없음). 램프의 `hue` · `chroma` 를 고치면 `tone-dump.yml` 을 다시 돌린다.
- **역할 배정**은 `scheme.ts` = 앱 `Theme.kt` 그대로(§8 Z1):

| 역할 | 라이트 | 다크 | 검은 배경 |
|---|---|---|---|
| 페이지 `background` · `surface` | `Mist` 99 | `Mist` 10 | `Mist` 0 |
| 면 `surface-container`(= `--c-card`) | `Mist` 95 | `Mist` 18 | `Mist` 10 |
| `surface-container-low · high · highest` | `Mist` 96 · 92 · 90 | `Mist` 14 · 22 · 26 | 6 · 14 · 19 |
| `primary` / `on-primary` | `Violet` 40 / `Mist` 100 | `Violet` 80 / 20 | 그대로 |
| `secondary-container` / `on-…` | `Lilac` 90 / 20 | `Lilac` 30 / 92 | 그대로 |
| `on-surface` · `-variant` | `Mist` 10 · `MistVariant` 30 | `Mist` 92 · `MistVariant` 80 | 그대로 |
| `outline` · `outline-variant` | `MistVariant` 50 · 82 | `MistVariant` 60 · 30 | 그대로 |
| 판 나무 · 가장자리 · 격자 · 좌표 | `Maple` 76 · 70 · 40 · 30 | `WoodNight` 33 · 26 · 52 · 70 | 다크 그대로 |

  보드 화면만의 나무색 팔레트(`[data-wood]`, 앱 `WoodTheme`), 결과색 · 판 돌 · 의미색은 옛 램프 그대로. 시험: 대비 쌍 전부 AA
  (라이트 · 다크 · 검은 배경 · 나무 셋), 면/페이지 ≥ 1.06:1, `primary` ↔ 의미색 OKLab ≥ 0.08.

---

## §8. 앱 디자인 정렬 (Z0 ~ Z10, 2026-11-01 ~ 02)

웹을 2026-10-11 의 «먹과 한지»에서 **앱(Zenyth)의 지금 모습**으로. 옮긴 것은 앱의 코드(같은 저자)이고 Mornye(GPL-3.0)는 보지
않았다. 지금 디자인의 정본은 [`../.calm-design/DESIGN.md`](../.calm-design/DESIGN.md).

**경계 — 손대지 않은 것.** 엔진 · WASM · 워커 프로토콜, 판 좌표 매핑, IndexedDB 형식, 설정 키(`rapfi.*`), CSP · COEP, 램프 계산식.
**웹에서 뺀 것** 진동 · 발열 거버너 · 포그라운드 서비스 · 알림 단계. **웹에만 남긴 것** 레일의 연구 hover 서브메뉴 · 넓은 화면 2단 ·
키보드 조작. 앱 전용 기능(원격 엔진 · 스왑2 · 시계 · 데스크톱 설정 전 항목)은 들이지 않는다.

| ID | 결과 |
|---|---|
| Z0 | 스크린샷 골든(`scripts/shots.ts` · `screenshots.yml`, 러너 `ubuntu-26.04` 고정(2026-11-30 24.04 에서 올림) — 로컬 글꼴 래스터가 달라 **CI 에서만 유효**), 14램프 골든(§7), 판 색 `Maple`(Q2) |
| Z1 | 역할 배정 = `Theme.kt`, 무테 면(모서리 20), 보라 강조, 검은 배경(`rapfi.amoled`) |
| Z2 | 글자 = `Type.kt`(본문 15, 페이지 제목 34 ExtraBold 접힘), 리듬 = `Tokens.kt`(여백 16 · 카드 사이 12 · 카드 안 20 · 행 64) |
| Z3 | 채운/외곽선 내비 + 알약, **고급 사용자 모드**(Q3 — 기본 5탭, DB 는 모드에서, 저장값은 옛 `showAdvanced` 그대로), 미끄러지는 세그먼트 |
| Z4 | 툴바 버튼 묶음(▶ 84×56), 요약 줄, 휴대폰 스냅 시트(Q4 — 640 미만), 나무색 팔레트, 값 글자 `textInkAt`, 국면 카드 파일 키 · 형세 그래프 · 물결 진행 · 미니 분석 바 |
| Z5 | 설정 = 목록 → 하위 화면(`/settings/<page>`) · 연결 그룹 · 체크 원 · 검색은 그 자리에서 바꾼다 |
| Z6 | 알약 단추 · 필터 칩(목록 거르기는 가로 한 줄) · 배지 · 아이콘 타일 · 이름 붙은 진행. `window.prompt` 넷 → `Sheet`, 묻는 것은 `ConfirmBox` |
| Z7 | 실전 대국 데이터 카드(오프닝 · 랭킹 맨 위) · «나중에» 배너 · 브라우저당 한 번 시트 · 랭킹 빈 칸 안내 |
| Z8 | «일식» 아이콘(파비콘 · 매니페스트 · `ZenythMark`, `scripts/gen-icons.ts`), 전에 온 사람의 «새로워진 점»(`RELEASE`, 설정 ▸ 정보에서도). 처음엔 앱처럼 첫 방문 환영 · 둘러보기도 옮겼으나 **2026-11-02 사용자 결정으로 웹에서 걷었다** — 처음 온 사람은 곧바로 보드이고 엔진도 바로 뜬다. 서비스 워커는 범위 밖 |
| Z9 | 앱의 네 스프링을 풀어 `linear()` 토큰으로(`springs.ts`), 판 밖만. 첫 등장 스태거 · 앞으로만 미끄러지는 진행 · 감속 모드면 모두 끔 |
| Z10 | 도메인 → **`zenythweb.pages.dev`**, README 그림(`tools/readme_assets.py`), `SECURITY.md`, `DESIGN.md` 다시 씀, 저장소 설정 |

**결정(사용자, 2026-11-01).** Q1 새 Pages 프로젝트 + 옛 주소 301 — 계획의 `zenyth.pages.dev` 는 다른 회사의 사이트라
`zenythweb`, 옛 주소의 브라우저 자료는 안내 기간 없이 바로(IndexedDB 는 출처에 묶인다). Q2 판 색 앱과 같게. Q3 고급 사용자 모드.
Q4 좁은 폭 시트. Q5 진동 없음(iOS 에 없다). Z6 부터 PR 마다 CI 녹색이면 병합.

**도메인 이전.** 새 주소의 배포 · 검증이 모두 끝난 뒤에만 `deploy.yml` 의 마지막 단계가 옛 `rapfiweb` 프로젝트를
`tools/redirect-rapfiweb/`(`/* → :splat 301`)로 덮는다 — 그 전에 새 주소가 정말 이 앱인지(`<title>`) 보고, 뒤에 국면 · 레슨 링크와
앱이 받는 `curriculum.json` 이 경로 · 질의 그대로 넘어가는지 본다. 새 프로젝트의 배포별 주소는 인증서가 몇 분 뒤에 서서 첫 검증이
TLS 에서 떨어졌다 → 「배포 주소가 설 때까지」 단계. 앱은 두 호스트를 다 받고, 이미 깔린 앱은 301 을 따라간다.

**저장소 보호.** `engine-*` 태그는 불변(옮기기 · 지우기 금지, 우회 없음 — `engine-release.yml` 이 있는 태그를 미리 거절).
«만들기는 관리자만»은 못 걸었다: 사용자 저장소의 규칙은 GitHub Actions 앱을 우회자로 둘 수 없다. 비공개 취약점 신고 켬.

**배운 것.**
- **pixelmatch 의 문턱 하나로는 색 변화와 지터를 가르지 못한다** — 채널 하나라도 2 넘게 움직인 픽셀만 다름으로 센다. 다시 기록할
  때는 의도한 장면만 커밋한다(`board-wide-dark` 의 2픽셀 지터는 늘 되돌렸다).
- **URL 이 아니라 그 화면을 기다린다.** 정석 스모크의 «학습 1수: start»(10월부터 가끔) — 탭이 `?mode=learn` 을 바꾸고 라우터가
  전환으로 그려, 학습 화면이 뜨기 전에 판을 눌렀다. 설정 하위 화면도 `data-page` 를 기다린다.
- `useLayoutEffect` 에서 뒤 형제의 ref 는 아직 없다 · 끌기 핸들러는 상태가 아니라 ref 를 읽는다 · `position: absolute` 의 sr-only
  는 기준 상자가 필요하다(페이지 스크롤이 생겼다).
- 첫 방문 판정은 «`rapfi.*` 가 하나도 없음»이라, 하네스가 먼저 심은 값 하나가 처음 온 사람을 전에 온 사람으로 바꾼다 — 첫 방문을
  보는 스모크(`?firstvisit`)에는 하네스가 아무 값도 심지 않는다.
- 이 기계에서 도구 호출 사이에 `.git/index.lock`(0바이트)이 남는 일이 잦았다 — git 프로세스가 없음을 확인하고 지운다.

**열린 일.** 서비스 워커(오프라인) · 웹의 «전체 백업 내보내기/가져오기»(출처를 옮길 때 자료를 데려갈 길) · 리뷰 진행 막대의 물결.

---

## §9. DB(yixindb) I/O — 0 · 1단계 (2026-11-07)

**문제.** DB 가 커질수록 붙이기 · 저장이 느리다. 원인은 upstream `database/yxdbstorage.cpp` 그대로다 — 열 때 LZ4 스트림을 끝까지
풀어 `std::map` 에 전부 올리고, 저장할 때마다 바뀐 것이 몇 건이든 전체를 LZ4-HC(레벨 3)로 다시 쓴다. 저장은 원본 파일을 `trunc` 로
열어 덮어쓰고, 그동안 맵의 배타 잠금을 쥔다. 프로토콜 쪽은 `YXSAVEDATABASE` 가 예외 목록에 없어 **진행 중인 생각을 끊고**,
탐색 중(`thinking`)에는 아예 버린다 — 그래서 앱 · 웹은 저장 전에 분석을 멈춘다(`dbStore.ts` `claimForWrite`).

**샘플**(사용자 DB, 렌주 15×15): 79.2MB, 풀면 700.6MB, **8,171,740 국면**. 국면 하나 해제 기준 ~86B 중 키가 76.7B(92%)이고
글(주석)은 0.18% 에만 있다. 94.2% 의 국면은 부모 국면(마지막 둔 쪽 돌 하나를 뺀 국면)도 DB 에 있다 — 3단계 커스텀 포맷의 근거.
압축기만 바꾸면 zstd-3 9.7× · zstd-9 12.0× · zstd-19 14.8×(LZ4-HC ~8.8×) — 병목은 압축률이 아니다.

**벤치** `bench/dbio/run.mjs`(엔진 프로토콜로 잰다 — 같은 스크립트로 어느 빌드든). 적재 · 저장 시간, 저장 직후 `ABOUT` 응답까지(명령
처리가 막히는 시간), `YXNBEST` 분석 중 저장, 저장 도중 강제 종료(저장 시간의 10 · 30 · 50 · 70 · 90%) 뒤 남은 파일 판정
(`yxdb.mjs` 가 LZ4 를 직접 풀어 끝까지 읽는다). 윈도 네이티브(zig c++ 0.17.1, MinGW, SSE4.1), TT 64MB, 2 스레드, 3회 중앙값.

| | 원본 | db1 + db2 + db4 | + db3(빠른 LZ4) |
|---|---|---|---|
| 적재 | 11.0s | 11.5s | 9.6s (잡음 범위) |
| 저장 | 15.8s | 12.9s | **8.8s** |
| 저장 중 명령 대기 | 15.8s | **21ms** | 28ms |
| 분석 중 저장 | **무시됨** | 처리 · 분석 계속(35.6s) | 처리 · 분석 계속(16.5s) |
| 저장 도중 강제 종료 → 본 파일 깨짐 | **4/5** | 0/5 | 0/5 |
| 저장 파일 크기 | 79.2MB | 79.2MB | **109.5MB** (+38%) |
| 최대 메모리 | ~1.32GB | ~1.38GB | ~1.40GB (잡음 범위) |

빠른 LZ4 로 저장한 파일을 **패치 없는 엔진이 그대로 읽는다**(같은 LZ4 프레임, 8,171,741 국면 확인).

**패치**(`tools/patches/`, 이 순서로 db1 위에 얹는다 — 웹 사슬 · 앱 사슬 위 둘 다 `git apply --check` 통과, 탐색 불변).

| ID | 내용 |
|---|---|
| db1 | **원자적 저장 + 탐색 무중단.** `<db>.tmp` 에 끝까지 쓴 뒤에만 바꿔 끼운다(백업 #1 은 하드 링크 → 안 되면 복사 → 안 되면 이동, 본 경로가 비는 순간이 없게). 쓰기 실패(디스크 참 등)는 원본을 그대로 두고 오류를 낸다. 직렬화는 **공유 잠금**만 쥐고, 그동안 오는 `set`/`del` 은 대기열에 넣었다가 저장 뒤 반영한다(`get` 은 대기열까지 본다). 레코드를 1MB 조각으로 모아 쓴다. `YXSAVEDATABASE` 는 생각을 끊지 않고 탐색 중에도 처리한다. 기동 때 남은 `.tmp` 를 지운다 |
| db2 | `INFO usedatabase 1` 을 다시 받아도 DB 를 두 번 올리지 않는다(앱 `DatabaseAttachGuard` 가 막던 것 — 엔진이 이것을 실으면 은퇴 가능) |
| db3 | DB 저장만 빠른 LZ4(레벨 0) — 저장 −40%, 파일 +38%. **채택 보류**: 3단계에서 전체 저장이 드물어지면 크기가 더 중요하다 |
| db4 | 네이티브 멀티 스레드 빌드는 저장을 백그라운드 스레드로 — 명령 처리가 막히지 않는다. 저장소를 바꾸거나 없애기 전(`usedatabase` · `YXSETDATABASE` · END · EOF)에는 저장이 끝나기를 기다린다. **Emscripten 은 동기 저장 그대로**(pthread 풀에 빈 워커가 있어야 해서) |

**채택(2026-11-07).** db1 · db2 · db4 만 싣는다 — db3 는 파일이 79 → 110MB 로 커져 뺐다.
- 웹: `engine-release.yml` 의 `RAPFI_PATCHES` 끝에 셋을 붙여 **릴리스 `engine-3c94c2a9-a5`**(실행 42382400497, 게이트 전부 통과)로
  냈고 `public/engine/` · 매니페스트 · web.yml · deploy.yml 의 `ENGINE_TAG` 를 옮겼다. 가중치 · Emscripten 6.0.13 은 a4 그대로다.
  첫 실행(42382123594)은 emsdk 캐시가 만료돼 latest = 7.0.0 을 받았고, 그 libc++ 이 `<vector>` 를 간접으로 끌어오지 않아
  upstream `search/searchoutput.h` 가 컴파일되지 않았다 — 릴리스 워크플로에 `EMSDK_VERSION: "6.0.13"` 을 고정했다(다른 벤치
  워크플로는 고정 없이 latest 를 받으므로 지금은 7.0.0 으로 같은 오류가 날 수 있다 — emsdk 캐시는 남아 있지 않다). wasm 에서 db4 는 `#ifdef` 로 꺼지고,
  MEMFS 는 하드 링크가 없어 db1 의 백업이 복사로 물러선다(저장 순간 파일 한 벌만큼 메모리가 더 든다).
- 웹 클라이언트: `dbStore.save` 가 분석을 끄지 않는다(`claimForSave`). 저장은 워커 요청 줄에 서고, 돌던 분석은 비켰다가(`stopped`)
  engine-state 가 같은 국면을 해시째 이어 읽는다. 자동 저장 · 탭 숨김 저장도 분석 중에 건너뛰지 않는다. 엔진과 무관하게(a4 에서도)
  성립한다 — 저장하는 동안 엔진은 쉬고 있다. 멀티 변형의 탐색 중에 저장 명령을 직접 넣는 것은 하지 않았다(§1 C4 의 입력 경합).
- 앱(Zenyth): 사슬에 얹고 `libengine*.so` 를 다시 빌드해 탑재했다. 로컬 엔진이면 탐색 · 리뷰 · 증명 중에도 저장을 보낸다
  (`EngineRepository.savesDuringSearch`). 서버(upstream Rapfi)는 그대로 탐색이 끝나기를 기다린다. 이중 적재 가드
  (`DatabaseAttachGuard`)는 서버 때문에 남긴다.

**아직 아닌 것.** db1 의 하드 링크는 안드로이드 앱 샌드박스에서 거부될 수 있어 복사로 물러선다(폰에서는 재지 않았다). 적재 시간과
메모리는 이 단계의 대상이 아니다 — 2단계(차등 저장 저널 · 메모리 표현) · 3단계(트리 인코딩 커스텀 포맷 PoC). 정리 · 판단은
gomoku-dev `test-yixin/docs/개발_핸드북.md` §13.

## §10. DB(yixindb) I/O — 2 · 3단계 (2026-11-08)

**2단계 — 메모리 표현(db5) · 차등 저장(db6) · 웹 저널 영속(A7).** 같은 PC · 같은 표본(§9), `bench/dbio/run.mjs` 3회 중앙값.

| 빌드 | 적재 | 저장 | 최대 메모리 | 저장 중 명령 지연 | 강제 종료 시 깨짐 |
|---|---|---|---|---|---|
| db1+2+4 (a5) | 10.2s | 14.6s | 1.39GB | 26.0s(분석 중 저장) | 0/5 |
| + db5 | **3.6s** | **7.5s** | **486MB** | 12.5s | 0/5 |
| + db5 + db6, `journal = true` | 3.5s | **31ms** | 517MB | 54ms | 0/5 |

- **db5** — 기록을 정렬된 20B 항목 벡터 + 1MB 블록 키 아레나(16줄 이하 판은 돌 하나 1B) + 새 키용 작은 map(`max(4096, N/16)` 건마다
  병합) + 주석 따로. 파일 바이트 · 질의 답 · "같은 키는 처음 것" 규칙이 원래와 같다(전체 표본 74/74줄 · 해제 700,594,164B 동일,
  섞은 부분 표본에 6,000건 넣기 · 지우기 · 병합 뒤에도 동일).
- **db6** — `journal = true` 면 저장이 `<db>.journal` 에 바뀐 기록만 덧붙인다. 저널 머리는 본 파일의 크기 · 끝 4KB 해시를 적어 두어,
  본 파일이 바뀌면(접기 · 밖에서 갈아 끼움) 옛 저널은 재생하지 않고 지운다. 블록마다 FNV-1a 라 찢긴 꼬리는 열 때 잘린다. 저널이
  파일의 25%(`journal_compact_percent`)를 넘거나 `YXCOMPACTDATABASE` 면 전체 저장으로 접는다(7.6s). 저널을 끈 엔진도 재생은 하고,
  다음 저장이 전체 저장이 되어 저널을 지운다. 시나리오 8가지(`journal.mjs`)는 scratch 에서 돌렸다 — 모두 통과.
- **A7(이 저장소)** — 워커 `fs save` 가 본 파일의 `sig`(MEMFS 노드 번호 · 크기 · 시각)를 클라이언트가 넘긴 `knownBase` 와 견줘,
  같으면 본 파일을 싣지 않고 `rapfi.db.journal` 만 돌려준다. db1 저장은 임시 파일을 바꿔 끼우므로 노드 번호가 바뀌고, 저널만 덧붙인
  저장은 본 파일을 건드리지 않는다. Dexie 쓰기가 실패하면 `knownBase` 를 바꾸지 않아 다음 저장이 본 파일을 다시 싣는다. 내보내기는
  `compact` — 저널 파일이 있을 때만 `YXCOMPACTDATABASE` 를 보내므로 db6 이전 엔진은 지금처럼 `YXSAVEDATABASE` 다.
- **엔진 CI.** engine-patch 로 웹 사슬 + db5 · db6 을 빌드했다(Emscripten 6.0.13 고정이 필요해 PR #40 을 합친 임시 브랜치에서).
  렌주 비트 대조(STRICT)에서 국면 하나(vct +M21 ↔ +M19, 같은 쪽 필승)가 다르다 — **db5 · db6 을 뺀 a5 사슬로 돌려도 똑같이 다르므로**
  이 둘과 무관하다. 릴리스 워크플로의 렌주 게이트는 STRICT 가 아니어서(같은 쪽 필승이면 경고) 이 차이는 경고로만 남는다. `.data` 가 다른 것은 렌주 설정에 `journal = true` 를 넣었기 때문.
- **배포 — 릴리스 `engine-3c94c2a9-a6`**(실행 42428362846, 게이트 전부 통과 · relaxed 렌주 비트 동일 5/5 · BENCH e240ab16). `engine-release.yml` 의 `RAPFI_PATCHES` 끝에 db5 · db6 을 붙이고 `public/engine/` · 매니페스트 · web.yml · deploy.yml 의 `ENGINE_TAG` 를 옮겼다. 가중치 · Emscripten 6.0.13 은 a5 그대로, `.data` 만 `journal = true` 한 줄로 15B 커졌다.

**3단계 — RYDB PoC** (`bench/dbio/rydb-poc.mjs`). 국면 트리를 DFS 로 적고 64KB zstd 블록으로 묶는다. 자식은 「부모 + 수」, 수는
부모의 **전파된 좌표계**로 적어 읽을 때 정규화가 없다. 색인 키는 8변환 Zobrist 의 최솟값.

| | yixindb | RYDB PoC |
|---|---|---|
| 파일 | 79.2MB | **16.4MB** |
| 루트(대칭까지 따져 부모가 없는 국면) | — | 132개 / 8,171,741 |
| 적재 · 메모리 | 3.6s · 486MB (db5, C++) | 7.0~8.3s · 색인 272MB, RSS 324~342MB (**JS**) |

모든 기록(8,171,740)을 RYDB 색인에서 찾아 값까지 같음을, 84,244개는 돌을 되살려 엔진 정규화로 키 바이트까지 같음을 확인했다.
Zobrist 를 xorshift32 로 채운 첫 시도는 충돌했다 — 선형 생성기 출력의 XOR 은 32차원에 갇힌다(SHA-256 에서 뽑아 해결). 표본은 db5 뒤
486MB 라 관문(가용 RAM 30%) 아래 — 엔진 통합(4단계)은 보류. 계획 · 판단은 gomoku-dev `test-yixin/docs/개발_핸드북.md` §13.5.

## §11. upstream 을 1387d113 으로 (2026-11-14)

웹 엔진의 바탕을 upstream `3c94c2a9`(2026-07-23)에서 `1387d113`(2026-10-23, 0.44.1 통합 릴리스 뒤 수정 10개)으로 올렸다 —
17커밋: 규칙별 탐색 파라미터 · 규칙별 classical 값 · 프로토콜 정지/종료 수명 · DB 기록 보존 · 평가기 경계 등. upstream 은
dhbloo/rapfi → **dotb1ue/rapfi** 로 이름이 바뀌었다(옛 주소는 넘겨준다). 데스크톱의 네이티브 엔진(`250615`)은 이미 최신 공식
릴리스라 그대로다. 폰(Zenyth)은 여전히 `3c94c2a9` 이므로 웹 BENCH 는 웹 자신의 기준선만 본다(`spike/web-baseline.json`).

- **가중치.** Networks `e32ad77a` → `7eeb19b5`. mix9svq(NNUE)는 그대로, classical 모델이 새 정책 형식(v8)으로 옮겨져
  `model210901.bin` 이 30,109 → 25,896B. 렌주 전용 프리로드 목록은 그대로 맞고, `rapfi.data` 의 크기 · 해시는 바뀐다.
- **패치 11개 재조정.** 옛 커밋 위에 패치를 커밋으로 쌓고(왕복 바이트 동일 확인) `1387d113` 으로 rebase, 커밋마다 `git diff` 로
  다시 뽑았다. p2-2 · a1 · p4-1 · a3 · a4 · w8 은 그대로 얹혔다(a1 · a3 · a4 가 고치는 `mix9svqnnue.cpp` 는 upstream 변경 0건,
  p2-2 의 `setNumThreads` 도 그대로). DB 다섯은 upstream `8c4334e0`(DB)과 `1a62b7e3`(프로토콜)에 겹쳐 손으로 옮겼다:
  - db1 · db4 · db6 의 명령 분기 — upstream 의 새 `STOP` 블록(protocolMutex 로 두 번 멈춤)과 «생각 중에는 줄 나머지를 버림»을 살리고,
    `YXSAVEDATABASE` · `YXCOMPACTDATABASE` 를 그 앞에 둔다(저장은 탐색을 멈추지 않는다 — §9).
  - **upstream 의 DB 수정을 db5 · db6 에도 옮겼다.** (1) 키 구역이 패스 칸으로 끝나면 그 칸을 돌로 세지 않는다 — 예전 로더(그리고
    그것을 바이트까지 흉내 낸 db5 로더 · db6 저널 파서)는 패스 칸을 (0,0) 돌로 남겨, 그런 기록은 판에서 만든 키와 영영 맞지
    않았다. 이제 `load()` 와 저널 재생이 같은 키를 만든다. 그런 기록은 다음 저장에서 고쳐진 키로 적히므로 §10 의 «파일 바이트
    동일»은 이 기록들에 한해 깨진다(의도한 변화 — upstream 과 같다). (2) 주석이 16비트 길이를 넘으면 잘라 적는다(`putBody`).
    (3) `CompactDBKey::stones` 가 `unique_ptr` 가 되어 db5 의 `makeEntry` 는 `&key.stones[0]` 로 읽는다.
  - 이 PC 에는 C++ 컴파일러가 없어 컴파일 · 동작 확인은 engine-release 의 게이트(빌드 검증 · relaxed 건전성 · 멀티 변형 관문)와
    웹 스모크(`scripts/engine-smoke.ts` · `game-smoke.ts`)에 맡긴다.
- **배포 — 릴리스 `engine-1387d113-a6`**(브랜치 `engine/upstream-1387d113` 의 a0af6622 에서). 게이트 전부 통과 — 손으로 옮긴 DB 패치도
  첫 빌드에 컴파일됐다. `public/engine/` · 매니페스트 · web.yml · deploy.yml · `fetch-engines.mjs` 의 `ENGINE_TAG` 를 옮겼다.
  `rapfi.data` 19,865,597 → 19,861,384B(classical 모델 형식). 로컬에서 web.yml 과 같은 조립으로 `verify-engine` ·
  엔진 스모크(격리 · 비격리) · 대국 스모크 · DB 스모크(저널 저장 → 새로고침 → 다시 읽기)가 모두 통과했다.
- **함정 — 모르는 명령줄 인자.** upstream `41c055d0`(CLI 옵션 검증)부터 엔진은 모르는 인자를 보면 `ERROR unsupported argument` 를
  찍고 **`config.toml` 을 읽지 않은 채** 기본값(classical 만)으로 뜬다. node 에서 Emscripten 은 `Module.arguments` 가 없으면
  `process.argv` 를 엔진 명령줄로 넘기므로 node-bench 의 변형 이름이 새어 들어가, 릴리스 런의 웹 회귀 단계는 설정 없이 돈 BENCH 를
  찍었다(743,443 노드 — 미판정이라 통과). node 하네스 셋(`spike/src/engine-core.js` · `bench/sprt/wasm-pbrain.mjs` ·
  `multi-probe.mjs`)이 `arguments: []` 를 넘기게 고쳤다. 브라우저 앱은 `process.argv` 가 없어 영향이 없었고(스모크가 증언),
  relaxed 건전성 게이트는 인자 없이 불려 유효했다.
- **기준선** `bb7888cc` → **`4eb7071b`**(13,729,190 노드). 릴리스 산출물을 로컬에서 고친 node-bench 로 쟀다 — 같은 방법으로 옛 a6 산출물은
  `bb7888cc` 가 나와 CI 값과 일치한다(일반 SIMD 해시는 기계와 무관, `spike/web-baseline.json`). node-bench 는 이제 해시를 못 얻으면
  기준선과 무관하게 실패하고, 기준선이 비었을 때만 미판정(3)이다.
- **강도 확인은 하지 않기로 했다(2026-11-14 사용자 결정).** upstream 0.44.1 은 규칙별 튜닝을 담은 릴리스이고 우리 패치는 결과 불변이라
  렌주에서 약해질 이유가 없다고 봤다. 숫자로는 확인하지 않았다 — `sprt.yml` 은 두 엔진을 같은 upstream 커밋으로 빌드하므로
  옛 upstream ↔ 새 upstream 대국을 하려면 워크플로를 고쳐야 한다.
- **배포 뒤 사고 — 옛 엔진 캐시.** `/engine/*` 는 `immutable` 1년 캐시인데 글루 · wasm 주소에 판이 없어, 재방문 브라우저가 옛
  글루 · wasm(3c94c2a9)을 새 `rapfi.data`(주소에 해시가 있어 새로 받음)와 섞어 띄웠다. 옛 엔진은 새 형식의 `model210901.bin` 을
  못 읽어 `Failed to load config` 로 START 에 답하지 않았고, 캐시에 없던 변형으로 물러서서야 떴다(시크릿 창은 정상).
  워커가 매니페스트의 릴리스 태그를 글루 · wasm · 엔진 스레드 글루 주소에 `?v=` 로 붙인다(`versionedEngineUrl`) — 태그는
  불변이라 엔진을 올리면 주소가 바뀐다. 헤더만 바꿔서는 이미 1년짜리로 캐시된 파일을 못 비킨다.
- **감시.** `upstream-watch.yml`(매주 월요일)이 upstream 기본 브랜치 · 최신 릴리스를 고정값과 견주고, 뒤처졌으면 라벨 `upstream-watch`
  이슈 하나에 커밋 목록 · Networks 변화 · 배포 패치가 어디까지 그대로 얹히는지를 적는다(`tools/upstream-watch.sh`). 올리는 일은 하지 않는다.

## §12. 저장소 정리 (2026-11-14)

- **데스크톱 셸 분리 → [`lowqen/Zenyth-desktop`](https://github.com/lowqen/Zenyth-desktop).** (2026-11-30 다시 합쳤다 — §14.) `desktop/` 을 `git subtree split` 으로
  이력째 옮기고(셸 `src-tauri/`), 옛 데스크톱(Yixin)과 엔진의 골든 녹취는 웹의 엔진 시험이 읽으므로 `tools/yixin-golden/` 으로 남겼다. `desktop.yml` · `scripts/tauri-config.test.ts` 도 그쪽으로 갔다. **화면은 한 벌이다** —
  그쪽 CI 가 이 저장소를 `web/` 에 받아 `pnpm build` 로 굽는다(수동 실행의 `web_ref`, 기본 `main`). 데스크톱 전용 화면 코드
  (`src/app/desktop/` · 네이티브 엔진 전송)와 `@tauri-apps/api` · 플러그인 패키지는 이 저장소에 남고, `@tauri-apps/cli` 만 그쪽으로 갔다.
  이 저장소의 푸시는 그쪽 CI 를 깨우지 않으니, 데스크톱 코드를 바꾸면 그쪽 워크플로를 손으로 돌린다.
  자동 업데이트: 1.0.3 이하 설치는 이 저장소의 `desktop-latest` 를 읽으므로 그 릴리스와 `desktop-v1.0.3` 은 남긴다 —
  그쪽에서 첫 판을 낸 뒤 그 `latest.json` 을 여기에도 한 번 올리면 옛 설치가 새 저장소로 넘어간다(그쪽 README «자동 업데이트 다리»).
- **보안 알림** — Dependabot #22(`glib` 0.18, GHSA-wrw7-89jp-8q8g)는 Tauri 가 리눅스에서만 쓰는 gtk-rs 로 들어온 것이라 Windows 전용
  셸에는 컴파일되지 않는다. `Cargo.lock` 이 이 저장소를 떠나며 닫히고, 데스크톱 저장소에서는 그 사유로 해제한다.
- **CI** — 실험 워크플로 17개(엔진 최적화 · gomocalc 대조 · DB I/O)를 지웠다. 남은 것: web · deploy · screenshots · engine-release ·
  engine-patch · upstream-watch. 지운 파일은 `70291a6` 이전 이력에 있다. 벤치 스크립트(`bench/` · `tools/` · `spike/`)는 남긴다.
- **릴리스 · 태그** — 엔진은 배포판 `engine-1387d113-a6` 과 되돌리기용 `engine-3c94c2a9-a6` 만 남기고 실험 판 10개를 지웠다
  (태그 불변 규칙은 지우는 동안만 풀었다). 데스크톱은 `desktop-v1.0.3` · `desktop-latest` 만 남겼다.
- **브랜치** — 머지 뒤 자동 삭제를 켰고, 남은 작업 브랜치를 정리했다.

## §13. 웹 · 데스크톱 한 벌 규칙 (2026-11-21)

화면 코드는 이 저장소 하나다(§12). 한 번 고치면 두 쪽에 같이 들어가도록 분기를 두 종류로만 둔다.

| 묻는 것 | 쓰는 것 | 예 |
|---|---|---|
| **배치** — 화면을 데스크톱 문법(펼친 레일 · 인스펙터 · 2열 · 밀도)으로 그리는가 | CSS `:root[data-desktop]` 이 먼저, 컴포넌트가 꼭 알아야 하면 `src/app/layout.ts` 의 훅(`useDeskLayout` · `useDesktopSplit`) · `DESKTOP_LAYOUT` | 레일 펼침, 보드 독(상태 캡슐), 연구 화면 2열 |
| **기능** — Tauri API · 셸에만 있는 것을 쓰는가 | `IS_DESKTOP`(`src/app/desktop/platform.ts`), 무거운 코드는 `src/app/desktop/` 에서 동적 import | 타이틀바, 단축키 · 명령 팔레트, 대국 시계, 네이티브 엔진, 업데이트 |

- 폭 분기점은 `tokens.ts`(`LAYOUT` · `DESKTOP`)에서만 읽는다. `matchMedia` 로 폭을 묻는 훅을 새로 만들지 말고 `layout.ts` 에 더한다.
- 데스크톱만의 색 · 반경 · 움직임은 만들지 않는다(tokens.ts 데스크톱 절). 다른 것은 치수 · 밀도 · 크롬뿐이다.
  마지막 예외였던 보드 나무 채도 · 무대 절반은 2026-11-22 웹도 같게 했다(`WOOD_CHROMA`, 라이브러리 계획 U1). 보드 옆 칸
  인스펙터 [개요 | 로그]도 넓은 보드면 웹 · 데스크톱 모두 쓴다 — 배치 분기는 판 밑 독(`useDeskLayout`)뿐이다. 휴대폰
  세로는 같은 세그먼트를 시트 머리에 둔다(U2, 고른 칸은 `features/board/inspectorPane.ts` 하나). 엔진 탭은 U2 에서 걷혀
  «로그» 칸이 됐다 — 레일 번호(`Ctrl+n`) · 명령 팔레트 · 셸 단축키는 모두 `visibleRail` 하나를 본다.
- **미리 보기**: `pnpm dev` 뒤 `http://localhost:5173/?desktop` — 데스크톱 배치로 그린다(탭을 닫을 때까지, `?desktop=0` 으로 끔).
  셸 기능(`IS_DESKTOP`)은 꺼진 그대로라 타이틀바 칸은 비어 있다 — 스크린샷 골든(`scripts/shots.ts` 의 `desktop` 폭)과 같은 상태.
  배포 주소에서는 켜지지 않는다(`public/theme-init.js` 가 localhost 일 때만 읽는다).
- **셸 빌드**: `desktop.yml` 이 `desktop/` 이나 셸에 구워지는 화면 파일(`src/` · `public/` · 빌드 설정)이 바뀐 푸시 · PR 에서
  돈다. 셸을 굽고 셸 ↔ 웹 대조 시험(`desktop/tests`)을 돌린다. 릴리스는 `desktop-v*` 태그로만.
- **로컬 대조 시험**: 루트에서 `pnpm install`(작업 공간 — desktop/ 도 같이) 뒤 `pnpm --dir desktop test`. 셸 빌드(`tauri dev`)는 Rust · MSVC 가 필요해
  개발 기기에서는 하지 않는다(2026-11-08 결정).
- 정리: 같은 `matchMedia` 구독을 넷이 따로 갖던 `useIsCompact` · `useSheetLayout`/`useDeskLayout` · `useDesktopSplit` 을
  `layout.ts` 하나로 모았다(1024 는 `LAYOUT.boardStack`). 레일의 `Ctrl+n` 풍선 도움말은 단축키가 셸에만 있으므로 `IS_DESKTOP` 으로.

## §14. 데스크톱 셸을 다시 이 저장소로 (2026-11-30)

§12 에서 나눈 셸을 `desktop/` 으로 되돌렸다(`git subtree add`, 이력째). 셸에는 화면이 없고 이 저장소의 빌드를 굽는
껍데기라, 나뉘어 있으면 저장소끼리 깨우는 워크플로(`desktop-dispatch.yml` + 개인 토큰), 로컬 정션(`link-web`), CI 의 교차
체크아웃이 전부 비용이었다. 한 저장소면 화면 변경과 그 화면을 구운 셸이 한 커밋이다. 안드로이드(lowqen/Zenyth)는 공유하는
코드가 없어 따로 둔다.

- **배치**: 셸 `desktop/`(pnpm 작업 공간의 한 패키지 — Tauri CLI · 대조 시험만, 잠금 파일은 루트 하나), 화면은 루트 그대로. `frontendDist` 는
  `../../dist`. 루트의 eslint · prettier · tsc · vitest 는 `desktop/` 을 보지 않는다.
- **CI 경로**: `desktop.yml` 은 `desktop/**` · 화면 파일에서만, `web.yml` · `screenshots.yml` · `deploy.yml` 은 `desktop/**`
  만 바뀐 푸시 · PR 에서 돌지 않는다 — 셸만 고친 커밋으로 Cloudflare 배포가 다시 나가지 않는다.
- **자동 업데이트**: 업데이트 주소를 이 저장소의 `desktop-latest` 로 되돌렸다. Zenyth-desktop 에서는 릴리스를 낸 적이 없어
  설치된 앱(1.0.3 이하)은 처음부터 여기를 읽는다 — 다리가 필요 없다.
- **시크릿**: `TAURI_SIGNING_PRIVATE_KEY` · `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 를 이 저장소에 다시 넣어야 릴리스가 된다(없으면
  서명 없이 빌드만). `DESKTOP_DISPATCH_TOKEN` 은 필요 없다.
- **Dependabot**: cargo `/desktop/src-tauri` 를 더했다(npm 은 작업 공간이라 루트 하나가 desktop/ 까지 본다). Zenyth-desktop 은 보관(archive)한다.

## §15. 엔진 패치 짝 — 안드로이드와 대조 (2026-11-30)

WASM 엔진(upstream `1387d113`)과 안드로이드 엔진(lowqen/Zenyth, upstream `3c94c2a9`)은 같은 변경을 패치 파일 두 벌로
둔다 — 기반 커밋과 SIMD 코드가 달라 한 파일로 둘 수 없다. 그동안은 한쪽을 고치고 다른 쪽에 옮기는 일을 사람이 기억했다.

- `tools/patches/android-pairs.json` 이 짝과 종류를 적는다: **same**(바뀐 줄이 같다 — db2 · db4 · P2-2 · P4-1 · A4),
  **adapted**(같은 변경을 다른 기반에 맞춘 것 — db1 · db5 · db6), **isa**(같은 생각을 다른 명령어로 — A1↔K1 · A3↔K2).
  짝이 없는 패치는 `web_only` · `android_only` 에 이유 없이 둘 수 없게 목록으로 적는다.
- `tools/ci/patch_pairs.py` 가 대조한다. same 은 +/- 줄이 같아야 하고, adapted · isa 는 기록한 해시가 그대로여야 한다 —
  한쪽을 고쳤으면 다른 쪽에 옮긴 뒤 `--update` 로 다시 기록한다.
- 돌리는 곳: 이 저장소 `engine-patches.yml`(패치가 바뀐 PR · 푸시, 매주 월요일), 안드로이드 `engine-source.yml`(그쪽 패치가
  바뀔 때 — 이 저장소 main 의 스크립트를 받아 돈다).

## §16. upstream 0.45.2 세기 측정 (2026-12-28)

웹 엔진을 upstream `1387d113` 에서 `79f5d56a`(0.45.2, 92커밋)로 올릴 가치가 있는지 먼저 쟀다. **통과.** 배포 엔진은 아직 그대로다.

- **사용자 결정(2026-12-28)**: 작업 브랜치에서 CI 대국으로 재고, Elo 95% 구간의 하한이 +20 을 넘을 때만 올린다. 결과를 보기 전에
  정했다. 구간은 쌍 단위와 개시 묶음 단위 가운데 낮은 하한을 쓴다.
- **방법**: 두 엔진 모두 **우리 패치 없이** `single-simd128-relaxed`(emsdk 6.0.13)로 빌드, 렌주, 균형 개시 60개를 색을 바꿔 두며
  2,400판, 1 스레드, 한 수 0.5초. 워크플로 `upstream-strength.yml` 은 브랜치 `engine/upstream-79f5d56a-strength` 에 있다.
- **결과(실행 52258804196)**: 1,038승 718무 644패, **Elo +57.6**. 95% 는 쌍 단위 +46.5 ~ +68.7, 개시 묶음 단위 +40.2 ~ +75.2.
  고장 · 시간 초과 0. NPS 80,737 → 85,113, 평균 깊이 18.23 → 18.67.
- **다시 돌린 묶음**: 첫 시도에서 17번 묶음(120판)이 러너 연결 끊김으로 실패해, 중간 Elo 를 보지 않고 그 묶음만 다시 돌렸다.
- **한계**: 배포 엔진에는 A1 · A3 · A4 속도 패치가 있어 이 차이가 그대로 옮겨 오지 않는다. 패치를 옮긴 뒤 배포판끼리 다시 재야 한다.
- **걸리는 것**: 그대로 얹히는 패치는 11개 중 p2-2 · w8 뿐이다. 새 DB 계층은 저장할 때 YXDB V2 로 바꾸고 db6 저널을 모른다.
  엔진이 바뀌면 봇 레이팅도 무효다(`봇-대국-설계.md`).

### 이식한 엔진 대국 (2026-12-29, Actions 실행 52504461965)

우리 패치와 지금 DB 코드를 0.45.2 에 옮기고 emsdk 7.0.1 로 빌드해 배포 엔진(`engine-1387d113-a6`)과 두었다. A3 은 upstream 이
같은 일을 더 넓게 해서 뺐다. 단일 스레드 relaxed, 수당 500ms, 2,400판.

- 새 엔진 941승 798무 661패, **Elo +40.7**. 95% 는 쌍 단위 +30.2 ~ +51.3, 개시 묶음 +24.0 ~ +57.6.
- 미리 정한 기준(95% 하한 +20 초과)을 **통과**. 고장 · 시간 초과 0.
- 초당 노드 86,835 → 89,659, 평균 깊이 18.54 → 19.34. 두 엔진이 서로의 .db 를 같게 읽었다.

### ZDB 저장소를 붙인 엔진 (2026-12-29)

브라우저 측정(Chromium 161 헤드리스, Celeron N4500, 817만 국면 표본, `bench/dbio/browser`, 한 번씩):

| | 지금 형식 | ZDB |
|---|---|---|
| 처음 열기(ZDB 는 변환 포함) | 10.2s, 힙 500MB | 39.6s, 힙 357MB |
| 다시 열기 | 10.3s, 힙 500MB | 1.8s, 힙 193MB |
| 파일 | 79.2MB | 9.2MB |
| 전체 저장 | 13.0s | 4.5s |
| 한 건 저장 + IndexedDB | 0.4 + 3.3ms | 0.2 + 2.0ms |
| 국면 하나 질의 | 0.80ms | 0.73ms |

폰(Galaxy A16, Android 브라우저 Chrome 159 계열, 같은 표본, 한 번씩, 2026-12-30):

| | 지금 형식 | ZDB |
|---|---|---|
| 처음 열기(ZDB 는 변환 포함) | 13.0s, 힙 500MB | 50.9s, 힙 357MB |
| 다시 열기 | 14.3s, 힙 500MB | 2.2s, 힙 193MB |
| 전체 저장 | 16.0s | 6.5s |
| 한 건 저장 + IndexedDB | 1.2 + 23.4ms | 0.8 + 22ms |

- 엔진의 DB 형식은 이름으로 고른다(설정은 그대로라 가중치 파일을 배포본과 같이 쓴다): `.zdb` 만 새 형식이고, 폴더의 `.db` 는 다른 프로그램도 쓰므로 지금 형식 그대로 둔다.
- 표본을 변환했다가 `.db` 로 내보내 푼 바이트 7억을 견주니, 시험으로 고친 기록 하나(4바이트)만 달랐다.
- 저장은 뒤에서 도는데 yixindb 의 `scan` 은 그사이 들어온 수정(`pendingOps`)을 보지 않는다. 전체 저장 직후 CSV 를 뽑으면 겹친 수정이
  CSV 에서만 빠지고, 다시 열면 그대로 있다. 형식 비교 시험은 엔진을 끝내고 다시 열어 CSV 를 뽑는다.
- yixindb 는 패스가 든 판에서 돌 자리가 같고 흑백 나눔만 다른 두 국면을 한 키로 본다. ZDB 는 나눠 둔다.

### 앱에 넣기 — 엔진 두 벌과 ZDB (2026-12-30, 작업 브랜치 `feat/analysis-engine-zdb`)

- **엔진 두 벌**(`src/engine/engine-set.ts`). 봇 대국은 레이팅을 잰 `engine-1387d113-a6`(`public/engine/`), 분석 · 리뷰 · 증명 · DB 는
  ZDB 를 붙인 새 엔진(처음 `79f5d56a`, 지금 `6d448614`, `public/engine/analysis/`). 가중치 `rapfi.data` 는 바이트까지 같아 하나를 같이 쓴다. pthread 가드가 번들마다
  글루를 고르므로 분석 엔진은 워커 진입점이 따로다(`engine-worker-analysis*.ts`). 검증은 `scripts/verify-engine.ts` 5번.
- **봇 엔진**(`bot-engine.ts`)은 대국 때 뜨고, 대국이 끝나 60초 놀면 내려간다. 대국을 시작하면 켜 둔 분석은 끈다. 이제 봇은 사용자의
  DB 와 해시를 보지 않는다. 데스크톱 네이티브는 예전처럼 엔진 하나를 같이 쓴다.
- **DB**. 브라우저 소스의 항목은 붙일 때 한 번 ZDB 로 옮긴다(`zdbEntry.ts` → 라이브러리 워커 → `zdb.wasm`, 소스 `bench/dbio/zdb/app.cpp`).
  만든 파일을 다시 열어 모든 기록을 원본과 대조하고, 그 사이 파일이 바뀌지 않았을 때만 바꿔 넣는다. 옮기지 않는 것: 폴더의 `.db`,
  접히지 않은 저널, 읽기 전용, 글자표 표시가 없는 옛 글, 메모리 부족. 이때는 yixindb 로 붙는다. 내려받기 · 병합 · 분리는 yixindb 로 푼다.
- **되돌리기 주의**: ZDB 로 옮긴 항목은 이 변경 전의 앱이 읽지 못한다. 배포를 되돌리려면 푸는 길을 남겨야 한다.
- 표본(817만 국면, 이 PC 의 Chromium, 실제 앱): 첫 붙이기(변환 포함) 35.0초, 새로고침 뒤 다시 붙기 3.6초(엔진 기동 포함),
  `.db` 내려받기 62.6초. 옮겼다 되돌린 파일은 8,171,741 레코드의 키와 값이 원본과 같다.
- 메모리(렌더러 private): 분석 엔진만 343MB, 봇 대국 중 487MB.

### 분석 엔진 0.45.3 (2026-12-31, Actions 실행 52916485290)

분석 엔진을 `6d448614`(0.45.3, 19커밋)와 emsdk 7.0.5 로 올렸다(`engine-6d448614-z1`). 봇 엔진은 그대로다.

- **사용자 결정(2026-12-31)**: 이번에는 대국으로 세기를 재지 않는다. 그래서 웹에서의 Elo 차이는 모른다. upstream 이 잰 렌주 15×15 는
  0.45.2 보다 STC +56.3, LTC +31.0(네이티브 리눅스).
- 우리가 쓰는 쪽의 변화: Mix9 갱신을 여러 수씩 묶기, 판 갱신 최적화, 막는 자리가 금수일 때 그 수를 돌려줄 수 있던 버그 수정.
  나머지는 MCTS 라 쓰지 않는다. DB 코드는 그대로다.
- 패치 7개는 내용이 같고 자리만 다시 맞췄다(`tools/patches/6d448614/`). 합성곱을 하는 곳은 여전히 `mixcommon.h` 세 군데라 a1 이 모두 덮는다.
- a1 을 뺀 6개를 얹은 네이티브 BENCH 는 upstream 과 해시 `9557e5ec` · 노드 2,274,477 이 같다. WASM 단일 스레드 두 변형도
  서로 같다(`3190038a`). DB 변환 왕복과 무작위 시험 150 씨앗 통과.
