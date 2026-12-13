import { type NativeEngineSpec, type WeightsSpec } from "./engine-types";
import { nativeAvailable, parseRemoteAddress } from "./engine-transport";
import engineManifest from "./engine-manifest.json";
import { t } from "../i18n/i18n";

/**
 * 어느 엔진으로 도는가 — 브라우저 · 셸이 돌릴 수 있는 변형(SIMD · 스레드 · 네이티브), 사용자의 선택(`EnginePreference`),
 * 기동 순서(`planOrder`), 네이티브 엔진의 자리. 상태가 없다. 엔진을 띄우는 쪽은 `engine-client`.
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
