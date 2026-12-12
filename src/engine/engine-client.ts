import { DEFAULT_SIZE } from "../core/model/move";
import type { Move } from "../core/model/move";
import {
  EMPTY_SNAPSHOT,
  fromSerializable,
  type AnalysisSnapshot,
  type BootPhase,
  type EngineCommand,
  type EngineStatus,
  type FromWorker,
  type Placement,
  type SearchEndReason,
  type FsOp,
  type NativeEngineSpec,
  type ToWorker,
  type WeightsSpec,
} from "./engine-types";
import {
  NativeTransport,
  WasmTransport,
  nativeAvailable,
  parseRemoteAddress,
  nativeBridge,
  type EngineTransport,
  type NativeBridge,
} from "./engine-transport";
import engineManifest from "./engine-manifest.json";
import { t } from "../i18n/i18n";

/**
 * 메인 스레드에서 엔진을 다루는 유일한 창구.
 *
 * 화면은 이 클래스만 본다 — 워커도 Emscripten 도 프로토콜 문자열도 모른다.
 * 그래야 W0c 에서 멀티스레드가 살아났을 때 바뀌는 곳이 여기 하나가 된다.
 */

// ── 브라우저가 이 엔진을 돌릴 수 있는가 ──────────────────────────────
//
// **WASM SIMD 가 하한선이다.** 비SIMD 변형은 이 엔진 커밋에서 빌드되지 않는다 —
// `eval/mix10nnue.cpp:256` 의 `static_assert(InstType != SCALAR)` 가 스칼라 백엔드를
// 거부하고 그 파일은 CORE_SOURCES 에 무조건 들어간다. 하향할 변형이 없으므로
// SIMD 가 없으면 안내 화면으로 끝낸다.

/**
 * SIMD 프로브.
 *
 * 처음 쓴 바이트열은 함수 타입을 `() -> v128` 로 선언해 놓고 본문에서 `drop` 해
 * 검증에 실패했다 — 헤드리스 Chromium 이 `simd:false` 를 보고하는데 엔진은 그
 * 자리에서 `WASM_SIMD` 로 잘 돌아 한동안 헤맸다. 타입은 `() -> ()` 여야 한다.
 */
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 9, 1, 7, 0, 65, 0, 253, 15, 26,
  11,
]);

/**
 * relaxed SIMD 프로브 — `() -> v128` 함수가 `i8x16.relaxed_swizzle`(0xfd 0x100) 을 쓴다.
 * wasm-feature-detect 의 `relaxedSimd()` 와 같은 바이트열이다. 명령을 모르는 엔진은
 * 검증에서 거짓을 낸다(Chromium 114+ 참, Firefox·Safari 는 아직 거짓).
 */
export const RELAXED_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15,
  65, 2, 253, 15, 253, 128, 2, 11,
]);

/**
 * 엔진 변형. `-relaxed` 는 `-mrelaxed-simd` 빌드다 — 같은 소스에서 NPS +23%, BENCH 해시·
 * 노드 수 동일(docs/engineering-notes.md §3 G0). relaxed 명령은 명세상 **구현 정의**라
 * 기동 뒤 예열 탐색까지 통과해야 쓴다(워커 `warmup`). 실패하면 일반 SIMD 로 물러선다.
 */
export type EngineVariant =
  | "multi-simd128-relaxed"
  | "multi-simd128"
  | "single-simd128-relaxed"
  | "single-simd128"
  /** 데스크톱 Z3 — 셸이 띄운 로컬 Rapfi 프로세스(사이드카). */
  | "native"
  /** 데스크톱 Z3 — 셸이 TCP 로 붙은 원격 Rapfi(지금 `engine_bak.exe` 프록시가 하는 일). */
  | "remote";

/** 셸 너머의 엔진인가(데스크톱 Z3). 이 둘은 WASM 이 아니다 — 가중치 · 예열 · relaxed 를 모른다. */
export type NativeVariant = Extract<EngineVariant, "native" | "remote">;
export const isNativeVariant = (v: EngineVariant | null | undefined): v is NativeVariant =>
  v === "native" || v === "remote";

export const isMultiVariant = (v: EngineVariant | null | undefined): boolean =>
  v?.startsWith("multi") ?? false;
export const isRelaxedVariant = (v: EngineVariant | null | undefined): boolean =>
  v?.endsWith("-relaxed") ?? false;
/** 엔진이 제 스레드에서 도는가 — 멀티 변형과 네이티브. `thread_num` 을 1 로 묶지 않는다. */
export const isThreadedVariant = (v: EngineVariant | null | undefined): boolean =>
  isMultiVariant(v) || isNativeVariant(v);

/**
 * 시도할 변형의 순서 — 앞에서부터 띄워 보고, 기동(핸드셰이크·예열)에 실패하면 다음으로.
 *
 *   relaxed 멀티 → 멀티 → relaxed 단일 → 단일
 *
 * relaxed 가 먼저인 것은 빠르기 때문이고, 같은 스레드 방식 안에서 relaxed → 일반 순으로
 * 물러서는 것은 relaxed 만의 문제(구현 정의 명령)면 스레드를 포기할 까닭이 없어서다.
 */
export function planVariants(o: {
  simd: boolean;
  relaxed: boolean;
  threads: boolean;
}): EngineVariant[] {
  if (!o.simd) return [];
  const out: EngineVariant[] = [];
  if (o.threads) {
    if (o.relaxed) out.push("multi-simd128-relaxed");
    out.push("multi-simd128");
  }
  if (o.relaxed) out.push("single-simd128-relaxed");
  out.push("single-simd128");
  return out;
}

/**
 * 사용자가 고른 엔진 — 상단 바와 설정의 「엔진」 드롭다운.
 *
 *   - `auto`    환경이 허락하는 가장 빠른 것부터(`planVariants` 순서 그대로)
 *   - `multi`   멀티스레드(pthread). relaxed 를 알면 relaxed 멀티가 먼저다
 *   - `relaxed` 단일 스레드 · relaxed SIMD
 *   - `simd`    단일 스레드 · 일반(Standard) SIMD — 가장 넓게 도는 하한선
 *
 * 고른 것이 기동에 실패하면 **더 낮은 쪽으로** 물러선다(멀티 → 단일, relaxed → 일반).
 * 고른 것을 이 환경에서 아예 못 쓰면 쓸 수 있는 가장 가까운 것으로 띄우고 까닭을 남긴다.
 */
export type EnginePreference =
  "auto" | "multi" | "relaxed" | "simd" | "native" | `native-${NativeBuild}` | "remote";

/**
 * 데스크톱이 동봉한 공식 Rapfi 의 Windows 빌드 — 빠른 순. 셸 `BUILDS`(`desktop/src-tauri/src/engine.rs`)와 같은
 * id · 같은 순서다(desktop/tests/tauri-config.test.ts 가 대조). SSE 는 하한선이라 어느 x64 CPU 에서나 돈다.
 */
export const NATIVE_BUILDS = ["avx512vnni", "avx512", "avxvnni", "avx2", "sse"] as const;
export type NativeBuild = (typeof NATIVE_BUILDS)[number];

