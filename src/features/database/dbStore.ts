import { create } from "zustand";
import {
  EMPTY_DB_SNAPSHOT,
  deleteAll as deleteAllCmd,
  deleteOne,
  deleteScopeTitle,
  editComment,
  editLabel,
  editRecord,
  proveWriteTag,
  queryAll,
  queryOne,
  type DbDeleteScope,
  type DbLine,
  type DbSnapshot,
} from "../../core/database/yixindb";
import { DEFAULT_SIZE, type Move } from "../../core/model/move";
import { db } from "../../data/db";
import {
  fingerprintBytes,
  fingerprintOf,
  journalOf,
  type LibraryMetaRow,
  BROWSER_SOURCE_ID,
} from "../../data/library";
import {
  ensureActive,
  getEntry,
  recordSaved,
  resolveActive,
  selectEntry,
} from "../library/library";
import { isFolderSource, type LibrarySource } from "../library/source";
import { asYixindb, upgradeEntry } from "../library/zdbEntry";
import { isZdbFile } from "../../core/database/zdbfile";
import { resolveSource } from "../library/sources";
import { TauriFolderSource } from "../library/tauriSource";
import { CoordMapper } from "../../engine/engine-protocol";
import { engineFs, onDbLine, onEngineBooted, useEngineStore } from "../../engine/engine-state";
import { isNativeVariant } from "../../engine/engine-variants";
import type { EngineCommand } from "../../engine/engine-types";
import { t } from "../../i18n/i18n";
import {
  DbChannel,
  replyError,
  untilDeleted,
  untilOne,
  untilText,
  untilWrote,
  type DbPort,
} from "./dbChannel";
import { readJsonPref, writeJsonPref } from "../../data/prefs";

/**
 * 엔진 DB(yixindb)의 화면 쪽 — 앱 `DatabaseRepositoryImpl` 의 웹판(W8).
 *
 * **파일은 엔진 메모리 FS 에, 영속은 Dexie 에.** 계획서는 IDBFS 를 적었지만 멀티 변형은 pthread
 * 워커가 FS 를 함께 쓰고 `syncfs` 는 비동기라 탐색 사이 언제 마칠지 붙잡기 어렵다. 대신 Emscripten
 * `FS` 를 내보내(w8 패치) 바이트를 직접 옮긴다:
 *
 * ```
 *  붙이기 : Dexie dbfiles["lib/<id>"(+".journal")] → FS.writeFile("rapfi.db") → info usedatabase 1
 *  저장   : YXSAVEDATABASE → "Saved database file …" → FS.readFile → Dexie
 * ```
 *
 * **형식(2026-12-30).** 엔진은 파일 이름으로 형식을 고른다 — `rapfi.zdb` 는 ZDB, 나머지는 yixindb. 브라우저 소스의
 * 항목은 붙이기 전에 ZDB 로 옮기고(`zdbEntry.ts`, 못 옮기면 그대로), 폴더의 `.db` 는 다른 프로그램도 쓰므로 늘
 * yixindb 로 붙인다. 내려받기는 yixindb 로 푼다.
 *
 * **라이브러리(L1).** Dexie 에는 DB 가 여럿(브라우저 소스의 항목, `features/library`)이고 엔진에는 늘 `rapfi.db`
 * 하나다. 붙는 항목은 `rapfi.db.active`(`library.ts`) — `switchTo(id)` 가 지금 것을 저장 · 접고(쉬는 파일 불변식:
 * 붙어 있지 않은 파일은 늘 저널이 접힌 한 벌) 떼고, 고른 것을 붙인다.
 *
 * **저널(db6, A7).** 엔진 설정이 `journal = true` 면 저장은 본 파일을 다시 쓰지 않고 바뀐 기록만
 * `rapfi.db.journal` 에 덧붙인다. 워커는 본 파일의 정체(`sig`)가 우리가 이미 Dexie 에 둔 것
 * (`knownBase`)과 같으면 본 파일을 싣지 않으므로, 저장마다 옮기는 것은 저널 몇 KB 뿐이다.
 * 저널이 본 파일의 일정 비율을 넘으면 엔진이 스스로 접어 넣고(본 파일이 바뀌어 다시 실린다),
 * 내보내기는 `compact` 로 먼저 접는다. 둘은 한 트랜잭션으로 함께 놓인다 — 저널은 자기 본
 * 파일(크기 · 끝 4KB 해시)이 아니면 엔진이 버리므로, 어긋나도 깨지지는 않는다.
 *
 * 엔진이 다시 뜨면 메모리 FS 는 비어 있다 — 기동 소식(`onEngineBooted`)을 듣고 다시 붙인다.
 * 그래서 **저장하지 않은 변경은 엔진을 다시 띄우면 사라진다**(데스크톱이 엔진을 죽일 때와 같다).
 * 자동 저장과 탭을 숨길 때의 저장이 그 틈을 줄인다.
 *
 * DB 명령 중 질의(`yxquerydatabase*`)만 탐색을 멈추지 않는다(gomocup.cpp:814). 고치기 · 저장은
 * 엔진의 생각을 끊으므로 분석 중이면 먼저 멈추고, 리뷰 · 증명이 엔진을 쥐고 있으면 받지 않는다.
 */

/** 엔진 메모리 FS 쪽 이름 — yixindb 항목은 늘 이 파일이다. */
export const DB_FILE = "rapfi.db";
/** ZDB 항목의 이름. */
export const ZDB_FILE = "rapfi.zdb";
/** db6 저널 — 엔진이 `<db>.journal` 로 쓴다. */
export const JOURNAL_FILE = journalOf(DB_FILE);
/** 저널 머리(`RYDBJNL1` · 본 파일 크기 · 해시) — 이보다 크면 접히지 않은 변경이 있다. */
export const JOURNAL_HEADER = 32;
const CSV_FILE = "rapfi.csv";
const SETTINGS_KEY = "rapfi.db";
const LOG_LIMIT = 120;
/** 붙이기 확인(`DATABASE ONE`)의 끈 — 큰 DB 를 여는 데 걸리는 시간까지. */
const ATTACH_TIMEOUT_MS = 30_000;
/**
 * 네이티브 · 원격 엔진이 제 DB 파일을 여는 끈 — 서버 DB 는 압축 해제 수 GB 라 여는 데 분 단위가 걸릴 수 있다
 * (핸드북 §12). 그동안 엔진은 다른 줄을 받지 않으므로 답이 늦을 뿐 짝은 틀어지지 않는다.
 */
