/// <reference lib="webworker" />
import { ENGINE_MANIFESTS, bundleEngineSet, engineSetPath } from "./engine-set";

/**
 * 엔진 스레드(pthread) 쪽의 일 — 이 모듈은 **불러오는 순간** 가드를 판정한다(아래 «pthread 가드»). 엔진 워커
 * (`engine-worker.ts`)가 맨 먼저 불러, 엔진 스레드로 다시 열린 번들이 글루만 읽고 비키게 한다. 산출물 주소의 판
 * 표시와 데스크톱 셸의 blob 부트스트랩도 여기 있다.
 */

// ── pthread 가드 ─────────────────────────────────────────────────────
//
// 멀티 변형의 글루는 엔진 스레드마다 워커를 **자기 주소로** 연다:
//
//     ba && (_scriptName = self.location.href)          // 워커 안이면 = 이 번들의 주소
//     new Worker(_scriptName, { name: "em-pthread" })
//
// importScripts 로 읽힌 글루에게 self.location 은 **이 워커 번들**이다. 그래서 엔진
// 스레드마다 이 파일이 다시 열린다. 그때 호스트 코드(onmessage 등)를 걸면 글루의
// 부트스트랩(`isPthread && Rapfi()`)이 가로막혀 엔진이 영원히 무응답이 된다 — W0 에서
// 워커 구성이 실패한 원인이다(W0c 에서 확정). 이 판의 글루에는 주소를 바꿀
// `mainScriptUrlOrBlob` 가 없다.
//
// 해법: 이름이 em-pthread 면 **글루만 읽고 비킨다.** 글루 끝이 스레드를 세우고 제
// onmessage 를 건다. 이 파일의 나머지는 선언뿐이고 부작용(onmessage)은 맨 아래에서
// `IS_PTHREAD` 로 막는다.
//
// 글루 주소는 빌드 때 정해진 엔진 기본 경로로 만든다 — 엔진 스레드에게는 기동
// 메시지가 오지 않으므로 그것밖에 알 길이 없다. 클라이언트가 같은 기본값을 쓴다
// (`engine-client.ts`). 다른 경로로 띄우면 여기서 글루를 못 찾고, 기동 핸드셰이크가
// 시간을 넘겨 클라이언트가 단일 변형으로 물러선다.

/**
 * 엔진 산출물(글루 `.js` · `.wasm`) 주소에 붙이는 판 표시. `/engine/*` 는 `immutable` 로 1년 캐시되는데
 * 파일 이름에는 판이 없어서, 엔진을 올린 뒤에도 재방문 브라우저가 옛 글루 · wasm 을 새 가중치(`rapfi.data?v=<해시>`)와
 * 섞어 띄웠다 — upstream 1387d113 으로 올린 날 relaxed 멀티가 옛 엔진으로 새 classical 모델을 못 읽어 기동에 실패했다
 * (docs/engineering-notes.md §11). 릴리스 태그는 산출물이 바뀔 때마다 바뀌므로(태그 불변 규칙) 주소가 곧 판이다.
 * 매니페스트가 이 번들에 들어오므로 엔진을 올리면 워커 번들의 해시도 바뀐다.
 */
export const ENGINE_ASSET_VERSION: string = ENGINE_MANIFESTS[bundleEngineSet()].tag;

