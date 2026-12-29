import { create } from "zustand";
import type { WorkspaceState } from "@/ipc/types";

export type GlobalProjectTab = {
  kind: "projectTab";
  key: string;
  projectId: string;
  tabId: string;
  tabKind: "file" | "diff";
  relPath: string;
  title: string;
};

export type GlobalLooseFileTab = {
  kind: "looseFile";
  key: string;
  fileId: string;
};

export type GlobalTab = GlobalProjectTab | GlobalLooseFileTab;

const STORAGE_KEY = "hammer:global-tabs:v1";

export function makeProjectTabKey(projectId: string, tabId: string): string {
  return `project:${projectId}:${tabId}`;
}

export function makeLooseTabKey(fileId: string): string {
  return `file:${fileId}`;
}

function persistGlobalTabs(tabs: GlobalTab[]) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    // Diff tabs are transient; persist file tabs & loose file tabs only.
    const persistable = tabs.filter(
      (t) => t.kind === "looseFile" || t.tabKind === "file",
    );
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(persistable));
  } catch {
    // Ignore storage errors (e.g. quota or test environment)
  }
}

function loadPersistedGlobalTabs(): GlobalTab[] {
  try {
    if (typeof window === "undefined" || !window.localStorage) return [];
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: GlobalTab[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (obj.kind === "looseFile" && typeof obj.fileId === "string" && obj.fileId) {
        const key = makeLooseTabKey(obj.fileId);
        if (seen.has(key)) continue;
        seen.add(key);
        valid.push({ kind: "looseFile", key, fileId: obj.fileId });
      } else if (
        obj.kind === "projectTab" &&
        typeof obj.projectId === "string" &&
        typeof obj.tabId === "string" &&
        typeof obj.relPath === "string" &&
        typeof obj.title === "string" &&
        obj.tabKind === "file"
      ) {
        const key = makeProjectTabKey(obj.projectId, obj.tabId);
        if (seen.has(key)) continue;
        seen.add(key);
        valid.push({
          kind: "projectTab",
          key,
          projectId: obj.projectId,
          tabId: obj.tabId,
          tabKind: "file",
          relPath: obj.relPath,
          title: obj.title,
        });
      }
    }
    return valid;
  } catch {
    return [];
  }
}

interface GlobalTabsStoreState {
  tabs: GlobalTab[];

  upsertProjectTab: (tab: {
    projectId: string;
    tabId: string;
    tabKind: "file" | "diff";
    relPath: string;
    title: string;
  }) => void;
  upsertLooseTab: (fileId: string) => void;
  removeTabByKey: (key: string) => void;
  removeProjectTab: (projectId: string, tabId: string) => void;
  removeProjectTabs: (projectId: string) => void;
  removeProjectDiffTabs: (projectId: string) => void;
  removeLooseTab: (fileId: string) => void;
  pruneMissingEntries: (ws: Pick<WorkspaceState, "projects" | "files">) => void;
  hydrateFromStorage: (ws: Pick<WorkspaceState, "projects" | "files">) => void;
  clear: () => void;
}

export const useGlobalTabsStore = create<GlobalTabsStoreState>((set) => ({
  tabs: [],

  upsertProjectTab: ({ projectId, tabId, tabKind, relPath, title }) => {
    const key = makeProjectTabKey(projectId, tabId);
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.key === key);
      const nextEntry: GlobalProjectTab = {
        kind: "projectTab",
        key,
        projectId,
        tabId,
        tabKind,
        relPath,
        title,
      };
      if (idx !== -1) {
        const cur = s.tabs[idx];
        if (
          cur.kind === "projectTab" &&
          cur.title === title &&
          cur.relPath === relPath &&
          cur.tabKind === tabKind
        ) {
          return s;
        }
        const next = [...s.tabs];
        next[idx] = nextEntry;
        persistGlobalTabs(next);
        return { tabs: next };
      }
      const next = [...s.tabs, nextEntry];
      persistGlobalTabs(next);
      return { tabs: next };
    });
  },

  upsertLooseTab: (fileId) => {
    if (!fileId) return;
    const key = makeLooseTabKey(fileId);
    set((s) => {
      if (s.tabs.some((t) => t.key === key)) return s;
      const next: GlobalTab[] = [...s.tabs, { kind: "looseFile", key, fileId }];
      persistGlobalTabs(next);
      return { tabs: next };
    });
  },

  removeTabByKey: (key) => {
    set((s) => {
      if (!s.tabs.some((t) => t.key === key)) return s;
      const next = s.tabs.filter((t) => t.key !== key);
      persistGlobalTabs(next);
      return { tabs: next };
    });
  },

  removeProjectTab: (projectId, tabId) => {
    const key = makeProjectTabKey(projectId, tabId);
    set((s) => {
      if (!s.tabs.some((t) => t.key === key)) return s;
      const next = s.tabs.filter((t) => t.key !== key);
      persistGlobalTabs(next);
      return { tabs: next };
    });
  },

  removeProjectTabs: (projectId) => {
    set((s) => {
      if (!s.tabs.some((t) => t.kind === "projectTab" && t.projectId === projectId)) {
        return s;
      }
      const next = s.tabs.filter(
        (t) => !(t.kind === "projectTab" && t.projectId === projectId),
      );
      persistGlobalTabs(next);
      return { tabs: next };
    });
  },

  removeProjectDiffTabs: (projectId) => {
    set((s) => {
      if (
        !s.tabs.some(
          (t) =>
            t.kind === "projectTab" &&
            t.projectId === projectId &&
            t.tabKind === "diff",
        )
      ) {
        return s;
      }
      const next = s.tabs.filter(
        (t) =>
          !(
            t.kind === "projectTab" &&
            t.projectId === projectId &&
            t.tabKind === "diff"
          ),
      );
      persistGlobalTabs(next);
      return { tabs: next };
    });
  },

  removeLooseTab: (fileId) => {
    const key = makeLooseTabKey(fileId);
    set((s) => {
      if (!s.tabs.some((t) => t.key === key)) return s;
      const next = s.tabs.filter((t) => t.key !== key);
      persistGlobalTabs(next);
      return { tabs: next };
    });
  },

  pruneMissingEntries: (ws) => {
    const projectIds = new Set(ws.projects.map((p) => p.id));
    const fileIds = new Set(ws.files.map((f) => f.id));
    set((s) => {
      const next = s.tabs.filter((t) =>
        t.kind === "projectTab"
          ? projectIds.has(t.projectId)
          : fileIds.has(t.fileId),
      );
      if (next.length === s.tabs.length) return s;
      persistGlobalTabs(next);
      return { tabs: next };
    });
  },

  hydrateFromStorage: (ws) => {
    const projectIds = new Set(ws.projects.map((p) => p.id));
    const fileIds = new Set(ws.files.map((f) => f.id));
    const stored = loadPersistedGlobalTabs().filter((t) =>
      t.kind === "projectTab"
        ? projectIds.has(t.projectId)
        : fileIds.has(t.fileId),
    );
    set((s) => {
      const merged: GlobalTab[] = [...stored];
      const seen = new Set(merged.map((t) => t.key));
      for (const existing of s.tabs) {
        const stillValid =
          existing.kind === "projectTab"
            ? projectIds.has(existing.projectId)
            : fileIds.has(existing.fileId);
        if (stillValid && !seen.has(existing.key)) {
          seen.add(existing.key);
          merged.push(existing);
        }
      }
      persistGlobalTabs(merged);
      return { tabs: merged };
    });
  },

  clear: () => {
    set({ tabs: [] });
  },
}));