const NATIVE_ATTACH_TIMEOUT_MS = 300_000;

/**
 * DB 파일이 사는 곳.
 *  - `browser` 웹 저장소(Dexie) — 붙일 때 엔진 메모리 FS 로 넣고, 저장할 때 꺼낸다(웹 · WASM 엔진).
 *  - `engine`  엔진 폴더(원격이면 서버)의 진짜 `rapfi.db` — 데스크톱 Z4. 엔진이 직접 열고 직접 쓴다.
 *              웹 저장소의 파일과는 무관하다(올리기 · 내려받기 · 지우기는 이 파일을 건드리지 않는다).
 */
export type DbLocation = "browser" | "engine";

export interface DbSettings {
  /** `info usedatabase` — settings.txt 32행. */
  enabled: boolean;
  /** `info database_readonly` — 33행. 모든 쓰기 길을 막는다. */
  readonly: boolean;
  /** 주기 저장 — settings_dev.txt 10행 · 11행. */
  autoSave: boolean;
  autoSaveMinutes: number;
  /** 칸 글자를 태그보다 먼저 그린다 — settings.txt 34행. */
  showBoardText: boolean;
  /** 값 없는 기록(엔진이 지나며 남긴 길목)을 판에 작은 고리로 — 웹 · 앱 것(L5-6 P3). */
  showWaypoints: boolean;
  /** 일괄 삭제 확인 — settings.txt 35행. */
  confirmDeleteAll: boolean;
}

export const DEFAULT_DB_SETTINGS: DbSettings = {
  enabled: false,
  readonly: false,
  autoSave: false,
  autoSaveMinutes: 30,
  showBoardText: true,
  showWaypoints: true,
  confirmDeleteAll: true,
};

export function sanitizeDbSettings(s: Partial<DbSettings>): DbSettings {
  const d = DEFAULT_DB_SETTINGS;
  const bool = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def);
  const mins = Number(s.autoSaveMinutes);
  return {
    enabled: bool(s.enabled, d.enabled),
    readonly: bool(s.readonly, d.readonly),
    autoSave: bool(s.autoSave, d.autoSave),
    autoSaveMinutes: Number.isFinite(mins)
      ? Math.min(1440, Math.max(1, Math.round(mins)))
      : d.autoSaveMinutes,
    showBoardText: bool(s.showBoardText, d.showBoardText),
    showWaypoints: bool(s.showWaypoints, d.showWaypoints),
    confirmDeleteAll: bool(s.confirmDeleteAll, d.confirmDeleteAll),
  };
}

function loadSettings(): DbSettings {
  try {
    const raw = readJsonPref(SETTINGS_KEY) as Partial<DbSettings> | null;
    return raw ? sanitizeDbSettings(raw) : DEFAULT_DB_SETTINGS;
  } catch {
    return DEFAULT_DB_SETTINGS;
  }
}

export type DbStatus = "off" | "attaching" | "on" | "error";

interface DbState {
  settings: DbSettings;
  setSettings: (patch: Partial<DbSettings>) => Promise<string | null>;
  status: DbStatus;
  /** 붙이기 실패 · 엔진 소식 따위 — 화면이 그대로 보인다. */
  message: string | null;
  /** 붙을(붙은) 라이브러리 항목의 파일 — 크기와 저장 시각. 파일이 없으면 null. */
  stored: { size: number; savedAt: number } | null;
  /** 붙을(붙은) 라이브러리 항목 — 아직 하나도 없으면(처음 붙일 때 «내 DB» 를 만든다) null. */
  active: { id: string; title: string } | null;
  /** 마지막 저장 뒤에 쓴 적이 있나(우리가 보낸 고치기 · 탐색의 DB 쓰기는 모른다 — 보수적으로 참). */
  dirty: boolean;
  busy: boolean;
  /** 마지막으로 읽은 국면과 그 모습. */
  view: { moves: readonly Move[]; snapshot: DbSnapshot } | null;
  log: readonly string[];
  /** 지금(또는 다음에) 붙는 DB 가 사는 곳 — 떠 있는 엔진이 정한다. */
  location: DbLocation;
  /** 엔진이 연 파일의 경로(`Opening yixin database at …`) — `engine` 일 때만. 엔진 기준 상대 경로일 수 있다. */
  enginePath: string | null;
  /** `engine` 쪽 마지막 저장 시각(이 세션). 웹 저장소의 `stored` 와 따로 센다. */
  engineSavedAt: number | null;

  attach: () => Promise<string | null>;
  detach: () => Promise<string | null>;
  /** 엔진 DB 를 Dexie 에 놓는다. `compact` 면 저널을 본 파일에 먼저 접는다(db6 엔진일 때만). */
  save: (why?: string, compact?: boolean) => Promise<string | null>;
  refresh: (moves: readonly Move[]) => Promise<string | null>;
  setComment: (moves: readonly Move[], text: string) => Promise<string | null>;
  setLabel: (moves: readonly Move[], target: Move, label: string) => Promise<string | null>;
  setRecord: (
    moves: readonly Move[],
    mask: number,
    rec: { tag?: string | null; value?: number; depth?: number },
  ) => Promise<string | null>;
  deleteHere: (moves: readonly Move[]) => Promise<string | null>;
  deleteAll: (moves: readonly Move[], scope: DbDeleteScope) => Promise<string | null>;
  /** 웹 저장소 DB 면 바이트, 엔진 폴더 DB 면 엔진이 쓴 파일 이름(`savedTo`). */
  exportCsv: () => Promise<{ bytes: Uint8Array } | { savedTo: string } | { error: string }>;
  /** 붙을 항목의 본 파일(저널을 접은 한 벌). */
  exportFile: (
    onProgress?: (fraction: number) => void,
  ) => Promise<{ file: Blob } | { error: string }>;
  /** 붙을 항목의 내용을 갈아 끼운다. */
  importFile: (data: Blob | Uint8Array) => Promise<string | null>;
  clearFile: () => Promise<string | null>;
  loadStored: () => Promise<void>;
  /**
   * 붙을 항목을 바꾼다 — 붙어 있으면 지금 것을 저장 · 접고(`compact`) 떼고 새것을 붙인다. 저장이 실패하면
   * 바꾸지 않는다. 엔진 폴더의 DB(데스크톱 Z4)를 쓰는 중이면 쓸 수 없다.
   */
  switchTo: (id: string) => Promise<string | null>;
  /**
   * 붙은 DB 를 잠깐 놓는다 — 저장 · 접고(`compact`) 엔진에서 뗀다. 붙은 파일의 이름을 바꾸기 전(엔진이 쥔 파일 ·
   * 다음 저장이 옛 이름을 되살리지 않게). 다시 붙이기는 `attach`.
   */
  release: () => Promise<string | null>;
}