/** 엔진 산출물 주소에 판 표시를 붙인다. */
export function versionedEngineUrl(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}v=${encodeURIComponent(ENGINE_ASSET_VERSION)}`;
}

/** 엔진 스레드로 열렸는가. */
export const IS_PTHREAD =
  typeof self !== "undefined" && (self as unknown as { name?: string }).name === "em-pthread";

/**
 * 이 번들의 엔진 스레드가 읽을 멀티 변형. **번들마다 정해진다** — 엔진 스레드에게는 기동
 * 메시지가 오지 않고, 워커 주소도 바꿀 수 없으므로(`new Worker(new URL(…))` 는 빌드 때
 * 고정된다) 알 길이 이것뿐이다. relaxed 멀티는 제 진입점(`engine-worker-relaxed.ts`)을
 * 따로 두어 이 값을 먼저 심고 이 파일을 불러온다 — 그 번들의 엔진 스레드는 그 번들을
 * 다시 열므로 relaxed 글루를 읽는다.
 */
export function pthreadVariant(): string {
  return (
    (globalThis as { __RAPFI_PTHREAD_VARIANT__?: string }).__RAPFI_PTHREAD_VARIANT__ ??
    "multi-simd128"
  );
}

/**
 * 엔진 스레드가 읽힌 번들의 실제 주소. 보통은 `self.location.href` 지만, 데스크톱 셸에서는
 * 엔진 스레드가 blob 부트스트랩으로 열려 그 값이 `blob:` 이 된다 — 부트스트랩이 원래 주소를
 * `__RAPFI_PTHREAD_SCRIPT__` 에 심어 둔다(`installBlobPthreads`).
 */
function pthreadScriptUrl(): string {
  return (
    (globalThis as { __RAPFI_PTHREAD_SCRIPT__?: string }).__RAPFI_PTHREAD_SCRIPT__ ??
    self.location.href
  );
}

/** 멀티 변형 글루의 주소 — 엔진 스레드가 읽는다. */
export function pthreadGlueUrl(): string {
  const base = import.meta.env?.VITE_ENGINE_BASE_URL ?? "/engine/";
  return versionedEngineUrl(
    new URL(
      `${base}${engineSetPath(bundleEngineSet())}rapfi-${pthreadVariant()}.js`,
      pthreadScriptUrl(),
    ).href,
  );
}

if (IS_PTHREAD) importScripts(pthreadGlueUrl());

// ── 데스크톱 셸: 엔진 스레드를 blob 부트스트랩으로 연다 ─────────────────
//
// Tauri(WebView2)의 `https://tauri.localhost` 에서는 **워커 안에서** 같은 출처 주소로
// 중첩 워커를 열면 스크립트를 읽지 못하고 error 이벤트만 난다(2026-11-08 실측 — 같은
// 워커의 fetch 는 200, blob 주소로 연 중첩 워커는 COI 를 유지한 채 importScripts 가 된다).
// 그래서 멀티 변형이 기동 중 «워커 오류»로 단일 변형으로 물러섰다.
//
// 해법: 글루가 엔진 스레드를 열 때(`name: "em-pthread"`) 주소를 blob 부트스트랩으로 바꾼다.
// 부트스트랩은 원래 주소를 심고 그 번들을 importScripts 할 뿐이다 — 번들은 위 가드대로
// 글루만 읽고 비킨다. 웹 배포에는 쓰지 않는다: 그쪽 CSP(`worker-src 'self'`)가 blob 워커를
// 막고, 애초에 필요가 없다.

/** 엔진 스레드를 blob 부트스트랩으로 열어야 하는 셸인가(데스크톱 셸의 출처). */
export function needsBlobPthreads(href: string): boolean {
  try {
    return new URL(href).hostname === "tauri.localhost";
  } catch {
    return false;
  }
}

/** 엔진 스레드용 blob 부트스트랩 소스. */
export function pthreadBootstrapSource(scriptUrl: string): string {
  const u = JSON.stringify(scriptUrl);
  return `self.__RAPFI_PTHREAD_SCRIPT__=${u};importScripts(${u});`;
}

/** `self.Worker` 를 감싸 em-pthread 워커만 blob 부트스트랩으로 연다. 한 번만 감싼다. */
export function installBlobPthreads(scope: { Worker: typeof Worker; location: { href: string } }) {
  const Native = scope.Worker as typeof Worker & { __rapfiBlob?: true };
  if (Native.__rapfiBlob) return;
  const boots = new Map<string, string>(); // 번들 주소 → blob 주소(엔진 스레드마다 새로 만들지 않는다)
  const Wrapped = function (url: string | URL, opts?: WorkerOptions) {
    if (opts?.name !== "em-pthread") return new Native(url, opts);
    const abs = new URL(String(url), scope.location.href).href;
    let boot = boots.get(abs);
    if (!boot) {
      boot = URL.createObjectURL(
        new Blob([pthreadBootstrapSource(abs)], { type: "text/javascript" }),
      );
      boots.set(abs, boot);
    }
    return new Native(boot, opts);
  } as unknown as typeof Worker & { __rapfiBlob?: true };
  Wrapped.prototype = Native.prototype;
  Wrapped.__rapfiBlob = true;
  scope.Worker = Wrapped;
}