/** 셸이 알려 주는 동봉 빌드 하나(`engine.rs` `BuildInfo`). */
export interface NativeBuildInfo {
  id: NativeBuild;
  file: string;
  /** 이 CPU 가 돌릴 수 있는가. */
  supported: boolean;
  /** 설치 폴더 `engine/` 에 파일이 있는가. */
  present: boolean;
}

/** `engine.rs` `BuildsReport` — 동봉 빌드 전부(빠른 순)와 «자동»이 고를 빌드. */
export interface NativeBuilds {
  builds: NativeBuildInfo[];
  auto: NativeBuild | null;
  engineDir: string;
}

/**
 * 네이티브 · 원격은 데스크톱(Z3)에서만 고를 수 있다. **데스크톱에는 WASM 이 없다** — 셸이 띄우는 네이티브
 * Rapfi 가 엔진의 전부이고, `native` 는 이 CPU 가 돌리는 가장 빠른 빌드, `native-<빌드>` 는 그 빌드를 고정한다.
 * 원격이 실패하면(서버가 꺼져 있으면) 로컬 네이티브(자동)로 물러선다. 웹은 거꾸로 WASM 넷만 보인다.
 */
export const ENGINE_PREFERENCES: readonly EnginePreference[] = [
  "auto",
  "multi",
  "relaxed",
  "simd",
  "native",
  ...NATIVE_BUILDS.map((b) => `native-${b}` as const),
  "remote",
];

export const isNativePreference = (p: EnginePreference): boolean =>
  p === "native" || p === "remote" || p.startsWith("native-");

/** 고른 엔진이 띄울 셸 변형 — WASM 선택이면 null. */
export const nativeVariantOf = (p: EnginePreference): NativeVariant | null =>
  p === "remote" ? "remote" : isNativePreference(p) ? "native" : null;

/** 고른 엔진이 고정한 동봉 빌드 — `native`(자동) · 원격 · WASM 이면 null. */
export const nativeBuildOf = (p: EnginePreference): NativeBuild | null =>
  p.startsWith("native-") ? (p.slice("native-".length) as NativeBuild) : null;

export const isEnginePreference = (v: unknown): v is EnginePreference =>
  typeof v === "string" && (ENGINE_PREFERENCES as readonly string[]).includes(v);

/**
 * 고른 엔진으로 시도할 변형 순서와, 고른 것을 그대로 못 쓸 때의 까닭.
 * `variants` 는 이 환경에서 쓸 수 있는 변형(`Capabilities.variants`, 빠른 순)이다.
 */
export function planOrder(
  variants: readonly EngineVariant[],
  pref: EnginePreference,
): { order: EngineVariant[]; note: string | null } {
  const wasm = variants.filter((v) => !isNativeVariant(v));
  const multis = wasm.filter((v) => isMultiVariant(v));
  const singles = wasm.filter((v) => !isMultiVariant(v));
  const native = nativeVariantOf(pref);
  // 원격이 안 되면 이 컴퓨터의 엔진(자동 빌드)으로 — 고정 빌드가 안 되면 까닭을 그대로 보인다(고른 것이 따로 있다).
  if (native === "remote") return { order: ["remote", "native", ...wasm], note: null };
  if (native) return { order: ["native", ...wasm], note: null };
  switch (pref) {
    case "auto":
      return { order: [...wasm], note: null };
    case "multi":
      return multis.length
        ? { order: [...multis, ...singles], note: null }
        : {
            order: singles,
            note: t("이 환경에서는 멀티스레드를 쓸 수 없어 단일 스레드로 띄웠습니다"),
          };
    case "relaxed":
      return singles.includes("single-simd128-relaxed")
        ? { order: singles, note: null }
        : {
            order: singles,
            note: t("이 브라우저에서는 relaxed SIMD 를 쓸 수 없어 Standard SIMD 로 띄웠습니다"),
          };
    default:
      return { order: singles.filter((v) => v === "single-simd128"), note: null };
  }
}

/** 드롭다운의 각 항목을 이 환경에서 고를 수 있는가 — 못 고르면 그 까닭. */
export function preferenceBlocker(caps: Capabilities, pref: EnginePreference): string | null {
  if (isNativePreference(pref)) return caps.native ? null : t("데스크톱 앱에서만 쓸 수 있습니다");
  if (caps.native) return t("데스크톱 앱은 네이티브 엔진만 씁니다");
  if (!caps.simd) return caps.note;
  switch (pref) {
    case "multi":
      return caps.threads ? null : caps.threadsNote;
    case "relaxed":
      if (caps.variants.includes("single-simd128-relaxed")) return null;
      return caps.relaxedSimd
        ? t("주소의 ?relaxed=0 으로 relaxed SIMD 를 꺼 두었습니다")
        : t("이 브라우저는 WebAssembly relaxed SIMD 를 지원하지 않습니다");
    default:
      return null;
  }
}

export interface Capabilities {
  simd: boolean;
  /** WebAssembly relaxed SIMD 를 검증하는가. */
  relaxedSimd: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  hardwareConcurrency: number | null;
  /**
   * 이 환경에서 **먼저 시도할** 변형. `null` 이면 엔진을 돌릴 수 없다.
   * 멀티를 골라도 기동에 실패하면 클라이언트가 단일로 물러선다(`EngineClient.start`).
   */
  variant: EngineVariant | null;
  /** 기동에 실패하면 차례로 물러설 순서(첫 항목이 `variant`). `planVariants` 참고. */
  variants: EngineVariant[];
  /** 멀티스레드 변형을 쓸 수 있는 환경인가. */
  threads: boolean;
  /** 멀티를 못 쓰는 까닭(화면이 그대로 말한다). 쓸 수 있으면 null. */
  threadsNote: string | null;
  note: string | null;
  /** 셸 너머의 엔진(`native` · `remote`)을 고를 수 있는가 — 데스크톱 Z3. 참이면 WASM 은 없다(`variants` 가 빈다). */
  native: boolean;
}

/**
 * 데스크톱의 능력표 — WASM 을 아예 싣지 않는다(셸 CI 가 `dist/engine` 을 뺀다). 엔진은 셸이 띄우는 네이티브
 * Rapfi 하나이고 제 스레드로 돈다. `note` 는 WASM 선택(옛 설정)을 왜 못 쓰는지다.
 */
export function desktopCapabilities(): Capabilities {
  return {
    simd: false,
    relaxedSimd: false,
    crossOriginIsolated: typeof crossOriginIsolated === "boolean" ? crossOriginIsolated : false,
    sharedArrayBuffer: typeof SharedArrayBuffer === "function",
    hardwareConcurrency:
      typeof navigator === "undefined" ? null : (navigator.hardwareConcurrency ?? null),
    variant: null,
    variants: [],
    threads: true,
    threadsNote: null,
    native: true,
    note: t("데스크톱 앱은 네이티브 엔진만 씁니다"),
  };
}