// ── 엔진과의 길 ───────────────────────────────────────────────────────

const coord = new CoordMapper(DEFAULT_SIZE);
const enginePort: DbPort = {
  send: (cmd) => useEngineStore.getState().send(cmd),
  listen: onDbLine,
};
let channel: DbChannel | null = null;
let lineHook: ((l: DbLine) => void) | null = null;

function ch(): DbChannel {
  channel ??= new DbChannel(
    enginePort,
    DEFAULT_SIZE,
    (r, c) => coord.fromWire(r, c),
    (l) => lineHook?.(l),
  );
  return channel;
}

const info = (key: string, value: number): EngineCommand => ({ kind: "info", key, value });

/** 떠 있는 엔진이 DB 파일을 제 폴더에서 여는가(네이티브 · 원격) — 데스크톱 Z4. */
function engineOwnsFile(): boolean {
  const v = useEngineStore.getState().engine.variant;
  return !!v && isNativeVariant(v);
}

/** 웹 저장소의 파일을 다루는 동작이 지금 엔진 폴더의 DB 와 섞이면 안 되는 까닭. */
const engineFileNote = () =>
  t("엔진 폴더의 DB 를 쓰는 중입니다. 이 동작은 웹 저장소의 파일만 다루므로 지금은 쓸 수 없습니다");

/** `Opening yixin database at rapfi.db ...` · `DATABASE SAVE START rapfi.db` 에서 파일 경로. */
export function engineDbPath(text: string): string | null {
  const m =
    /^Opening yixin database at (.+?)\s*(?:\.\.\.)?$/i.exec(text) ??
    /^DATABASE SAVE START (.+)$/i.exec(text);
  return m ? m[1]!.trim() : null;
}

/** 리뷰 · 증명 · 착수 생각이 엔진을 쥐고 있으면 그 까닭. 분석은 막지 않는다. */
function engineHeld(): string | null {
  if (useEngineStore.getState().owner)
    return t("리뷰나 증명이 엔진을 쓰는 중입니다. 끝나거나 멈춘 뒤에 하세요");
  return null;
}

/** 고치기가 지금 엔진을 써도 되나. 분석 중이면 멈춘다. 못 쓰면 까닭. */
function claimForWrite(): string | null {
  const why = engineHeld();
  if (why) return why;
  const e = useEngineStore.getState();
  if (e.analyzing) e.stop();
  return null;
}

/**
 * 저장이 지금 엔진을 써도 되나 — **분석은 끄지 않는다.** 저장 요청은 워커의 요청 줄에 서고,
 * 돌던 분석은 그 앞에서 비켰다가(`stopped`) 저장 뒤 같은 국면을 해시를 이어 다시 읽는다
 * (engine-state `onSearchDone`). 예전엔 여기서 `stop()` 으로 분석을 아예 껐다 — 자동 저장 ·
 * 탭 숨김 저장이 분석을 끊지 않으려 분석 중에는 아예 건너뛰었던 까닭이다.
 * 엔진 쪽 저장은 db1(임시 파일에 쓰고 바꿔 넣기)이라 도중에 끊겨도 본 파일이 깨지지 않는다.
 */
const claimForSave = engineHeld;

/**
 * 항목의 소스 — 폴더를 라이브러리에서 뺐거나 웹 폴더의 권한이 풀렸으면(다시 찾아온 탭) 까닭을 던진다. 붙이기 ·
 * 저장의 `catch` 가 그 글을 그대로 보인다.
 */
async function sourceForEntry(e: LibraryMetaRow): Promise<LibrarySource> {
  const src = await resolveSource(e.source);
  if (!src) throw new Error(t("«{name}» 의 폴더를 열 수 없습니다", { name: e.title }));
  if (isFolderSource(src)) {
    const a = await src.access();
    if (a === "missing") throw new Error(t("폴더 «{name}» 이(가) 없습니다", { name: src.label }));
    if (a !== "granted")
      throw new Error(
        t("폴더 «{name}» 을(를) 다시 허용해야 합니다. 라이브러리에서 폴더 칩을 누르세요", {
          name: src.label,
        }),
      );
  }
  return src;
}

/** 항목의 본 파일과 저널(본 파일 없는 저널은 없는 것으로 — 엔진도 버린다). */
async function entryFiles(
  e: LibraryMetaRow | null,
): Promise<{ base: Blob | null; journal: Blob | null }> {
  if (!e || !db()) return { base: null, journal: null };
  const src = await sourceForEntry(e);
  const [base, journal] = await Promise.all([src.open(e.file), src.open(journalOf(e.file))]);
  return { base, journal: base ? journal : null };
}

/** 항목의 본 파일 · 저널 크기 — 읽지 않는다(폴더 소스). 닿을 수 없으면 0. */
async function entrySizes(e: LibraryMetaRow | null): Promise<{ base: number; journal: number }> {
  if (!e || !db()) return { base: 0, journal: 0 };
  try {
    const src = await resolveSource(e.source);
    if (!src || (isFolderSource(src) && (await src.access()) !== "granted"))
      return { base: 0, journal: 0 };
    const [b, j] = await Promise.all([src.stat(e.file), src.stat(journalOf(e.file))]);
    return { base: b?.size ?? 0, journal: b ? (j?.size ?? 0) : 0 };
  } catch {
    return { base: 0, journal: 0 };
  }
}

/** 네이티브(로컬) 엔진이 이 항목을 경로로 직접 열 수 있는가 — 데스크톱 폴더 소스. 원격 엔진은 폴더가 없다. */
async function nativeFolderOf(e: LibraryMetaRow | null): Promise<TauriFolderSource | null> {
  if (!e || useEngineStore.getState().engine.variant !== "native") return null;
  const src = await resolveSource(e.source);
  return src instanceof TauriFolderSource ? src : null;
}

