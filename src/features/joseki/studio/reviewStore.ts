import { create } from "zustand";
import {
  cleanDraft,
  draftSummary,
  type DraftStatus,
  type JosekiDraft,
} from "../../../core/curriculum/draft";
import { cleanFacts, type FactsFile } from "../../../core/curriculum/facts";
import { nodeAt } from "../../../core/joseki/tree";
import { t } from "../../../i18n/i18n";
import { useStudio } from "./studioStore";

/**
 * 스튜디오 «검토»의 상태(정석 확장 P3) — 이 PC 의 `content/joseki/drafts/` 를 개발 서버(`scripts/studio-plugin.ts`)로
 * 읽는다. 배포된 사이트 · 빌드 미리보기에는 그 길이 없어 «검토»가 보이지 않는다(`status: "none"`).
 *
 * 초안은 열 때마다 검증한다(`cleanDraft`) — 파일은 손이나 Claude 가 쓴 것이라 무엇이든 들어 있을 수 있다.
 * 승인은 초안을 스튜디오 작업본에 얹고(`useStudio.mergeDraft` — 되돌리기로 무를 수 있다) 파일의 `status` 를 바꾼다.
 */

export const DRAFTS_ENDPOINT = `${import.meta.env.BASE_URL}__studio/drafts`;

export interface DraftInfo {
  id: string;
  title: string;
  status: DraftStatus;
  created: string;
  author: string;
  courses: number;
  lessons: number;
  facts: boolean;
  /** 형식이 아니라 읽지 못한 파일. */
  broken: boolean;
}

interface Open {
  draft: JosekiDraft;
  problems: string[];
  facts: FactsFile | null;
}

interface ReviewState {
  status: "unknown" | "none" | "ready";
  list: DraftInfo[];
  /** 연 초안. */
  open: Open | null;
  /** 연 초안에서 고른 레슨과 그 트리 커서. */
  lesson: string | null;
  path: number[];
  busy: boolean;

  probe: () => Promise<void>;
  openDraft: (id: string) => Promise<boolean>;
  close: () => void;
  pickLesson: (id: string | null) => void;
  go: (path: number[]) => void;
  approve: () => Promise<void>;
  reject: () => Promise<void>;
}

const isJson = (res: Response) =>
  res.ok && (res.headers.get("content-type") ?? "").includes("application/json");

function infoOf(file: string, raw: unknown, facts: boolean): DraftInfo {
  const id = file.replace(/\.json$/, "");
  const clean = cleanDraft(raw);
  if (!clean)
    return {
      id,
      title: id,
      status: "draft",
      created: "",
      author: "",
      courses: 0,
      lessons: 0,
      facts,
      broken: true,
    };
  const sum = draftSummary(clean.draft);
  return {
    id,
    title: clean.draft.title,
    status: clean.draft.status,
    created: clean.draft.created,
    author: clean.draft.author ?? "",
    courses: sum.courses,
    lessons: sum.lessons,
    facts,
    broken: false,
  };
}

/** 고른 레슨 — 없으면 초안의 첫 레슨. */
export function lessonIn(open: Open | null, id: string | null) {
  if (!open) return null;
  for (const c of open.draft.courses)
    for (const l of c.lessons) if (!id || l.id === id) return { course: c, lesson: l };
  return null;
}

export const useReview = create<ReviewState>((set, get) => {
  const setStatus = async (id: string, status: DraftStatus): Promise<boolean> => {
    try {
      const res = await fetch(`${DRAFTS_ENDPOINT}/${id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      return isJson(res) && ((await res.json()) as { ok?: boolean }).ok === true;
    } catch {
      return false;
    }
  };

  return {
    status: "unknown",
    list: [],
    open: null,
    lesson: null,
    path: [],
    busy: false,

    probe: async () => {
      try {
        const res = await fetch(DRAFTS_ENDPOINT, { cache: "no-store" });
        if (!isJson(res)) return set({ status: "none", list: [] });
        const body = (await res.json()) as {
          drafts?: { file?: unknown; raw?: unknown; facts?: unknown }[];
        };
        const list = (body.drafts ?? [])
          .filter(
            (d): d is { file: string; raw: unknown; facts?: unknown } => typeof d.file === "string",
          )
          .map((d) => infoOf(d.file, d.raw, d.facts === true))
          // 검토할 것 먼저, 그 안에서 새것 먼저.
          .sort(
            (a, b) =>
              Number(a.status !== "draft") - Number(b.status !== "draft") ||
              b.created.localeCompare(a.created) ||
              a.id.localeCompare(b.id),
          );
        set({ status: "ready", list });
      } catch {
        set({ status: "none", list: [] });
      }
    },

    openDraft: async (id) => {
      set({ busy: true });
      try {
        const res = await fetch(`${DRAFTS_ENDPOINT}/${id}`, { cache: "no-store" });
        if (!isJson(res)) throw new Error(String(res.status));
        const body = (await res.json()) as { draft?: unknown; facts?: unknown };
        const clean = cleanDraft(body.draft);
        if (!clean) {
          useStudio.getState().tell(t("초안 형식(zenyth-joseki-draft)이 아닙니다: {id}", { id }));
          return false;
        }
        set({
          open: { draft: clean.draft, problems: clean.problems, facts: cleanFacts(body.facts) },
          lesson: null,
          path: [],
        });
        return true;
      } catch {
        useStudio.getState().tell(t("초안을 읽지 못했습니다: {id}", { id }));
        return false;
      } finally {
        set({ busy: false });
      }
    },
    close: () => set({ open: null, lesson: null, path: [] }),
    pickLesson: (lesson) => set({ lesson, path: [] }),
    go: (path) => {
      const found = lessonIn(get().open, get().lesson);
      if (found && nodeAt(found.lesson.root, path)) set({ path });
    },

    approve: async () => {
      const open = get().open;
      if (!open) return;
      set({ busy: true });
      const first = useStudio.getState().mergeDraft(open.draft);
      const ok = await setStatus(open.draft.id, "approved");
      set({ busy: false, open: null, lesson: null, path: [] });
      useStudio.getState().tell(
        ok
          ? t(
              "«{title}» 을(를) 작업본에 넣었습니다. 살펴본 뒤 저장소에 저장하고 pnpm curriculum:publish 로 싣습니다",
              {
                title: open.draft.title,
              },
            )
          : t("작업본에 넣었지만 초안 파일의 상태를 바꾸지 못했습니다"),
      );
      if (first) useStudio.getState().select({ kind: "lesson", id: first });
      void get().probe();
    },
    reject: async () => {
      const open = get().open;
      if (!open) return;
      set({ busy: true });
      const ok = await setStatus(open.draft.id, "rejected");
      set({ busy: false });
      useStudio.getState().tell(
        ok
          ? t("«{title}» 을(를) 반려했습니다. 파일은 그대로 남습니다", {
              title: open.draft.title,
            })
          : t("초안 파일의 상태를 바꾸지 못했습니다"),
      );
      if (ok) set({ open: { ...open, draft: { ...open.draft, status: "rejected" } } });
      void get().probe();
    },
  };
});