/**
 * 멀티 변형의 조건 — W0c 에서 잰 그대로다(`docs/engineering-notes.md` §1 C1 · C2):
 *   - WebAssembly SIMD (두 변형 모두의 하한)
 *   - `crossOriginIsolated` — COOP/COEP 헤더가 붙어야 켜진다. 없으면 멀티 엔진은
 *     세 브라우저 모두 **무응답**이었다(대조군).
 *   - `SharedArrayBuffer` · `Atomics` — pthread 의 메모리와 깨우기
 *
 * `?engine=single|multi` 로 강제할 수 있다(진단용). 멀티를 강제해도 조건이 안 되면
 * 기동 핸드셰이크가 실패해 단일로 물러선다.
 */
export function detectCapabilities(): Capabilities {
  if (nativeAvailable()) return desktopCapabilities();
  let simd: boolean;
  try {
    simd = WebAssembly.validate(SIMD_PROBE);
  } catch {
    simd = false;
  }
  // relaxed 는 SIMD 위에만 선다. 검증이 던지는 오래된 엔진도 있어 거짓으로 받는다.
  // `?relaxed=0` 으로 끌 수 있다(진단용 — relaxed 가 의심스러울 때 대조).
  let relaxedSimd: boolean;
  try {
    relaxedSimd = simd && WebAssembly.validate(RELAXED_SIMD_PROBE);
  } catch {
    relaxedSimd = false;
  }
  const relaxedOff = queryParam("relaxed") === "0";
  const isolated = typeof crossOriginIsolated === "boolean" ? crossOriginIsolated : false;
  const sab = typeof SharedArrayBuffer === "function" && typeof Atomics === "object";
  const forced = forcedVariant();

  let threadsNote: string | null = null;
  if (!simd) threadsNote = t("WebAssembly SIMD 가 없습니다");
  else if (forced === "single")
    threadsNote = t("주소의 ?engine=single 로 단일 스레드를 골랐습니다");
  else if (!isolated) {
    threadsNote = t(
      "교차 출처 격리(COOP/COEP 헤더)가 꺼져 있어 멀티스레드를 쓸 수 없습니다. 헤더를 붙일 수 없는 호스팅(GitHub Pages 등)이거나 개발 서버 설정이 빠졌습니다",
    );
  } else if (!sab) threadsNote = t("이 브라우저는 SharedArrayBuffer 를 허용하지 않습니다");
  const threads = threadsNote === null || (simd && forced === "multi");
  const variants = planVariants({ simd, relaxed: relaxedSimd && !relaxedOff, threads });

  return {
    simd,
    relaxedSimd,
    crossOriginIsolated: isolated,
    sharedArrayBuffer: sab,
    hardwareConcurrency:
      typeof navigator === "undefined" ? null : (navigator.hardwareConcurrency ?? null),
    variant: variants[0] ?? null,
    variants,
    threads,
    threadsNote: threads ? null : threadsNote,
    native: false,
    note: simd
      ? null
      : t(
          "이 브라우저는 WebAssembly SIMD 를 지원하지 않아 엔진을 실행할 수 없습니다. Chrome/Edge 97+, Firefox 102+, Safari 16.4+ 가 필요합니다.",
        ),
  };
}

function queryParam(name: string): string | null {
  try {
    return typeof location === "undefined" ? null : new URLSearchParams(location.search).get(name);
  } catch {
    return null;
  }
}

function forcedVariant(): "single" | "multi" | null {
  const q = queryParam("engine");
  return q === "single" || q === "multi" ? q : null;
}

/**
 * 공유 가중치의 위치와 기대값 — 빌드가 낸 `engine-manifest.json`(릴리스와 같은 짝으로
 * 커밋된다). URL 에 해시 앞자리를 붙여 **버전마다 다른 주소**가 되게 한다 — 엔진 파일은
 * `immutable` 로 1년 캐시되므로(public/_headers) 같은 주소에 새 내용을 두면 옛 것이 나온다.
 */
export function weightsSpec(engineBaseUrl: string, origin: string): WeightsSpec | null {
  const d = engineManifest.data;
  if (!d?.file || !d.sha256 || !d.size) return null;
  return {
    url: new URL(`${engineBaseUrl}${d.file}?v=${d.sha256.slice(0, 16)}`, origin).href,
    size: d.size,
    sha256: d.sha256,
  };
}

/** 기동이 끝나고 알게 된 것 — 실제로 뜬 변형과 그 까닭. */
export interface BootInfo {
  variant: EngineVariant;
  threaded: boolean;
  maxThreads: number | null;
  /** 앞선 변형을 시도했다가 물러섰다면 그 까닭. */
  fallbackReason: string | null;
  /** 가중치를 어디서 얻었나(캐시·네트워크·글루)와 걸린 시간. */
  weights: { source: "cache" | "network" | "glue"; ms: number };
  /** 기동 때 돈 예열 탐색의 시간. 건너뛰었으면 null. */
  warmupMs: number | null;
  /**
   * 기동 메시지에 실려 **예열 전에** 엔진에 들어간 설정(`EngineOptions.bootSettings`).
   * 엔진 스토어가 이것을 「이미 보냄」으로 적어 두어 기동 뒤에 같은 값을 다시 보내지 않는다.
   */
  settings: readonly EngineCommand[];
  /**
   * 떠 있던 멀티 엔진이 멈춰 **다시 띄운** 것인가. 참이면 엔진 스토어가 설정을 다시
   * 보내고 켜 둔 분석을 잇는다(처음 기동은 스토어의 `start` 가 그 일을 한다).
   */
  recovered: boolean;
}

// ── 클라이언트 ───────────────────────────────────────────────────────

export interface EngineEvents {
  onStatus?: (s: EngineStatus) => void;
  onSnapshot?: (s: AnalysisSnapshot) => void;
  onConsole?: (lines: readonly string[]) => void;
  onBestMove?: (moves: readonly Move[]) => void;
  onForbid?: (cells: readonly Move[]) => void;
  onError?: (message: string) => void;
  /**
   * **가장 최근** 요청의 탐색이 끝났다. 밀려난 탐색의 끝은 여기로 오지 않는다 —
   * 뒤이은 탐색이 이미 돌고 있기 때문이다.
   */
  onSearchDone?: (mode: "analyze" | "move", reason: SearchEndReason) => void;
  /** 오프닝 협상 응답. 대국 상태 기계가 받는다(W4). */
  onOpening?: (r: OpeningResponse) => void;
  /** 엔진이 떴다 — 어느 변형으로, 물러섰다면 왜. */
  onBooted?: (info: BootInfo) => void;
  /** 기동이 어느 단계인가(로딩 표시용). 멈춘 멀티 엔진을 다시 띄울 때도 온다. */
  onBootPhase?: (phase: BootPhase, variant: EngineVariant) => void;
  /** yixindb 가 말한 줄(W8) — `DATABASE ONE …` · `DATABASE …` · `Saved database file …`. */
  onDbLine?: (text: string) => void;
}