const activeOf = (e: LibraryMetaRow | null) => (e ? { id: e.id, title: e.title } : null);

/**
 * 지금 붙은 라이브러리 항목 — 웹 엔진이면 메모리 FS 에 넣은 항목(저장은 이 항목의 파일에 쓴다), 네이티브 엔진이면
 * 경로로 연 폴더 항목(`native`). 파일 이름은 저장할 때 항목에서 다시 읽는다(붙인 채로 이름을 바꿀 수 있다).
 */
let attached: { id: string; native?: boolean } | null = null;

/**
 * Dexie 에 놓인 본 파일과 같은 엔진 FS 파일의 정체 — 다음 저장이 본 파일을 다시 실을지 가른다.
 * 엔진이 다시 뜨면 붙이기가 새로 정한다. Dexie 쓰기가 실패하면 바꾸지 않으므로 다음 저장은
 * 본 파일을 통째로 다시 싣는다.
 */
let knownBase: string | null = null;
/** 엔진 메모리 FS 에 넣은 파일의 이름(`DB_FILE` · `ZDB_FILE`). */
let fsFile = DB_FILE;
/** 붙이기의 차례 — 형식을 옮기는 사이 엔진이 다시 떠 새 붙이기가 시작되면 앞의 것은 물러난다. */
let attachSeq = 0;
/** 표시용 크기 — 본 파일과 저널을 따로 센다(저널만 바뀌면 본 파일을 다시 읽지 않는다). */
let baseSize = 0;
let journalSize = 0;
const storedSize = () => baseSize + journalSize;

