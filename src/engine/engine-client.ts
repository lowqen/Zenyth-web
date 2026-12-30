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
  type SerializableSnapshot,
  type FsOp,
  type NativeEngineSpec,
  type ToWorker,
} from "./engine-types";

/** 봇 읽기의 답 — 마지막 스냅샷 하나만 푼다. 끊긴 읽기면 `partial` 을 단다(메모가 담지 않는다). */
function botResult(last: SerializableSnapshot | null, cut: boolean): AnalysisSnapshot | null {
  if (!last) return null;
  const s = fromSerializable(last);
  return cut ? { ...s, partial: true } : s;
}
import {
  NativeTransport,
  WasmTransport,
  nativeBridge,
  type EngineTransport,
  type NativeBridge,
} from "./engine-transport";
import { t } from "../i18n/i18n";
import { fillFault } from "./engine-fault";
import { engineSetPath, type EngineSet } from "./engine-set";
import {
  isNativeVariant,
  isMultiVariant,
  isNativePreference,
  planOrder,
  preferenceBlocker,
  detectCapabilities,
  weightsSpec,
  defaultNativeSpec,
  type EngineVariant,
  type NativeVariant,
  type EnginePreference,
  type Capabilities,
} from "./engine-variants";

/**
 * 메인 스레드에서 엔진을 다루는 유일한 창구.
 *
 * 화면은 이 클래스만 본다 — 워커도 Emscripten 도 프로토콜 문자열도 모른다.
 * 그래야 W0c 에서 멀티스레드가 살아났을 때 바뀌는 곳이 여기 하나가 된다.
 */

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
  onForbid?: (cells: readonly Move[]) => void;
  onError?: (message: string) => void;
  /**
   * **가장 최근** 요청의 탐색이 끝났다. 밀려난 탐색의 끝은 여기로 오지 않는다 —
   * 뒤이은 탐색이 이미 돌고 있기 때문이다.
   */
  onSearchDone?: (mode: "analyze" | "move", reason: SearchEndReason) => void;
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
  /** 어느 WASM 엔진인가(`engine-set.ts`). 기본 `bot`. 네이티브에는 뜻이 없다. */
  engineSet?: EngineSet;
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
    /** 마지막 스냅샷(직렬 그대로). 10Hz 로 오는 중간 것은 풀지 않고 끝에 마지막 것 하나만 푼다. */
    last: SerializableSnapshot | null;
    /** 이 읽기의 시간 한도. 끝이 그 근처면 노드 상한 전에 엔진이 시간으로 멈춘 것이다(`partial`). */
    turnMs: number;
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
  readonly engineSet: EngineSet;
  readonly sliceMs: number;
  readonly size: number;
  readonly warmupMs: number;

  constructor(private readonly events: EngineOptions = {}) {
    this.engineBaseUrl = events.engineBaseUrl ?? env.VITE_ENGINE_BASE_URL ?? "/engine/";
    this.engineSet = events.engineSet ?? "bot";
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
   * 봇이 기다리던 읽기 · 금수 답은 오지 않는다 — 빈손으로 풀어(`failBotWaiters`) 대국이 «다시 시도»를 보인다.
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
      return new NativeTransport(() => EngineClient.spawnWorker(false, "bot"), this.bridge, spec);
    }
    return new WasmTransport(() =>
      EngineClient.spawnWorker(variant === "multi-simd128-relaxed", this.engineSet),
    );
  }

  private static spawnWorker(relaxedMulti: boolean, set: EngineSet): Worker {
    // **클래식 워커다.** 이유는 vite.config.ts 의 worker.format 주석에 있다 —
    // upstream 글루를 읽는 유일한 방법인 importScripts 가 모듈 워커에는 없다.
    // 멀티 변형의 엔진 스레드도 **이 워커 번들을 다시 연다** — 거기서 글루만 읽고
    // 비키는 가드가 워커 머리에 있다(engine-worker.ts 「pthread 가드」). 그 가드가 읽을
    // 글루가 번들마다 정해지므로 relaxed 멀티는 제 번들로 띄운다(engine-worker-relaxed.ts).
    // Vite 가 워커를 번들로 알아보려면 `new Worker(new URL(…))` 가 이 모양 그대로여야 한다.
    if (set === "analysis")
      return relaxedMulti
        ? new Worker(new URL("./engine-worker-analysis-relaxed.ts", import.meta.url), {
            type: "classic",
            name: "rapfi-engine",
          })
        : new Worker(new URL("./engine-worker-analysis.ts", import.meta.url), {
            type: "classic",
            name: "rapfi-engine",
          });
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
            this.botPending.last = m.snapshot;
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
            // 정지 · 시간으로 멈춘 읽기는 노드 상한에 닿지 않았다. 메모에 담지 않게 표시한다.
            const cut = m.reason !== "finished" || m.elapsedMs >= p.turnMs * 0.9;
            p.done(botResult(p.last, cut));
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
        case "fatal": {
          // 워커에는 언어가 없다 — 열쇠가 오면 여기서 옮긴다(`engine-fault`).
          const text = m.fault ? fillFault(m.fault, (ko) => t(ko)) : m.message;
          // 기동 중의 오류는 `start` 가 받아 다음 변형을 시도한다.
          if (failBoot(text)) break;
          // 봇이 기다리던 답은 오지 않는다 — 빈손으로 풀어 대국이 «다시 시도»를 보이게 한다.
          if (this.worker === worker) this.failBotWaiters();
          // 떠 있던 멀티 엔진이 멈췄다(입력 경합·정지 무응답 등) — 단일로 다시 띄운다.
          if (isMultiVariant(this.variant) && this.worker === worker) {
            void this.recoverToSingle(text);
            break;
          }
          this.events.onError?.(text);
          this.setStatus("error");
          break;
        }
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
      // 가중치는 두 엔진이 같이 쓰므로 아래에서 기본 경로로 따로 넘긴다.
      engineBaseUrl: this.engineBaseUrl + (native ? "" : engineSetPath(this.engineSet)),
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
   * 봇의 후보 읽기(docs/봇-대국-설계.md §3.1 의 2). 조각 없이 **한 번의 유한한 탐색**이다 — 분석의 조각은
   * 조각마다 새로 탐색해 노드 상한이 판마다 다르게 먹는다. 노드 상한 · 스레드 수 같은 설정은 부르는 쪽
   * (엔진 스토어)이 미리 보낸다. 해시는 여기서 비운다. 답은 마지막 스냅샷이고, 엔진을 내리면 `null`.
   * 끝의 좌표는 착수가 아니다 — 워커가 어디에도 올리지 않는다.
   */
  botSearch(
    stones: readonly Placement[],
    opts: { nbest: number; timeoutMs?: number },
  ): Promise<AnalysisSnapshot | null> {
    // 밀려난 읽기는 끝나기 전의 값이다.
    if (this.botPending) this.botPending.done(botResult(this.botPending.last, true));
    this.setStatus("searching");
    const id = ++this.searchSeq;
    const turnMs = opts.timeoutMs ?? 60_000;
    return new Promise((resolve) => {
      this.botPending = { id, last: null, turnMs, done: resolve };
      this.post({
        type: "move",
        commands: [
          { kind: "raw", line: "YXHASHCLEAR" },
          { kind: "yxboard", stones },
          { kind: "yxnbest", n: opts.nbest },
        ],
        turnMs,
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