/** 엔진 메모리 FS 요청의 답(W8). */
export interface FsResult {
  ok: boolean;
  bytes?: Uint8Array;
  error?: string;
  /** 본 파일의 정체 — 다음 `save` 의 `knownBase` 로 돌려준다(A7). */
  sig?: string;
  /** `<path>.journal` 의 바이트(db6 저널). */
  journal?: Uint8Array;
  /** 저널 파일이 없다. */
  journalGone?: boolean;
  /** 네이티브 · 원격 엔진이 제 폴더의 파일에 저장했다 — 바이트 없음(데스크톱 Z4). */
  native?: boolean;
}

export interface EngineOptions extends EngineEvents {
  engineBaseUrl?: string;
  sliceMs?: number;
  size?: number;
  /** 기동 예열 탐색(ms). 0 이면 건너뛴다. 기본 `VITE_ENGINE_WARMUP_MS` 또는 400. */
  warmupMs?: number;
  /**
   * 띄울 변형에 맞춘 기동 설정(`INFO thread_num`·`hash_size` …). 변형마다 다시 묻는다 —
   * 멀티에서 단일로 물러서면 스레드 수가 1 이 되어야 하기 때문이다. 워커가 START 뒤·예열
   * 전에 보내므로 예열이 확정된 스레드 수에서 한 번만 돈다.
   */
  bootSettings?: (variant: EngineVariant) => readonly EngineCommand[];
  /**
   * 네이티브 엔진의 자리(데스크톱 Z3) — 띄울 때마다 묻는다(설정에서 바뀔 수 있다). 글이면 띄울 수 없는 까닭이다
   * (원격 주소 형식 오류 등) — 그 변형은 실패로 치고 다음으로 물러선다.
   */
  nativeSpec?: (variant: NativeVariant) => NativeEngineSpec | string;
  /**
   * 네이티브 엔진이 뜰 규칙(`INFO RULE` 번호) — 띄울 때마다 묻는다. WASM 은 묻지 않고 언제나 렌주다
   * (`.data` 에 렌주 가중치만 있다). 데스크톱 Z4.
   */
  rule?: () => 0 | 1 | 4;
  /** 시험용 — 전송을 갈아 끼운다. 없으면 워커(WASM) · 셸(네이티브)을 띄운다. */
  transport?: (variant: EngineVariant) => EngineTransport;
}

/**
 * 네이티브 엔진의 기동 핸드셰이크 한도. 이 기기(Celeron 2코어)에서 로컬 Rapfi 는 첫 OK 까지 9.5초 걸렸고
 * (계획 §9.2 — 8GB 해시 할당 실패 · 가중치 로딩), 원격은 VPN 지연이 더해진다.
 */
const NATIVE_HANDSHAKE_MS = 60_000;

/**
 * 예열 탐색의 기본 길이. 가중치 풀기(첫 탐색에서 일어난다)는 이와 따로 들고, 이 시간은
 * 뜨거운 함수들이 TurboFan 으로 승격될 만큼만 — 사용자에게는 「기동 중」이 그만큼 길어진다.
 */
const DEFAULT_WARMUP_MS = 400;

/** 협상 응답 세 갈래만 골라 낸 것 — 화면과 상태 기계가 이 타입으로 받는다. */
export type OpeningResponse = Extract<FromWorker, { type: "opening" }>["response"];

const env = import.meta.env;

/** 기동 중에 엔진을 내려(`terminate`) 그 기동이 버려졌다. 오류가 아니다. */
export class BootAbortedError extends Error {
  constructor(why = t("엔진 기동을 취소했습니다")) {
    super(why);
    this.name = "BootAbortedError";
  }
}

export class EngineClient {
  /** 지금 엔진에 닿는 길(워커 · 셸). 기동 전 · 내린 뒤에는 null. */
  private worker: EngineTransport | null = null;
  /** 셸 연결 — 네이티브 변형을 띄울 때 한 번 기다려 받는다. */
  private bridge: NativeBridge | null = null;
  private status: EngineStatus = "idle";
  private snapshot: AnalysisSnapshot = EMPTY_SNAPSHOT;
  private readyResolvers: (() => void)[] = [];
  /** 마지막으로 보낸 탐색 요청의 번호. `searchDone` 이 이것과 같을 때만 「대기」다. */
  private searchSeq = 0;
  /**
   * 봇의 후보 읽기(`botSearch`) 하나. 그 탐색의 스냅샷 · 끝은 화면 사건으로 흘리지 않고 여기로만 받는다 —
   * 봇이 무엇을 읽었는지가 판 위의 분석 표시로 새면 안 된다.
   */
  private botPending: {
    id: number;
    last: AnalysisSnapshot | null;
    done: (s: AnalysisSnapshot | null) => void;
  } | null = null;
  /**
   * 나간 금수 질의(`YXSHOWFORBID`)의 줄. 엔진은 질의 순서대로 답하므로 답 하나가 줄 머리 하나에 맞는다. 봇의
   * 질의(`botForbidden`)는 받는 쪽이 있고 그 답은 화면 사건(`onForbid`)으로 흘리지 않는다 — 대국 판의 금수가
   * 분석 판에 그려지면 안 된다. 보드의 질의(`send`)는 `null` 자리이고 답은 화면 사건으로 간다.
   */
  private forbidQueue: (((cells: readonly Move[] | null) => void) | null)[] = [];
  /**
   * 기동 세대. `terminate` 가 올린다 — 그 전에 시작된 기동은 결과를 버리고 조용히 끝난다.
   * 없으면 기동 중에 엔진을 바꿀 때(변형 전환) 옛 기동이 120초 뒤 시간 초과로 깨어나
   * 다음 변형을 **새로** 띄운다 — 아무도 붙잡지 않은 워커가 하나 더 생긴다.
   */
  private generation = 0;
  /** 지금 기다리는 기동을 곧바로 끝낸다(`terminate` 가 부른다). */
  private abortBoot: (() => void) | null = null;

  readonly capabilities: Capabilities = detectCapabilities();
  readonly engineBaseUrl: string;
  readonly sliceMs: number;
  readonly size: number;
  readonly warmupMs: number;

  constructor(private readonly events: EngineOptions = {}) {
    this.engineBaseUrl = events.engineBaseUrl ?? env.VITE_ENGINE_BASE_URL ?? "/engine/";
    this.sliceMs = events.sliceMs ?? Number(env.VITE_ENGINE_SLICE_MS ?? 500);
    this.size = events.size ?? DEFAULT_SIZE;
    this.warmupMs = events.warmupMs ?? Number(env.VITE_ENGINE_WARMUP_MS ?? DEFAULT_WARMUP_MS);
  }

  get currentStatus(): EngineStatus {
    return this.status;
  }
  get lastSnapshot(): AnalysisSnapshot {
    return this.snapshot;
  }

  private setStatus(s: EngineStatus) {
    if (this.status === s) return;
    this.status = s;
    this.events.onStatus?.(s);
    if (s === "ready") {
      const rs = this.readyResolvers;
      this.readyResolvers = [];
      for (const r of rs) r();
    }
  }