export const useDbStore = create<DbState>((set, get) => {
  const note = (t: string) => set((s) => ({ log: [...s.log, t].slice(-LOG_LIMIT) }));
  lineHook = (l) => {
    if (l.kind === "other") {
      const path = engineDbPath(l.text);
      if (path && path !== get().enginePath) set({ enginePath: path });
      return;
    }
    if (l.kind === "saved") note(t("저장: {ms}ms", { ms: l.ms }));
    else if (l.kind === "deleted") note(t("지움: 기록 {n}개", { n: l.count }));
    else if (l.kind === "error") note(t("엔진 오류: {text}", { text: l.text }));
  };

  const writable = (): string | null => {
    if (get().status !== "on") return t("DB 가 붙어 있지 않습니다");
    if (get().settings.readonly) return t("읽기 전용 DB 입니다");
    return claimForWrite();
  };

  /** 지금 판으로 다시 읽기 — 고치기 뒤의 확인. */
  /**
   * 국면 하나를 통째로 읽는다 — 자식 값 · 주석(`yxquerydatabaseallt`)과 이 국면의 기록
   * (`yxquerydatabaseone`). 기록(`ONE`)은 따로 물어야 한다: 집계기의 `entry` 는 마지막 `ONE` 일
   * 뿐이라 묻지 않으면 다른 국면(붙이기 확인 · 증명)의 답이 이 국면 것처럼 보인다.
   */
  const readPosition = async (moves: readonly Move[]) => {
    const all = await ch().request(queryAll(moves), untilText);
    const err = replyError(all);
    if (!all) return err;
    const one = await ch().request(queryOne(moves), untilOne);
    const snapshot = one ? one.snapshot : { ...all.snapshot, entry: null };
    set({ view: { moves: [...moves], snapshot } });
    return err ?? replyError(one);
  };
  const reread = async (moves: readonly Move[]) => {
    await readPosition(moves);
  };

  /** 엔진 폴더의 DB 붙이기(데스크톱 Z4) — `attach` 의 네이티브 갈래. */
  const attachEngineFile = async (): Promise<string | null> => {
    set({ status: "attaching", message: null, location: "engine", engineSavedAt: null });
    try {
      // 앞 엔진(또는 DB 없던 때)의 답 없는 조회가 새 인사의 답을 가로채지 않게.
      ch().resetPairing();
      const s = get().settings;
      useEngineStore
        .getState()
        .send(info("database_readonly", s.readonly ? 1 : 0), info("usedatabase", 1));
      const hello = await ch().request(queryOne([]), untilOne, NATIVE_ATTACH_TIMEOUT_MS);
      const err = replyError(hello);
      if (err) throw new Error(err);
      // 자동 저장 간격은 붙인 때부터 센다 — 붙이자마자 저장하지 않게.
      set({ status: "on", dirty: false, engineSavedAt: Date.now() });
      note(t("붙임: 엔진 폴더의 DB {path}", { path: get().enginePath ?? DB_FILE }));
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ status: "error", message: msg });
      note(t("붙이기 실패: {msg}", { msg }));
      return msg;
    }
  };

  /**
   * 데스크톱 폴더의 DB 를 네이티브 엔진에 붙인다(L4) — `YXSETDATABASE <절대 경로>` 가 엔진 설정의 DB 경로를 바꾸고
   * 바로 연다(복사 없음). `usedatabase 1` 은 보내지 않는다(Rapfi `setDatabase` 가 저장소를 직접 갈아 끼운다). 앞에
   * `usedatabase 0` 으로 옛 저장소를 먼저 놓는다 — 두 DB 가 동시에 메모리에 들지 않게. 저장은 엔진이 그 파일에 한다.
   */
  const attachFolderFile = async (
    e: LibraryMetaRow,
    src: TauriFolderSource,
  ): Promise<string | null> => {
    set({
      status: "attaching",
      message: null,
      location: "engine",
      engineSavedAt: null,
      active: activeOf(e),
    });
    try {
      ch().resetPairing();
      const s = get().settings;
      const path = src.pathOf(e.file);
      // `usedatabase 0` 먼저 — Rapfi `setDatabase` 는 새 저장소를 만든 **뒤에** 옛 것을 놓아(인자가 먼저 평가된다) 그대로
      // 보내면 두 DB 가 한꺼번에 메모리에 든다(L5-0 확인). 옛 것이 없으면 아무 일도 하지 않는다.
      useEngineStore
        .getState()
        .send(info("usedatabase", 0), info("database_readonly", s.readonly ? 1 : 0), {
          kind: "raw",
          line: `YXSETDATABASE ${path}`,
        });
      const hello = await ch().request(queryOne([]), untilOne, NATIVE_ATTACH_TIMEOUT_MS);
      const err = replyError(hello);
      if (err) throw new Error(err);
      attached = { id: e.id, native: true };
      const sz = await entrySizes(e);
      baseSize = sz.base;
      journalSize = sz.journal;
      set({
        status: "on",
        dirty: false,
        engineSavedAt: Date.now(),
        enginePath: get().enginePath ?? path,
        stored: sz.base ? { size: storedSize(), savedAt: e.updatedAt } : null,
      });
      note(t("붙임: 폴더의 DB {path}", { path }));
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ status: "error", message: msg });
      note(t("붙이기 실패: {msg}", { msg }));
      return msg;
    }
  };

  /** 네이티브 엔진이 폴더의 파일에 저장한 뒤 — 정체가 바뀌었으면 갈고(통계를 다시 센다), 크기를 다시 잰다. */
  const recordNativeSave = async () => {
    const e = attached?.native ? await getEntry(attached.id) : null;
    if (!e) return;
    try {
      const src = await resolveSource(e.source);
      const fp = await src?.fingerprint(e.file);
      if (!fp) return;
      const same =
        e.fingerprint && e.fingerprint.size === fp.size && e.fingerprint.tail === fp.tail;
      await recordSaved(e.id, fp.mtime || Date.now(), same ? undefined : fp);
      const sz = await entrySizes(e);
      baseSize = sz.base;
      journalSize = sz.journal;
      set({ stored: { size: storedSize(), savedAt: fp.mtime || Date.now() } });
    } catch {
      /* 표시만 늦는다 — 다음 맞추기가 다시 잰다 */
    }
  };

  /** 엔진 폴더에 CSV 를 쓰게 한다 — 엔진이 쓴 파일 이름을 돌려준다. */
  const exportCsvInEngineFolder = async (): Promise<{ savedTo: string } | { error: string }> => {
    const claim = claimForWrite();
    if (claim) return { error: claim };
    set({ busy: true });
    try {
      const name = `rapfi-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}.csv`;
      const r = await ch().request(
        { kind: "raw", line: `yxdbtotxtall\n${name}` },
        untilWrote,
        600_000,
      );
      const err = replyError(r);
      if (err) return { error: err };
      note(t("CSV: 엔진 폴더의 {name}", { name }));
      return { savedTo: name };
    } finally {
      set({ busy: false });
    }
  };

  const persist = (s: DbSettings) => {
    writeJsonPref(SETTINGS_KEY, s);
  };

  return {
    settings: loadSettings(),
    status: "off",
    message: null,
    stored: null,
    active: null,
    dirty: false,
    busy: false,
    view: null,
    log: [],
    location: "browser",
    enginePath: null,
    engineSavedAt: null,

    setSettings: async (patch) => {
      const prev = get().settings;
      const next = sanitizeDbSettings({ ...prev, ...patch });
      set({ settings: next });
      persist(next);
      // 뜨는 중이면 기동 소식(`wireDatabase`)이 붙인다 — 여기서도 붙이면 두 번 붙는다.
      const st = useEngineStore.getState().status;
      const engineUp = st === "ready" || st === "searching";
      if (next.readonly !== prev.readonly && get().status === "on")
        useEngineStore.getState().send(info("database_readonly", next.readonly ? 1 : 0));
      if (next.enabled !== prev.enabled && engineUp) {
        return next.enabled ? get().attach() : get().detach();
      }
      return null;
    },

    loadStored: async () => {
      const e = await resolveActive();
      const sz = await entrySizes(e);
      baseSize = sz.base;
      journalSize = sz.journal;
      set({
        active: activeOf(e),
        stored: e && sz.base ? { size: storedSize(), savedAt: e.updatedAt } : null,
      });
    },

    attach: async () => {
      if (get().status === "attaching") return t("이미 붙이는 중입니다");
      const e = useEngineStore.getState();
      if (e.status === "idle" || e.status === "error")
        return t("엔진이 떠 있지 않습니다. 엔진을 먼저 시작하세요");
      // 데스크톱 Z4: 네이티브 · 원격 엔진은 DB 파일을 제 폴더(원격이면 서버)에서 연다. 넣고 뺄 바이트가 없다 —
      // `usedatabase 1` 이 엔진 설정(`config.toml` `[database] url`)의 파일을 열고, 저장은 엔진이 그 파일에 쓴다.
      // L4: 붙을 항목이 데스크톱 폴더의 것이면 그 파일을 경로로 연다(`YXSETDATABASE`).
      if (engineOwnsFile()) {
        attached = null;
        const e = await resolveActive();
        const folder = await nativeFolderOf(e);
        return folder && e ? attachFolderFile(e, folder) : attachEngineFile();
      }
      set({ status: "attaching", message: null, location: "browser" });
      try {
        attached = null;
        const seq = ++attachSeq;
        const e = await ensureActive();
        if (e && db() && !get().settings.readonly) {
          const moved = await upgradeEntry(e, JOURNAL_HEADER, () =>
            set({ message: t("DB 를 새 형식으로 옮기는 중입니다. 처음 한 번만 합니다") }),
          );
          if (seq !== attachSeq) return null;
          if (moved) note(t("DB 를 새 형식으로 옮겼습니다"));
          set({ message: null });
        }
        const { base: row, journal: jrow } = await entryFiles(e);
        const zdb = row ? await isZdbFile(row) : !e || e.source === BROWSER_SOURCE_ID;
        const name = zdb ? ZDB_FILE : DB_FILE;
        if (name !== fsFile) {
          await engineFs("remove", fsFile);
          await engineFs("remove", journalOf(fsFile));
          fsFile = name;
        }
        knownBase = null;
        if (row) {
          const w = await engineFs("write", name, new Uint8Array(await row.arrayBuffer()));
          if (!w.ok) throw new Error(w.error ?? t("DB 파일을 엔진에 넣지 못했습니다"));
          knownBase = w.sig ?? null;
        } else {
          await engineFs("remove", name);
        }
        // 저널은 본 파일을 열 때 엔진이 다시 읽는다(db6) — 그 전에 놓아야 한다.
        if (jrow) {
          const w = await engineFs(
            "write",
            journalOf(name),
            new Uint8Array(await jrow.arrayBuffer()),
          );
          if (!w.ok) throw new Error(w.error ?? t("DB 파일을 엔진에 넣지 못했습니다"));
        } else {
          await engineFs("remove", journalOf(name));
        }
        baseSize = row?.size ?? 0;
        journalSize = jrow?.size ?? 0;
        // 앞 엔진(또는 DB 없던 때)의 답 없는 조회가 새 인사의 답을 가로채지 않게.
        ch().resetPairing();
        const s = get().settings;
        useEngineStore
          .getState()
          .send(info("usedatabase", 0), info("database_readonly", s.readonly ? 1 : 0), {
            kind: "raw",
            line: `YXSETDATABASE ${name}`,
          });
        const hello = await ch().request(queryOne([]), untilOne, ATTACH_TIMEOUT_MS);
        const err = replyError(hello);
        if (err) throw new Error(err);
        attached = e ? { id: e.id } : null;
        set({
          status: "on",
          dirty: false,
          active: activeOf(e),
          stored: e && row ? { size: storedSize(), savedAt: e.updatedAt } : null,
        });
        note(
          row
            ? t("붙임: 저장된 DB {kb}KB", { kb: (storedSize() / 1024).toFixed(1) })
            : t("붙임: 새 DB(비어 있음)"),
        );
        return null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({ status: "error", message: msg });
        note(t("붙이기 실패: {msg}", { msg }));
        return msg;
      }
    },

    detach: async () => {
      if (get().status !== "on") {
        set({ status: "off" });
        return null;
      }
      const why = claimForWrite();
      if (why) return why;
      if (!get().settings.readonly) {
        const err = await get().save(t("떼기 전"));
        if (err) return err;
      }
      useEngineStore.getState().send(info("usedatabase", 0));
      attached = null;
      set({ status: "off", view: null });
      note(t("뗌"));
      return null;
    },

    save: async (why = t("저장됨"), compact = false) => {
      if (get().status !== "on") return t("DB 가 붙어 있지 않습니다");
      if (get().settings.readonly) return t("읽기 전용 DB 는 저장하지 않습니다");
      const claim = claimForSave();
      if (claim) return claim;
      set({ busy: true });
      try {
        const r = await engineFs(compact ? "compact" : "save", fsFile, undefined, knownBase);
        if (r.ok && r.native) {
          set({ engineSavedAt: Date.now(), dirty: false });
          if (attached?.native) {
            await recordNativeSave();
            note(`${why}: ${get().enginePath ?? DB_FILE}`);
          } else note(`${why}: ${get().enginePath ?? DB_FILE} (${t("엔진 폴더")})`);
          return null;
        }
        if (get().location === "engine")
          return r.error ?? t("엔진이 DB 저장을 마쳤다고 답하지 않았습니다");
        // 본 파일을 싣지 않은 답은 「우리가 가진 것과 같다」는 뜻이다 — 정체가 없으면 믿을 수 없다.
        if (!r.ok || (!r.bytes && !r.sig))
          return r.error ?? t("엔진이 DB 파일을 돌려주지 않았습니다");
        // 붙인 뒤 이름이 바뀌었을 수 있다 — 파일 이름은 항목에서 다시 읽는다.
        const d = db() && attached ? await getEntry(attached.id) : null;
        let savedAt = Date.now();
        const { bytes, journal } = r;
        if (d) {
          const src = await sourceForEntry(d);
          await src.writeAtomic([
            ...(bytes ? [{ name: d.file, data: new Blob([bytes as BlobPart]) }] : []),
            { name: journalOf(d.file), data: journal ? new Blob([journal as BlobPart]) : null },
          ]);
          // 바꾼 시각은 소스가 정한다(폴더는 파일 시스템) — 정체의 `mtime` 을 거기에 맞춘다(다음 맞추기가 다시 재지 않게).
          savedAt = (await src.stat(d.file))?.mtime ?? savedAt;
          await recordSaved(d.id, savedAt, bytes ? fingerprintBytes(bytes, savedAt) : undefined);
        }
        knownBase = r.sig ?? null;
        if (bytes) baseSize = bytes.byteLength;
        journalSize = journal?.byteLength ?? 0;
        set({ stored: { size: storedSize(), savedAt }, dirty: false });
        const kb = (n: number) => (n / 1024).toFixed(1);
        const what = bytes
          ? `${kb(bytes.byteLength)}KB`
          : t("저널 {kb}KB", { kb: kb(journal?.byteLength ?? 0) });
        note(`${why}: ${what}${d ? "" : ` ${t("(이 브라우저는 저장소가 없어 이번 세션만)")}`}`);
        return null;
      } finally {
        set({ busy: false });
      }
    },

    refresh: async (moves) => {
      if (get().status !== "on") return t("DB 가 붙어 있지 않습니다");
      return readPosition(moves);
    },

    setComment: async (moves, text) => {
      const why = writable();
      if (why) return why;
      await ch().request(editComment(text, moves), null);
      set({ dirty: true });
      await reread(moves);
      return null;
    },

    setLabel: async (moves, target, label) => {
      const why = writable();
      if (why) return why;
      await ch().request(
        editLabel(target, label, moves, (m) => coord.toWire(m)),
        null,
      );
      set({ dirty: true });
      await reread(moves);
      return null;
    },

    setRecord: async (moves, mask, rec) => {
      const why = writable();
      if (why) return why;
      const r = await ch().request(editRecord(mask, rec, moves), untilOne);
      set({ dirty: true });
      await reread(moves);
      return replyError(r);
    },

    deleteHere: async (moves) => {
      const why = writable();
      if (why) return why;
      await ch().request(deleteOne(moves), null);
      set({ dirty: true });
      note(t("이 국면의 기록을 지움({n}수)", { n: moves.length }));
      await reread(moves);
      return null;
    },

    deleteAll: async (moves, scope) => {
      const why = writable();
      if (why) return why;
      set({ busy: true });
      try {
        note(
          t("일괄 삭제: {scope} ({n}수 아래)", { scope: deleteScopeTitle(scope), n: moves.length }),
        );
        const r = await ch().request(deleteAllCmd(scope, moves), untilDeleted, 120_000);
        set({ dirty: true });
        const err = replyError(r);
        await reread(moves);
        return err;
      } finally {
        set({ busy: false });
      }
    },

    exportCsv: async () => {
      if (get().status !== "on") return { error: t("DB 가 붙어 있지 않습니다") };
      // 엔진 폴더의 DB: 엔진이 CSV 를 제 폴더에 쓴다 — 메모리 FS 가 없어 꺼낼 수 없다. 자리를 알려 준다.
      if (get().location === "engine") return exportCsvInEngineFolder();
      const claim = claimForWrite();
      if (claim) return { error: claim };
      set({ busy: true });
      try {
        const r = await ch().request(
          { kind: "raw", line: `yxdbtotxtall\n${CSV_FILE}` },
          untilWrote,
          120_000,
        );
        const err = replyError(r);
        if (err) return { error: err };
        // **장벽.** Rapfi 는 `Wrote … database to …` 를 CSV 의 `std::ofstream` 이 **아직 열려 있을 때**
        // 낸다(dbcommand.cpp `databaseToTxt` — 파일은 그 뒤 스코프를 벗어나며 소멸자에서 비워진다).
        // 멀티 변형은 명령이 엔진 스레드에서 돌아 그 소멸자와 우리 FS 읽기가 경주하고, 느린 기계
        // (로컬 Celeron)에서는 0바이트를 읽었다 — CI 러너는 빨라서 이겼다. 엔진은 명령을 한 줄씩
        // 차례로 처리하므로 다음 명령의 답이 오면 앞 명령은 소멸자까지 끝났다. 가장 싼 질의 하나를
        // 왕복시키고 나서 읽는다(DB 저장은 `flush()` 가 파일을 닫은 뒤 알리므로 이것이 필요 없다).
        const barrier = await ch().request(queryOne([]), untilOne, 30_000);
        if (!barrier) return { error: t("엔진이 CSV 쓰기를 마쳤는지 답하지 않았습니다") };
        const f = await engineFs("read", CSV_FILE);
        await engineFs("remove", CSV_FILE);
        if (!f.ok || !f.bytes) return { error: f.error ?? t("CSV 를 읽지 못했습니다") };
        // 머리줄(`index,key,…`)은 늘 있다 — 비었으면 다 쓰기 전에 읽은 것이다.
        if (f.bytes.byteLength === 0) return { error: t("엔진이 빈 CSV 를 남겼습니다") };
        return { bytes: f.bytes };
      } finally {
        set({ busy: false });
      }
    },

    exportFile: async (onProgress) => {
      if (get().location === "engine" && get().status !== "off") return { error: engineFileNote() };
      // 붙어 있으면 지금 것을 먼저 저장 — 내려받는 파일이 엔진의 최신이어야 한다.
      // 저널이 있으면 접어서(`compact`) 본 파일 하나가 전부를 담게 한다.
      if (get().status === "on" && !get().settings.readonly) {
        const err = await get().save(t("내보내기 전 저장"), true);
        if (err) return { error: err };
      }
      const { base, journal } = await entryFiles(await resolveActive());
      if (journal && journal.size > JOURNAL_HEADER)
        return { error: t("저널에 접히지 않은 변경이 있습니다. DB 를 붙인 뒤 내보내세요") };
      if (!base) return { error: t("저장된 DB 파일이 없습니다") };
      set({ busy: true });
      try {
        return { file: await asYixindb(base, onProgress) };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      } finally {
        set({ busy: false });
      }
    },

    importFile: async (data) => {
      if (get().location === "engine" && get().status !== "off") return engineFileNote();
      if (!db()) return t("이 브라우저는 저장소(IndexedDB)를 쓸 수 없습니다");
      const wasOn = get().status === "on";
      if (wasOn) {
        const claim = claimForWrite();
        if (claim) return claim;
        // 지금 DB 는 버린다 — 떼기 전 저장은 하지 않는다(덮어쓸 파일이다).
        useEngineStore.getState().send(info("usedatabase", 0));
        attached = null;
        set({ status: "off", view: null });
      }
      const e = await ensureActive();
      if (!e) return t("이 브라우저는 저장소(IndexedDB)를 쓸 수 없습니다");
      const blob = data instanceof Blob ? data : new Blob([data as BlobPart]);
      let savedAt = Date.now();
      try {
        const src = await sourceForEntry(e);
        await src.writeAtomic([
          { name: e.file, data: blob },
          { name: journalOf(e.file), data: null },
        ]);
        savedAt = (await src.stat(e.file))?.mtime ?? savedAt;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
      await recordSaved(e.id, savedAt, await fingerprintOf(blob, savedAt));
      baseSize = blob.size;
      journalSize = 0;
      set({ active: activeOf(e), stored: { size: blob.size, savedAt } });
      note(t("가져옴: {kb}KB", { kb: (blob.size / 1024).toFixed(1) }));
      if (wasOn || (get().settings.enabled && useEngineStore.getState().status !== "idle"))
        return get().attach();
      return null;
    },

    clearFile: async () => {
      if (get().location === "engine" && get().status !== "off") return engineFileNote();
      const wasOn = get().status === "on";
      if (wasOn) {
        const claim = claimForWrite();
        if (claim) return claim;
        useEngineStore.getState().send(info("usedatabase", 0));
        attached = null;
        set({ status: "off", view: null });
      }
      const e = await resolveActive();
      if (e && db()) {
        try {
          await (
            await sourceForEntry(e)
          ).writeAtomic([
            { name: e.file, data: null },
            { name: journalOf(e.file), data: null },
          ]);
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
        await recordSaved(e.id, Date.now(), null);
      }
      baseSize = journalSize = 0;
      set({ stored: null });
      note(t("저장된 DB 를 지움"));
      return wasOn ? get().attach() : null;
    },

    switchTo: async (id) => {
      if (get().status === "attaching") return t("이미 붙이는 중입니다");
      const next = await getEntry(id);
      if (!next) return t("라이브러리에 없는 DB 입니다");
      // 네이티브 · 원격 엔진은 제 파일을 연다 — 바꿔 붙일 수 있는 것은 데스크톱 폴더의 DB(경로로 연다)뿐이다.
      const engineFile =
        engineOwnsFile() || (get().location === "engine" && get().status !== "off");
      if (engineFile && !(await nativeFolderOf(next)))
        return useEngineStore.getState().engine.variant === "native"
          ? t("데스크톱 엔진은 폴더의 DB 만 붙일 수 있습니다. 라이브러리에서 폴더를 여세요")
          : engineFileNote();
      const wasOn = get().status === "on";
      if (wasOn && attached?.id === id) {
        await selectEntry(id);
        return null;
      }
      if (wasOn) {
        const why = claimForWrite();
        if (why) return why;
        // 쉬는 파일 불변식 — 떼는 파일은 저널을 접은 한 벌로 남긴다(병합 · 분리 · 다른 프로그램이 파일 하나만 본다).
        if (!get().settings.readonly) {
          const err = await get().save(t("바꾸기 전 저장"), true);
          if (err) return err;
        }
        useEngineStore.getState().send(info("usedatabase", 0));
        attached = null;
        set({ status: "off", view: null });
      }
      await selectEntry(id);
      await get().loadStored();
      note(t("DB 바꿈: {title}", { title: next.title }));
      // 데스크톱 폴더의 DB 는 열면 바로 붙인다 — 엔진의 설정 DB 대신 이 파일이어야 한다.
      if (engineOwnsFile()) {
        const st = useEngineStore.getState().status;
        return st === "ready" || st === "searching" ? get().attach() : null;
      }
      const st = useEngineStore.getState().status;
      const engineUp = st === "ready" || st === "searching";
      if (wasOn || (get().settings.enabled && engineUp)) return get().attach();
      return null;
    },

    release: async () => {
      if (get().status !== "on") return null;
      const why = claimForWrite();
      if (why) return why;
      if (!get().settings.readonly) {
        const err = await get().save(t("이름 바꾸기 전 저장"), true);
        if (err) return err;
      }
      useEngineStore.getState().send(info("usedatabase", 0));
      attached = null;
      set({ status: "off", view: null });
      return null;
    },
  };
});