  /** 실제로 떠 있는 변형. 뜨기 전에는 null. */
  get runningVariant(): EngineVariant | null {
    return this.variant;
  }

  /**
   * 엔진을 띄운다. 돌릴 변형이 없으면(SIMD 미지원) 그 사실을 던진다.
   *
   * **`capabilities.variants` 의 순서대로 시도하고, 실패하면 다음으로 물러선다**
   * (relaxed 멀티 → 멀티 → relaxed 단일 → 단일). 멀티의 실패는 대개 조용하다 — pthread 를
   * 세우지 못하면 명령에 영원히 답이 없다(W0). 그래서 워커가 기동 핸드셰이크(START → OK)
   * 와 예열 탐색에 한도를 두고 넘기면 `fatal` 을 올리며, 여기서 그 워커를 버리고 다음
   * 변형으로 새로 띄운다. relaxed 가 이 기기에서 이상하면(글루·wasm 을 못 읽거나 예열에서
   * 멈추면) 같은 방식으로 일반 SIMD 로 간다. 가중치는 캐시에서 다시 쓰므로 물러설 때 다시
   * 받지 않는다(`weights-cache.ts`).
   *
   * `preference` 는 사용자가 고른 엔진이다(`planOrder`). 고른 것을 그대로 못 쓰면 그
   * 까닭이 `fallbackReason` 으로 간다.
   *
   * 기동 중에 `terminate` 가 오면 **조용히 그만둔다** — `BootAbortedError` 로 거부하되
   * 오류·상태 이벤트를 내지 않고 다음 변형도 띄우지 않는다.
   */
  async start(preference: EnginePreference = "auto"): Promise<void> {
    // 데스크톱에는 WASM 이 없다 — 옛 설정의 WASM 선택은 네이티브 자동으로 읽는다.
    if (this.capabilities.native && !isNativePreference(preference)) preference = "native";
    const wantNative = isNativePreference(preference);
    const native = wantNative && this.capabilities.native;
    const best = this.capabilities.variant;
    if (!best && !native) throw new Error(this.capabilities.note ?? t("엔진을 실행할 수 없습니다"));
    if (this.booting) return this.booting;
    if (this.worker) return this.whenReady();

    // 네이티브를 골랐는데 셸이 없으면(웹에 데스크톱 설정을 들여온 경우) 자동으로 띄우고 까닭을 남긴다.
    const plan = planOrder(this.capabilities.variants, wantNative && !native ? "auto" : preference);
    if (wantNative && !native) plan.note = preferenceBlocker(this.capabilities, preference);
    const order = plan.order.length ? plan.order : [...this.capabilities.variants];
    const gen = this.generation;
    this.setStatus("starting");
    const booting = (async () => {
      let fallbackReason: string | null = plan.note;
      for (const variant of order) {
        try {
          if (isNativeVariant(variant) && !this.events.transport) {
            this.bridge ??= await nativeBridge();
            if (gen !== this.generation) throw new BootAbortedError();
          }
          const settings = this.bootSettingsFor(variant);
          const booted = await this.spawn(variant, settings);
          if (gen !== this.generation) throw new BootAbortedError();
          this.variant = variant;
          this.setStatus("ready");
          this.events.onBooted?.({
            variant,
            threaded: booted.threaded,
            maxThreads: booted.maxThreads,
            fallbackReason,
            recovered: false,
            weights: booted.weights,
            warmupMs: booted.warmupMs,
            settings,
          });
          return;
        } catch (e) {
          // 엔진을 내렸다(변형 전환 등) — 이 기동은 더 볼 것이 없다. 워커는 `terminate` 가 치웠다.
          if (gen !== this.generation || e instanceof BootAbortedError) {
            throw e instanceof BootAbortedError ? e : new BootAbortedError();
          }
          this.worker?.terminate();
          this.worker = null;
          const why = e instanceof Error ? e.message : String(e);
          if (variant === order.at(-1)) {
            this.events.onError?.(why);
            this.setStatus("error");
            throw e instanceof Error ? e : new Error(why);
          }
          // 다음 변형으로 — 이 사실은 콘솔과 화면에 남긴다(조용히 느려지면 원인을 모른다).
          const next = order[order.indexOf(variant) + 1];
          fallbackReason = t("{v} 기동 실패: {why}", { v: variant, why });
          this.events.onConsole?.([
            `! ${t("{v} 기동 실패, {next} 로 물러섭니다: {why}", { v: variant, next: next ?? "", why })}`,
          ]);
        }
      }
    })().finally(() => {
      if (this.booting === booting) this.booting = null;
    });
    this.booting = booting;
    return booting;
  }

  private variant: EngineVariant | null = null;
  private booting: Promise<void> | null = null;

  /** 이 변형으로 띄울 때 예열 전에 보낼 설정. */
  private bootSettingsFor(variant: EngineVariant): readonly EngineCommand[] {
    return this.events.bootSettings?.(variant) ?? [];
  }

  /**
   * 떠 있던 멀티 엔진이 멈췄을 때 — 그 워커(와 엔진 스레드들)를 버리고 단일 스레드
   * 엔진을 새로 띄운다. 사용자에게는 「기동 중」이 잠깐 보이고 분석이 이어진다
   * (엔진 스토어가 `recovered` 를 보고 잇는다). 해시와 도는 탐색은 잃는다.
   *
   * 대국에서 엔진이 제 수를 생각하던 중이었다면 그 수는 오지 않는다 — 대국 쪽 감시견
   * (시간제)이나 사용자의 무르기·지금 두기가 판을 푼다.
   */
  private async recoverToSingle(reason: string): Promise<void> {
    this.failBotWaiters();
    this.worker?.terminate();
    this.worker = null;
    this.variant = null;
    for (const p of this.fsPending.values()) p({ ok: false, error: t("엔진을 내렸습니다") });
    this.fsPending.clear();
    this.snapshot = EMPTY_SNAPSHOT;
    this.events.onConsole?.([
      `! ${t("멀티스레드 엔진이 멈춰 단일 스레드로 다시 띄웁니다: {why}", { why: reason })}`,
    ]);
    this.setStatus("starting");
    // 단일 변형도 relaxed 부터 — 실패하면 일반 단일로.
    const singles = this.capabilities.variants.filter((v) => !isMultiVariant(v));
    const gen = this.generation;
    let last: unknown = null;
    for (const variant of singles) {
      try {
        const settings = this.bootSettingsFor(variant);
        const booted = await this.spawn(variant, settings);
        if (gen !== this.generation) return;
        this.variant = variant;
        this.setStatus("ready");
        this.events.onBooted?.({
          variant,
          threaded: booted.threaded,
          maxThreads: booted.maxThreads,
          fallbackReason: t("멀티스레드 엔진이 동작 중 멈췄습니다: {why}", { why: reason }),
          recovered: true,
          weights: booted.weights,
          warmupMs: booted.warmupMs,
          settings,
        });
        return;
      } catch (e) {
        if (gen !== this.generation) return;
        // `spawn` 이 새 워커를 this.worker 에 넣었다 — 위에서 null 로 좁혀진 타입을 푼다.
        (this.worker as EngineTransport | null)?.terminate();
        this.worker = null;
        last = e;
      }
    }
    this.events.onError?.(last instanceof Error ? last.message : String(last));
    this.setStatus("error");
  }