// ── 증명이 쓰는 손잡이 ─────────────────────────────────────────────────

/** 증명의 DB 단계(main.c `prove_send_query` · `prove_send_edit`). 붙어 있지 않으면 null. */
export interface ProveDb {
  /** 이 국면의 기록 — 라벨 문자 코드 · 값 · 깊이. 답이 없으면 null. */
  query(moves: readonly Move[]): Promise<{ label: number; value: number; depth: number } | null>;
  /** 증명된 마디를 적는다(마스크 7). 읽기 전용이면 쓰지 않고 false. */
  write(moves: readonly Move[], winForStm: boolean, value: number, depth: number): Promise<boolean>;
}

export function proveDb(): ProveDb | null {
  const s = useDbStore.getState();
  if (s.status !== "on") return null;
  return {
    query: async (moves) => {
      const r = await ch().request(queryOne(moves), untilOne);
      const one = r?.lines.find((l) => l.kind === "one");
      return one && one.kind === "one"
        ? { label: one.label, value: one.value, depth: one.depth }
        : null;
    },
    write: async (moves, winForStm, value, depth) => {
      if (useDbStore.getState().settings.readonly) return false;
      const r = await ch().request(
        editRecord(
          7,
          {
            tag: proveWriteTag(winForStm),
            value: Math.max(-30000, Math.min(30000, value)),
            depth: depth > 0 ? depth : 1,
          },
          moves,
        ),
        untilOne,
      );
      useDbStore.setState({ dirty: true });
      return r !== null;
    },
  };
}