  /**
   * 워커 하나를 띄워 기동 결과를 기다린다. `booted` 면 풀리고, 기동 중의 `fatal`·워커
   * 오류·시간 초과면 거부한다(그러면 `start` 가 다음 변형을 시도한다).
   */
  private spawn(
    variant: EngineVariant,
    settings: readonly EngineCommand[] = [],
  ): Promise<Extract<FromWorker, { type: "booted" }>> {
    let worker: EngineTransport;
    try {
      worker = this.openTransport(variant);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    this.worker = worker;
    return this.bootOn(worker, variant, settings);
  }

  /** 변형에 맞는 길을 연다 — WASM 은 워커, 네이티브는 같은 워커 + 셸 세션. */
  private openTransport(variant: EngineVariant): EngineTransport {
    if (this.events.transport) return this.events.transport(variant);
    if (isNativeVariant(variant)) {
      if (!this.bridge) throw new Error(t("데스크톱 앱에서만 쓸 수 있습니다"));
      const spec = this.events.nativeSpec?.(variant) ?? defaultNativeSpec(variant);
      if (typeof spec === "string") throw new Error(spec);
      return new NativeTransport(() => EngineClient.spawnWorker(false), this.bridge, spec);
    }
    return new WasmTransport(() => EngineClient.spawnWorker(variant === "multi-simd128-relaxed"));
  }

  private static spawnWorker(relaxedMulti: boolean): Worker {
    // **클래식 워커다.** 이유는 vite.config.ts 의 worker.format 주석에 있다 —
    // upstream 글루를 읽는 유일한 방법인 importScripts 가 모듈 워커에는 없다.
    // 멀티 변형의 엔진 스레드도 **이 워커 번들을 다시 연다** — 거기서 글루만 읽고
    // 비키는 가드가 워커 머리에 있다(engine-worker.ts 「pthread 가드」). 그 가드가 읽을
    // 글루가 번들마다 정해지므로 relaxed 멀티는 제 번들로 띄운다(engine-worker-relaxed.ts).
    // Vite 가 워커를 번들로 알아보려면 `new Worker(new URL(…))` 가 이 모양 그대로여야 한다.
    return relaxedMulti
      ? new Worker(new URL("./engine-worker-relaxed.ts", import.meta.url), {
          type: "classic",
          name: "rapfi-engine",
        })
      : new Worker(new URL("./engine-worker.ts", import.meta.url), {
          type: "classic",
          name: "rapfi-engine",
        });
  }

  /** 길 하나에 기동 메시지를 보내고 기동 결과를 기다린다. */
  private bootOn(
    worker: EngineTransport,
    variant: EngineVariant,
    settings: readonly EngineCommand[],
  ): Promise<Extract<FromWorker, { type: "booted" }>> {
    let settle: {
      resolve: (b: Extract<FromWorker, { type: "booted" }>) => void;
      reject: (e: Error) => void;
    } | null = null;
    const booted = new Promise<Extract<FromWorker, { type: "booted" }>>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // 가중치(~20MB) 내려받기가 기동에 들어간다 — 느린 회선을 위해 넉넉히. 멀티가 조용히
    // 멈추는 경우는 워커의 핸드셰이크 한도(15초, 내려받기 **뒤**부터)가 먼저 잡는다.
    const timer = setTimeout(
      () =>
        settle?.reject(new Error(t("{v} 엔진이 120초 안에 기동하지 않았습니다", { v: variant }))),
      120_000,
    );
    const failBoot = (why: string): boolean => {
      if (!settle) return false;
      clearTimeout(timer);
      settle.reject(new Error(why));
      settle = null;
      if (this.abortBoot === abort) this.abortBoot = null;
      return true;
    };
    /** `terminate` 가 부른다 — 기다리던 기동을 곧바로 끝내 `start` 가 그만두게 한다. */
    const abort = () => {
      if (!settle) return;
      clearTimeout(timer);
      settle.reject(new BootAbortedError());
      settle = null;
    };
    this.abortBoot = abort;

    worker.onmessage = (m: FromWorker) => {
      switch (m.type) {
        case "booted":
          clearTimeout(timer);
          settle?.resolve(m);
          settle = null;
          if (this.abortBoot === abort) this.abortBoot = null;
          break;
        case "phase":
          if (this.worker === worker) this.events.onBootPhase?.(m.phase, variant);
          break;
        case "snapshot":
          if (this.botPending?.id === m.id) {
            this.botPending.last = fromSerializable(m.snapshot);
            break;
          }
          // 밀려난 탐색이 마지막으로 올린 스냅샷은 **옛 국면**의 값이다. 받으면 보드의
          // 값 칩과 평가 바가 새 국면 위에서 옛 값을 말한다.
          if (m.id !== this.searchSeq) break;
          this.snapshot = fromSerializable(m.snapshot);
          this.events.onSnapshot?.(this.snapshot);
          break;
        case "console":
          this.events.onConsole?.(m.lines);
          break;
        case "bestMove":
          this.events.onBestMove?.(m.moves);
          break;
        case "opening":
          this.events.onOpening?.(m.response);
          break;
        case "forbid": {
          if (this.worker !== worker) break;
          const waiter = this.forbidQueue.shift();
          if (waiter) waiter(m.cells);
          else this.events.onForbid?.(m.cells);
          break;
        }
        case "dbLine":
          this.events.onDbLine?.(m.text);
          break;
        case "fs": {
          const p = this.fsPending.get(m.id);
          this.fsPending.delete(m.id);
          const r: FsResult = { ok: m.ok };
          if (m.bytes) r.bytes = m.bytes;
          if (m.error) r.error = m.error;
          if (m.sig) r.sig = m.sig;
          if (m.journal) r.journal = m.journal;
          if (m.journalGone) r.journalGone = true;
          if (m.native) r.native = true;
          p?.(r);
          break;
        }
        case "searchDone":
          if (this.botPending?.id === m.id) {
            const p = this.botPending;
            this.botPending = null;
            if (m.id === this.searchSeq) this.setStatus("ready");
            p.done(p.last);
            break;
          }
          // 밀려난 탐색의 끝이면 무시한다. 새 요청이 이미 돌고 있는데 「대기」로
          // 바꾸면, 그 틈에 금수 조회(YXBOARD+YXSHOWFORBID)가 나가 도는 분석을
          // 끊는다 — 무제한 분석이 저절로 멈추던 경로 하나가 이것이었다.
          if (m.id !== this.searchSeq) break;
          this.setStatus("ready");
          this.events.onSearchDone?.(m.mode, m.reason);
          break;
        case "exit":
          if (
            failBoot(t("{v} 엔진이 기동 중에 종료했습니다 ({code})", { v: variant, code: m.code }))
          )
            break;
          if (this.worker === worker) this.failBotWaiters();
          this.setStatus("idle");
          break;
        case "fatal":
          // 기동 중의 오류는 `start` 가 받아 다음 변형을 시도한다.
          if (failBoot(m.message)) break;
          // 봇이 기다리던 답은 오지 않는다 — 빈손으로 풀어 대국이 «다시 시도»를 보이게 한다.
          if (this.worker === worker) this.failBotWaiters();
          // 떠 있던 멀티 엔진이 멈췄다(입력 경합·정지 무응답 등) — 단일로 다시 띄운다.
          if (isMultiVariant(this.variant) && this.worker === worker) {
            void this.recoverToSingle(m.message);
            break;
          }
          this.events.onError?.(m.message);
          this.setStatus("error");
          break;
        case "wire":
          // 네이티브 전송이 가로챈다 — 여기까지 오지 않는다.
          break;
      }
    };
    // 전송 자체의 고장(워커 오류 · 복제 실패). 글은 전송이 사람이 읽게 편다(`describeWorkerError`).
    worker.onerror = (text) => {
      if (failBoot(text)) return;
      if (this.worker === worker) this.failBotWaiters();
      this.events.onError?.(text);
      this.setStatus("error");
    };

    const native = isNativeVariant(variant);
    const boot: Extract<ToWorker, { type: "boot" }> = {
      type: "boot",
      engineBaseUrl: this.engineBaseUrl,
      variant,
      sliceMs: this.sliceMs,
      size: this.size,
      // 네이티브는 JIT 이 없다 — 예열은 WASM 의 첫 탐색 비용(가중치 풀기 · TurboFan 승격)을 당기는 일이다.
      warmupMs: native ? 0 : this.warmupMs,
    };
    if (settings.length) boot.settings = settings;
    if (native) {
      boot.native = true;
      boot.handshakeMs = NATIVE_HANDSHAKE_MS;
      const rule = this.events.rule?.();
      if (rule !== undefined) boot.rule = rule;
    } else {
      // 공유 가중치 — 워커가 캐시 계층으로 받아 해시를 확인한다. 기본 경로가 절대 주소가
      // 아니면 이 페이지 기준으로 푼다(워커 안의 상대 주소는 워커 번들 기준이 된다).
      const weights =
        typeof location === "undefined" ? null : weightsSpec(this.engineBaseUrl, location.href);
      if (weights) boot.weights = weights;
    }
    worker.post(boot);
    return booted;
  }

  whenReady(timeoutMs = 60_000): Promise<void> {
    if (this.status === "ready") return Promise.resolve();
    if (this.booting) return this.booting;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(t("엔진이 {ms}ms 안에 기동하지 않았습니다", { ms: timeoutMs }))),
        timeoutMs,
      );
      this.readyResolvers.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  send(...commands: EngineCommand[]): void {
    if (!commands.length || !this.worker) return;
    // 보드의 금수 질의 — 답은 화면 사건으로 간다(`forbidQueue`).
    for (const c of commands) if (c.kind === "yxshowforbid") this.forbidQueue.push(null);
    this.post({ type: "send", commands });
  }

  /**
   * 국면을 세우고 **분석**한다(수를 두지는 않는다).
   *
   * `YXBOARD` 는 Rapfi 확장이라 착수 없이 분석 국면만 세운다. 그 뒤 `YXNBEST` 로
   * 상위 후보 여러 개를 요청한다 — 보드의 값 칩이 그 결과다.
   */
  analyze(
    stones: readonly Placement[],
    opts: { totalMs?: number; nbest?: number; defend?: boolean } = {},
  ): void {
    this.setStatus("searching");
    this.post({
      type: "search",
      mode: "analyze",
      // 국면과 탐색을 조각마다 — YXNBEST 가 끝에 엔진 판에 수를 두기 때문이다.
      setup: [{ kind: "yxboard", stones }],
      // `defend` 는 증명의 AND 마디 — `YXSEARCHDEFEND` 는 빈칸 전부를 다중 PV 로 읽는다
      // (Rapfi gomocup.cpp `searchDefend`: multiPV = movesLeft).
      repeat: opts.defend
        ? [{ kind: "raw", line: "YXSEARCHDEFEND" }]
        : [{ kind: "yxnbest", n: opts.nbest ?? 5 }],
      // 기본은 **무제한** — 분석은 정지나 새 국면이 올 때까지 읽는다(앱의 분석과
      // 같다). 예전 기본값 5초는 「무제한 분석」이 5초 뒤 저절로 멈추게 했다.
      totalMs: opts.totalMs ?? Infinity,
      id: ++this.searchSeq,
    });
  }

  /**
   * 대국의 한 수를 둔다 — 분석이 아니라 **착수**다.
   *
   * **시간 제한이 있으면** 빈 판은 `BEGIN`, 아니면 `BOARD …/DONE` 을 한 번에
   * 보낸다 — 엔진이 대국 예산 안에서 스스로 멈추고 좌표 한 줄로 답한다.
   *
   * **무제한이면**(`turnMs` 가 없거나 `Infinity`) 조각으로 나눠 **정지가 올 때까지**
   * 생각하고, 정지(「지금 두기」)가 오면 마지막 조각의 최선수를 둔다. 데스크톱·앱의
   * 기본 레벨(level 0)과 같은 동작이다. 조각으로 나누는 이유는 단일 스레드 빌드가
   * 탐색 도중에는 정지를 받을 수 없어서다.
   */
  play(
    stones: readonly Placement[],
    emptyBoard: boolean,
    opts: { turnMs?: number; matchMs?: number; matchLeftMs?: number } = {},
  ): void {
    this.setStatus("searching");
    const turnMs = opts.turnMs ?? Infinity;
    if (!Number.isFinite(turnMs)) {
      this.post({
        type: "search",
        mode: "move",
        setup: [{ kind: "yxboard", stones }],
        repeat: [{ kind: "yxnbest", n: 1 }],
        totalMs: Infinity,
        id: ++this.searchSeq,
      });
      return;
    }
    const msg: Extract<ToWorker, { type: "move" }> = {
      type: "move",
      commands: emptyBoard ? [{ kind: "begin" }] : [{ kind: "board", stones }],
      turnMs,
      matchMs: opts.matchMs ?? 0,
      id: ++this.searchSeq,
    };
    // exactOptionalPropertyTypes: 값이 없으면 키 자체가 없어야 한다.
    if (opts.matchLeftMs !== undefined) msg.matchLeftMs = opts.matchLeftMs;
    this.post(msg);
  }