// ── 기동 · 자동 저장 · 숨길 때 저장 ─────────────────────────────────────

let wired = false;

/** 앱이 한 번 부른다(`main.tsx`). 시험은 부르지 않는다. */
export function wireDatabase(): void {
  if (wired) return;
  wired = true;
  void useDbStore.getState().loadStored();
  onEngineBooted(() => {
    // 새 엔진의 메모리 FS 는 비어 있다 — 앞 엔진에 붙어 있던 DB 는 이미 없다.
    // 네이티브 · 원격이면 DB 는 엔진 폴더의 파일이다(데스크톱 Z4).
    attached = null;
    useDbStore.setState({
      status: "off",
      view: null,
      location: engineOwnsFile() ? "engine" : "browser",
      enginePath: null,
      engineSavedAt: null,
    });
    channel?.resetPairing();
    if (useDbStore.getState().settings.enabled) void useDbStore.getState().attach();
  });
  // 분석 중이어도 된다 — 저장은 분석을 끄지 않고 잠깐 비켜 세울 뿐이다(`claimForSave`).
  const idle = () => useEngineStore.getState().status === "ready" && !engineHeld();
  setInterval(() => {
    const s = useDbStore.getState();
    if (s.status !== "on" || !s.settings.autoSave || s.settings.readonly || s.busy) return;
    const last = (s.location === "engine" ? s.engineSavedAt : s.stored?.savedAt) ?? 0;
    if (Date.now() - last < s.settings.autoSaveMinutes * 60_000) return;
    if (!idle()) return;
    void s.save(t("자동 저장"));
  }, 60_000);
  document.addEventListener("visibilitychange", () => {
    const s = useDbStore.getState();
    if (document.visibilityState !== "hidden") return;
    if (s.status !== "on" || s.settings.readonly || !s.dirty || s.busy || !idle()) return;
    void s.save(t("탭을 숨길 때 저장"));
  });
}