  /**
   * 봇의 후보 읽기(docs/봇-대국-설계.md §3.1 의 2). 조각 없이 **한 번의 유한한 탐색**이다 — 분석의 조각은
   * 조각마다 새로 탐색해 노드 상한이 판마다 다르게 먹는다. 노드 상한 · 스레드 수 같은 설정은 부르는 쪽
   * (엔진 스토어)이 미리 보낸다. 해시는 여기서 비운다. 답은 마지막 스냅샷이고, 엔진을 내리면 `null`.
   * 좌표는 대국 착수로 올라가지 않는다(`quiet`).
   */
  botSearch(
    stones: readonly Placement[],
    opts: { nbest: number; timeoutMs?: number },
  ): Promise<AnalysisSnapshot | null> {
    this.botPending?.done(this.botPending.last);
    this.setStatus("searching");
    const id = ++this.searchSeq;
    return new Promise((resolve) => {
      this.botPending = { id, last: null, done: resolve };
      this.post({
        type: "move",
        commands: [
          { kind: "raw", line: "YXHASHCLEAR" },
          { kind: "yxboard", stones },
          { kind: "yxnbest", n: opts.nbest },
        ],
        turnMs: opts.timeoutMs ?? 60_000,
        matchMs: 0,
        quiet: true,
        id,
      });
    });
  }

  /**
   * 흑 차례 국면의 금수 자리(`YXSHOWFORBID`). 엔진이 없거나 답하기 전에 내려가면(종료 · 오류) `null` — 빈 목록과
   * 다르다: 빈 목록은 «금수 없음»이라, 엔진이 없을 때 그것을 돌려주면 사람이 금수를 둘 수 있게 된다.
   */
  botForbidden(stones: readonly Placement[]): Promise<readonly Move[] | null> {
    if (!this.worker) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.forbidQueue.push(resolve);
      this.post({
        type: "send",
        commands: [{ kind: "yxboard", stones }, { kind: "yxshowforbid" }],
      });
    });
  }

  /**
   * 워커가 죽었거나 내려간다 — 봇이 기다리던 탐색 · 금수 답은 오지 않는다. 빈손(`null`)으로 풀어 대국 쪽이 멈춤을
   * 보이게 한다(안 풀면 대국의 엔진 줄이 영원히 막힌다). 보드의 금수 질의 자리도 비운다.
   */
  private failBotWaiters(): void {
    const bot = this.botPending;
    this.botPending = null;
    bot?.done(null);
    for (const w of this.forbidQueue.splice(0)) w?.(null);
  }

  /**
   * 정지. **조각 경계에서 멈춘다** — 단일 스레드 빌드에서 그것이 가능한 가장
   * 빠른 시점이다(최대 한 조각 = 기본 500ms).
   */
  stop(): void {
    this.post({ type: "stop" });
  }

  private fsSeq = 0;
  private readonly fsPending = new Map<number, (r: FsResult) => void>();

  /**
   * 엔진 메모리 FS 요청(W8) — 요청 줄에 서므로 앞뒤 명령과 순서가 지켜진다. 엔진이 없거나
   * 내려가면 실패로 끝난다.
   */
  fs(op: FsOp, path: string, bytes?: Uint8Array, knownBase?: string | null): Promise<FsResult> {
    if (!this.worker) return Promise.resolve({ ok: false, error: t("엔진이 떠 있지 않습니다") });
    const id = ++this.fsSeq;
    return new Promise((resolve) => {
      this.fsPending.set(id, resolve);
      const msg: ToWorker = { type: "fs", id, op, path };
      if (bytes) msg.bytes = bytes;
      if (knownBase !== undefined) msg.knownBase = knownBase;
      if (bytes) this.worker!.post(msg, [bytes.buffer]);
      else this.post(msg);
    });
  }

  /**
   * 세션 종료. 앱의 순서를 지킨다: `YXSTOP` → `YXSAVEDATABASE` → EOF.
   * yixindb 는 메모리에 있고 명령이나 종료 때만 쓰이므로, 그냥 죽이면 그 세션이
   * 배운 것이 전부 사라진다.
   */
  async shutdown(graceMs = 3000): Promise<void> {
    if (!this.worker) return;
    this.post({ type: "stop" });
    this.post({ type: "send", commands: [{ kind: "raw", line: "YXSAVEDATABASE" }] });
    this.post({ type: "shutdown" });
    await new Promise((r) => setTimeout(r, graceMs));
    this.terminate();
  }

  /**
   * 최후 수단. 해시 테이블과 DB 를 잃으므로 정상 정지에는 쓰지 않는다.
   * 다만 조각 경계에서도 반응하지 않을 때는 이것뿐이다 — 재기동은 수백 ms 다.
   */
  terminate(): void {
    // 진행 중인 기동이 있으면 그 결과를 버린다 — 다음 변형으로 물러서지도 않는다.
    this.generation++;
    this.booting = null;
    const abort = this.abortBoot;
    this.abortBoot = null;
    abort?.();
    // 멀티 변형이면 엔진 스레드(중첩 워커)도 이 워커와 함께 사라진다.
    this.worker?.terminate();
    this.worker = null;
    this.variant = null;
    this.snapshot = EMPTY_SNAPSHOT;
    // 봇이 기다리던 답은 오지 않는다 — 빈손으로 풀어 준다.
    this.failBotWaiters();
    this.setStatus("idle");
  }

  private post(m: ToWorker) {
    this.worker?.post(m);
  }
}

/** `engine_bak.exe` 프록시가 붙는 곳(핸드북 §1 — Tailscale 이름 `rapfi-server`). */
export const DEFAULT_REMOTE_HOST = "rapfi-server";
export const DEFAULT_REMOTE_PORT = 5050;

/** 설정이 자리를 주지 않으면 — 로컬은 셸의 기본 위치, 원격은 지금 프록시가 붙는 서버. */
export function defaultNativeSpec(variant: NativeVariant): NativeEngineSpec {
  return variant === "native"
    ? { kind: "local", path: "" }
    : { kind: "remote", host: DEFAULT_REMOTE_HOST, port: DEFAULT_REMOTE_PORT };
}

/** 설정이 주는 네이티브 엔진의 자리 — 빈 글이면 기본값(`defaultNativeSpec`). */
export interface NativeTarget {
  /** 로컬 실행 파일의 경로. 빈 글이면 셸 옆 `engine/` 의 동봉 변형(CPU 에 맞는 것) → `engine/rapfi.exe` → `rapfi.exe`. */
  path: string;
  /** 원격 `host:port`(포트를 빼면 5050). 빈 글이면 `rapfi-server:5050`. */
  remote: string;
}

/** 설정값 → 셸에 넘길 자리. 원격 주소의 형식이 틀렸으면 그 까닭(글)을 돌려준다. */
export function nativeSpecFor(
  variant: NativeVariant,
  target: NativeTarget,
  build: NativeBuild | null = null,
): NativeEngineSpec | string {
  if (variant === "native") {
    const path = target.path.trim();
    // 경로를 적었으면 그 파일이 이긴다 — 빌드 고정은 앱에 든 엔진에만 뜻이 있다.
    return build && !path ? { kind: "local", path, build } : { kind: "local", path };
  }
  if (!target.remote.trim()) return defaultNativeSpec("remote");
  const addr = parseRemoteAddress(target.remote, DEFAULT_REMOTE_PORT);
  return addr
    ? { kind: "remote", ...addr }
    : t("원격 서버 주소를 읽지 못했습니다: {addr} (host:port 꼴)", { addr: target.remote });
}