/** 시험 전용 — 길을 갈아 끼운다. */
export function setDbPortForTest(p: DbPort | null): void {
  channel?.close();
  attached = null;
  knownBase = null;
  fsFile = DB_FILE;
  channel = p
    ? new DbChannel(
        p,
        DEFAULT_SIZE,
        (r, c) => coord.fromWire(r, c),
        (l) => lineHook?.(l),
      )
    : null;
  useDbStore.setState({
    settings: DEFAULT_DB_SETTINGS,
    status: "off",
    message: null,
    stored: null,
    active: null,
    dirty: false,
    busy: false,
    view: null,
    log: [],
    location: "browser",
    enginePath: null,
    engineSavedAt: null,
  });
}

export { EMPTY_DB_SNAPSHOT };

/** 스모크 · 개발자 도구가 DB 상태를 꺼내 보는 손잡이(`__rapfiDb()`). */
if (typeof window !== "undefined") {
  (window as unknown as { __rapfiDb: () => unknown }).__rapfiDb = () => {
    const s = useDbStore.getState();
    const snap = s.view?.snapshot ?? null;
    return {
      status: s.status,
      message: s.message,
      stored: s.stored,
      active: s.active,
      dirty: s.dirty,
      moves: s.view?.moves.length ?? null,
      cells: snap
        ? [...snap.cells.values()].map((c) => ({
            x: c.move.x,
            y: c.move.y,
            tag: c.tag,
            text: c.text,
          }))
        : [],
      comment: snap?.comment ?? null,
      entry: snap?.entry ?? null,
      log: s.log,
      location: s.location,
      enginePath: s.enginePath,
    };
  };
}
