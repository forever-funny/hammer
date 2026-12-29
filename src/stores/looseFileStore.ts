import { create } from "zustand";
import { api, parseAppError } from "@/ipc/client";
import type { FileContent, LooseFileUiState, Scope } from "@/ipc/types";
import { disposeLooseModel } from "@/windows/project/editor/monacoModels";
import { useAppConfigStore } from "./appConfigStore";
import { useDirtyRegistry } from "./dirtyRegistry";
import { useNotifications } from "./notifications";

export interface LooseFileSession {
  fileId: string;
  name: string;
  path: string;
  temporary: boolean;
  content: FileContent | null;
  loading: boolean;
  currentText: string;
  savedText: string;
  encoding: string;
  hasBom: boolean;
  eol: string;
  mtimeMs: number;
  languageOverride?: string;
  wordWrapOverride?: boolean;
  markdownMode: "source" | "split" | "preview";
  markdownModeCustomized?: boolean;
  svgAsSource: boolean;
  deletedExternally: boolean;
  bannerDismissed: boolean;
  cursorLine: number;
  cursorCol: number;
  scrollTop: number;
}

export interface LooseExternalConflict {
  fileId: string;
  path: string;
  diskContent: FileContent;
}

interface LooseFileStoreState {
  sessions: Record<string, LooseFileSession>;
  externalConflict: LooseExternalConflict | null;

  openLooseFile: (
    fileId: string,
    meta: { name: string; path: string; temporary?: boolean },
    opts?: { encodingOverride?: string; forceText?: boolean; reload?: boolean },
  ) => Promise<void>;
  updateText: (fileId: string, text: string) => void;
  updateCursor: (fileId: string, line: number, col: number, scrollTop?: number) => void;
  saveLooseFile: (
    fileId: string,
    overrideEncoding?: string,
    forceOverwrite?: boolean,
  ) => Promise<boolean>;
  saveTempFileAs: (
    fileId: string,
    overrideEncoding?: string,
  ) => Promise<boolean>;
  saveAllDirtyLooseFiles: () => Promise<boolean>;
  renameSession: (fileId: string, name: string) => void;
  setLanguage: (fileId: string, langId: string) => void;
  setWordWrap: (fileId: string, wordWrap: boolean) => void;
  setEol: (fileId: string, eol: "LF" | "CRLF") => void;
  setEncoding: (fileId: string, encoding: string) => void;
  setMarkdownMode: (fileId: string, mode: "source" | "split" | "preview") => void;
  toggleSvgMode: (fileId: string) => Promise<void>;
  dismissFormatBanner: (fileId: string, permanently?: boolean) => Promise<void>;
  reloadWithEncoding: (fileId: string, encoding: string) => Promise<void>;
  handleExternalChange: (fileId: string, kind: "modified" | "removed" | string) => Promise<void>;
  resolveExternalConflict: (choice: "disk" | "memory") => void;
  removeSession: (fileId: string) => void;
  flushDraft: (fileId: string) => Promise<void>;
  flushAllDrafts: () => Promise<void>;
  getDirtySessions: () => LooseFileSession[];
  isDirty: (fileId: string) => boolean;
}

const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
const looseDraftTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearLooseDraftTimer(fileId: string) {
  const prev = looseDraftTimers.get(fileId);
  if (prev) {
    clearTimeout(prev);
    looseDraftTimers.delete(fileId);
  }
}

function schedulePersistUi(fileId: string, session: LooseFileSession) {
  const prev = persistTimers.get(fileId);
  if (prev) clearTimeout(prev);
  persistTimers.set(
    fileId,
    setTimeout(() => {
      const ui: LooseFileUiState = {
        cursorLine: session.cursorLine,
        cursorCol: session.cursorCol,
        scrollTop: session.scrollTop,
        markdownMode: session.markdownModeCustomized ? session.markdownMode : undefined,
        markdownModeCustomized: session.markdownModeCustomized,
        languageOverride: session.languageOverride,
        encodingOverride: session.encoding !== "UTF-8" ? session.encoding : undefined,
      };
      void api.looseUiSave(fileId, ui).catch(() => {});
    }, 350),
  );
}

function suggestedExtensionForLanguage(langId?: string): string {
  switch (langId) {
    case "json":
      return ".json";
    case "markdown":
      return ".md";
    case "xml":
      return ".xml";
    case "yaml":
      return ".yaml";
    case "toml":
      return ".toml";
    case "sql":
      return ".sql";
    case "typescript":
      return ".ts";
    case "javascript":
      return ".js";
    case "python":
      return ".py";
    case "rust":
      return ".rs";
    case "java":
      return ".java";
    case "go":
      return ".go";
    case "html":
      return ".html";
    case "css":
      return ".css";
    case "shell":
      return ".sh";
    default:
      return ".txt";
  }
}

function isSessionDirty(s: LooseFileSession | undefined): boolean {
  return Boolean(s && s.content?.kind === "text" && s.currentText !== s.savedText);
}

export const useLooseFileStore = create<LooseFileStoreState>((set, get) => ({
  sessions: {},
  externalConflict: null,

  openLooseFile: async (fileId, meta, opts) => {
    const existing = get().sessions[fileId];
    const isTemporary = Boolean(meta.temporary);
    if (
      existing &&
      !existing.loading &&
      existing.content &&
      !opts?.encodingOverride &&
      opts?.forceText === undefined &&
      !opts?.reload
    ) {
      // Keep updated name/path/temporary flag if relocated or promoted
      if (
        existing.name !== meta.name ||
        existing.path !== meta.path ||
        existing.temporary !== isTemporary
      ) {
        set((s) => ({
          sessions: {
            ...s.sessions,
            [fileId]: {
              ...existing,
              name: meta.name,
              path: meta.path,
              temporary: isTemporary,
            },
          },
        }));
      }
      return;
    }

    const isMd = /\.(md|markdown|mdx)$/i.test(meta.name);
    let savedUi: LooseFileUiState = {};
    if (!existing) {
      try {
        savedUi = await api.looseUiLoad(fileId);
      } catch {
        // ignore
      }
      const placeholder: LooseFileSession = {
        fileId,
        name: meta.name,
        path: meta.path,
        temporary: isTemporary,
        content: null,
        loading: true,
        currentText: "",
        savedText: "",
        encoding: savedUi.encodingOverride ?? "UTF-8",
        hasBom: false,
        eol: "LF",
        mtimeMs: 0,
        languageOverride: savedUi.languageOverride,
        markdownMode: savedUi.markdownMode ?? (isMd ? "preview" : "source"),
        markdownModeCustomized: Boolean(savedUi.markdownModeCustomized),
        svgAsSource: false,
        deletedExternally: false,
        bannerDismissed: false,
        cursorLine: savedUi.cursorLine ?? 1,
        cursorCol: savedUi.cursorCol ?? 1,
        scrollTop: savedUi.scrollTop ?? 0,
      };
      set((s) => ({ sessions: { ...s.sessions, [fileId]: placeholder } }));
    }

    const scope: Scope = { file: fileId };
    try {
      const effectiveEnc =
        opts?.encodingOverride ?? savedUi.encodingOverride ?? null;
      const fc = await api.fsReadFile(
        scope,
        "",
        effectiveEnc,
        opts?.forceText ?? false,
      );
      const diskText = fc.text ?? "";
      let effectiveText = diskText;
      let effectiveEncoding = fc.encoding;
      let effectiveHasBom = fc.hasBom;
      let effectiveEol = fc.eol;

      // Restore Notepad++-style unsaved draft for loose file if present
      if (fc.kind === "text" && !opts?.encodingOverride && !opts?.reload) {
        const draft = await api.fsDraftLoad(scope, "").catch(() => null);
        if (draft && draft.text !== diskText) {
          effectiveText = draft.text;
          effectiveEncoding = draft.encoding || fc.encoding;
          effectiveHasBom = draft.hasBom;
          effectiveEol = draft.eol || fc.eol;
        }
      }

      set((s) => {
        const cur = s.sessions[fileId];
        if (!cur) return s;
        return {
          sessions: {
            ...s.sessions,
            [fileId]: {
              ...cur,
              name: meta.name,
              path: meta.path,
              temporary: isTemporary,
              content: fc,
              loading: false,
              currentText: effectiveText,
              savedText: diskText,
              encoding: effectiveEncoding,
              hasBom: effectiveHasBom,
              eol: effectiveEol,
              mtimeMs: fc.mtimeMs,
              deletedExternally: false,
              svgAsSource: opts?.forceText ?? cur.svgAsSource,
            },
          },
        };
      });
      useDirtyRegistry
        .getState()
        .setFileDirty(fileId, fc.kind === "text" && effectiveText !== diskText);
    } catch (err) {
      const appErr = parseAppError(err);
      set((s) => {
        const cur = s.sessions[fileId];
        if (!cur) return s;
        return {
          sessions: {
            ...s.sessions,
            [fileId]: {
              ...cur,
              loading: false,
              deletedExternally: appErr.code === "NOT_FOUND",
            },
          },
        };
      });
      if (appErr.code !== "NOT_FOUND") {
        useNotifications
          .getState()
          .push(
            "error",
            `无法打开独立文件：${meta.name}`,
            appErr.detail ?? appErr.message,
          );
      }
    }
  },

  updateText: (fileId, text) => {
    set((s) => {
      const cur = s.sessions[fileId];
      if (!cur) return s;
      const next = { ...cur, currentText: text };
      useDirtyRegistry.getState().setFileDirty(fileId, isSessionDirty(next));
      return { sessions: { ...s.sessions, [fileId]: next } };
    });

    const cur = get().sessions[fileId];
    if (!cur || cur.content?.kind !== "text") return;
    const scope: Scope = { file: fileId };
    clearLooseDraftTimer(fileId);
    if (text === cur.savedText) {
      void api.fsDraftDelete(scope, "").catch(() => {});
    } else {
      looseDraftTimers.set(
        fileId,
        setTimeout(() => {
          looseDraftTimers.delete(fileId);
          const latest = get().sessions[fileId];
          if (latest && isSessionDirty(latest)) {
            void api
              .fsDraftSave(scope, "", {
                text: latest.currentText,
                encoding: latest.encoding,
                hasBom: latest.hasBom,
                eol: latest.eol,
                baseMtimeMs: latest.mtimeMs,
                updatedAtMs: Date.now(),
              })
              .catch(() => {});
          }
        }, 250),
      );
    }
  },

  updateCursor: (fileId, cursorLine, cursorCol, scrollTop) => {
    set((s) => {
      const cur = s.sessions[fileId];
      if (!cur) return s;
      const next: LooseFileSession = {
        ...cur,
        cursorLine,
        cursorCol,
        scrollTop: scrollTop ?? cur.scrollTop,
      };
      schedulePersistUi(fileId, next);
      return { sessions: { ...s.sessions, [fileId]: next } };
    });
  },

  saveLooseFile: async (fileId, overrideEncoding, forceOverwrite = false) => {
    const cur = get().sessions[fileId];
    if (!cur || cur.content?.kind !== "text") return true;
    if (cur.temporary) {
      return get().saveTempFileAs(fileId, overrideEncoding);
    }
    clearLooseDraftTimer(fileId);

    const scope: Scope = { file: fileId };
    const targetEnc = overrideEncoding ?? cur.encoding;
    const textToWrite = cur.currentText;
    try {
      const res = await api.fsWriteFile({
        scope,
        relPath: "",
        text: textToWrite,
        encoding: targetEnc,
        hasBom: cur.hasBom,
        eol: cur.eol,
        expectedMtimeMs: forceOverwrite ? null : cur.mtimeMs || null,
      });
      void api.fsDraftDelete(scope, "").catch(() => {});
      set((s) => {
        const latest = s.sessions[fileId];
        if (!latest) return s;
        const next: LooseFileSession = {
          ...latest,
          savedText: textToWrite,
          encoding: targetEnc,
          mtimeMs: res.mtimeMs,
          deletedExternally: false,
        };
        schedulePersistUi(fileId, next);
        return { sessions: { ...s.sessions, [fileId]: next } };
      });
      useDirtyRegistry.getState().setFileDirty(fileId, isSessionDirty(get().sessions[fileId]));
      useAppConfigStore.getState().flashStatus(`已保存：${cur.name}`);
      return true;
    } catch (err) {
      const appErr = parseAppError(err);
      if (appErr.code === "ENCODING_LOSS") {
        const convert = window.confirm(
          `${appErr.message}\n点击「确定」将转换为 UTF-8 保存。`,
        );
        if (convert) {
          return get().saveLooseFile(fileId, "UTF-8", forceOverwrite);
        }
        return false;
      }
      if (appErr.code === "FILE_CONFLICT") {
        try {
          const diskContent = await api.fsReadFile(scope, "", cur.encoding, false);
          set({ externalConflict: { fileId, path: cur.path, diskContent } });
        } catch {
          useNotifications
            .getState()
            .push("error", appErr.message, appErr.detail ?? undefined);
        }
        return false;
      }
      useNotifications
        .getState()
        .push("error", `保存失败：${cur.name}`, appErr.detail ?? appErr.message);
      return false;
    }
  },

  saveTempFileAs: async (fileId, overrideEncoding) => {
    clearLooseDraftTimer(fileId);
    const cur = get().sessions[fileId];
    if (!cur || cur.content?.kind !== "text") return true;

    const targetEnc = overrideEncoding ?? cur.encoding;
    const textToWrite = cur.currentText;
    const suggestedName = cur.name.includes(".")
      ? cur.name
      : `${cur.name}${suggestedExtensionForLanguage(cur.languageOverride)}`;

    try {
      const res = await api.workspaceSaveTempFileAs({
        fileId,
        text: textToWrite,
        encoding: targetEnc,
        hasBom: cur.hasBom,
        eol: cur.eol,
        suggestedName,
      });
      if (!res) return false;

      set((s) => {
        const latest = s.sessions[fileId];
        if (!latest) return s;
        const next: LooseFileSession = {
          ...latest,
          name: res.entry.name,
          path: res.entry.path,
          temporary: false,
          savedText: textToWrite,
          encoding: targetEnc,
          mtimeMs: res.writeResult.mtimeMs,
          deletedExternally: false,
          content: latest.content
            ? { ...latest.content, absPath: res.entry.path, mtimeMs: res.writeResult.mtimeMs }
            : latest.content,
        };
        schedulePersistUi(fileId, next);
        return { sessions: { ...s.sessions, [fileId]: next } };
      });
      useDirtyRegistry.getState().setFileDirty(fileId, isSessionDirty(get().sessions[fileId]));
      useAppConfigStore.getState().flashStatus(`已保存：${res.entry.name}`);
      return true;
    } catch (err) {
      const appErr = parseAppError(err);
      if (appErr.code === "ENCODING_LOSS") {
        const convert = window.confirm(
          `${appErr.message}\n点击「确定」将转换为 UTF-8 保存。`,
        );
        if (convert) {
          return get().saveTempFileAs(fileId, "UTF-8");
        }
        return false;
      }
      useNotifications
        .getState()
        .push("error", `保存失败：${cur.name}`, appErr.detail ?? appErr.message);
      return false;
    }
  },

  saveAllDirtyLooseFiles: async () => {
    const dirty = get().getDirtySessions();
    let allOk = true;
    for (const s of dirty) {
      if (s.temporary) {
        clearLooseDraftTimer(s.fileId);
        await api
          .fsDraftSave(
            { file: s.fileId },
            "",
            {
              text: s.currentText,
              encoding: s.encoding,
              hasBom: s.hasBom,
              eol: s.eol,
              baseMtimeMs: s.mtimeMs,
              updatedAtMs: Date.now(),
            },
          )
          .catch(() => {});
        continue;
      }
      const ok = await get().saveLooseFile(s.fileId);
      if (!ok) allOk = false;
    }
    return allOk;
  },

  renameSession: (fileId, name) => {
    set((s) => {
      const cur = s.sessions[fileId];
      if (!cur) return s;
      const isMd = /\.(md|markdown|mdx)$/i.test(name);
      const next: LooseFileSession = {
        ...cur,
        name,
        markdownMode: cur.markdownModeCustomized
          ? cur.markdownMode
          : isMd
            ? "split"
            : cur.markdownMode,
      };
      return { sessions: { ...s.sessions, [fileId]: next } };
    });
  },

  setLanguage: (fileId, langId) => {
    set((s) => {
      const cur = s.sessions[fileId];
      if (!cur) return s;
      const next = { ...cur, languageOverride: langId };
      schedulePersistUi(fileId, next);
      return { sessions: { ...s.sessions, [fileId]: next } };
    });
  },

  setWordWrap: (fileId, wordWrap) => {
    set((s) => {
      const cur = s.sessions[fileId];
      if (!cur) return s;
      return {
        sessions: { ...s.sessions, [fileId]: { ...cur, wordWrapOverride: wordWrap } },
      };
    });
  },

  setEol: (fileId, eol) => {
    const cur = get().sessions[fileId];
    if (!cur) return;
    set((s) => {
      const latest = s.sessions[fileId];
      if (!latest) return s;
      return { sessions: { ...s.sessions, [fileId]: { ...latest, eol } } };
    });
    if (cur.temporary) {
      const latest = get().sessions[fileId];
      if (latest && isSessionDirty(latest)) {
        void api
          .fsDraftSave(
            { file: fileId },
            "",
            {
              text: latest.currentText,
              encoding: latest.encoding,
              hasBom: latest.hasBom,
              eol: latest.eol,
              baseMtimeMs: latest.mtimeMs,
              updatedAtMs: Date.now(),
            },
          )
          .catch(() => {});
      }
      return;
    }
    void get().saveLooseFile(fileId);
  },

  setEncoding: (fileId, encoding) => {
    set((s) => {
      const cur = s.sessions[fileId];
      if (!cur) return s;
      const next = { ...cur, encoding };
      schedulePersistUi(fileId, next);
      return { sessions: { ...s.sessions, [fileId]: next } };
    });
    const latest = get().sessions[fileId];
    if (latest && latest.temporary && isSessionDirty(latest)) {
      void api
        .fsDraftSave(
          { file: fileId },
          "",
          {
            text: latest.currentText,
            encoding: latest.encoding,
            hasBom: latest.hasBom,
            eol: latest.eol,
            baseMtimeMs: latest.mtimeMs,
            updatedAtMs: Date.now(),
          },
        )
        .catch(() => {});
    }
  },

  setMarkdownMode: (fileId, markdownMode) => {
    set((s) => {
      const cur = s.sessions[fileId];
      if (!cur) return s;
      const next: LooseFileSession = {
        ...cur,
        markdownMode,
        markdownModeCustomized: true,
      };
      schedulePersistUi(fileId, next);
      return { sessions: { ...s.sessions, [fileId]: next } };
    });
  },

  toggleSvgMode: async (fileId) => {
    const cur = get().sessions[fileId];
    if (!cur) return;
    await get().openLooseFile(
      fileId,
      { name: cur.name, path: cur.path },
      { forceText: !cur.svgAsSource, reload: true },
    );
  },

  dismissFormatBanner: async (fileId, permanently = false) => {
    set((s) => {
      const cur = s.sessions[fileId];
      if (!cur) return s;
      return {
        sessions: { ...s.sessions, [fileId]: { ...cur, bannerDismissed: true } },
      };
    });
    if (permanently) {
      await useAppConfigStore
        .getState()
        .updateSettings({ showUnformattedBanner: false });
    }
  },

  reloadWithEncoding: async (fileId, encoding) => {
    const cur = get().sessions[fileId];
    if (!cur) return;
    if (cur.temporary) {
      get().setEncoding(fileId, encoding);
      return;
    }
    await get().openLooseFile(
      fileId,
      { name: cur.name, path: cur.path, temporary: cur.temporary },
      { encodingOverride: encoding, forceText: cur.svgAsSource, reload: true },
    );
    const updated = get().sessions[fileId];
    if (updated) schedulePersistUi(fileId, updated);
  },

  handleExternalChange: async (fileId, kind) => {
    const cur = get().sessions[fileId];
    if (!cur) return;
    if (kind === "removed") {
      set((s) => ({
        sessions: {
          ...s.sessions,
          [fileId]: { ...cur, deletedExternally: true },
        },
      }));
      return;
    }

    const scope: Scope = { file: fileId };
    try {
      const disk = await api.fsReadFile(scope, "", cur.encoding, cur.svgAsSource);
      if (
        Math.abs(disk.mtimeMs - cur.mtimeMs) < 1200 &&
        (disk.text ?? "") === cur.savedText
      ) {
        return;
      }
      if (!isSessionDirty(cur)) {
        const text = disk.text ?? "";
        set((s) => ({
          sessions: {
            ...s.sessions,
            [fileId]: {
              ...cur,
              content: disk,
              currentText: text,
              savedText: text,
              mtimeMs: disk.mtimeMs,
              encoding: disk.encoding,
              eol: disk.eol,
              deletedExternally: false,
            },
          },
        }));
      } else {
        set({ externalConflict: { fileId, path: cur.path, diskContent: disk } });
      }
    } catch (err) {
      const appErr = parseAppError(err);
      if (appErr.code === "NOT_FOUND") {
        set((s) => ({
          sessions: {
            ...s.sessions,
            [fileId]: { ...cur, deletedExternally: true },
          },
        }));
      }
    }
  },

  resolveExternalConflict: (choice) => {
    const conflict = get().externalConflict;
    if (!conflict) return;
    const cur = get().sessions[conflict.fileId];
    if (!cur) {
      set({ externalConflict: null });
      return;
    }
    if (choice === "disk") {
      clearLooseDraftTimer(conflict.fileId);
      void api.fsDraftDelete({ file: conflict.fileId }, "").catch(() => {});
      const disk = conflict.diskContent;
      const text = disk.text ?? "";
      set((s) => ({
        externalConflict: null,
        sessions: {
          ...s.sessions,
          [conflict.fileId]: {
            ...cur,
            content: disk,
            currentText: text,
            savedText: text,
            mtimeMs: disk.mtimeMs,
            encoding: disk.encoding,
            eol: disk.eol,
            deletedExternally: false,
          },
        },
      }));
      useDirtyRegistry.getState().setFileDirty(conflict.fileId, false);
    } else {
      set((s) => ({
        externalConflict: null,
        sessions: {
          ...s.sessions,
          [conflict.fileId]: {
            ...cur,
            mtimeMs: conflict.diskContent.mtimeMs,
          },
        },
      }));
    }
  },

  removeSession: (fileId) => {
    clearLooseDraftTimer(fileId);
    void api.fsDraftDelete({ file: fileId }, "").catch(() => {});
    disposeLooseModel(fileId);
    useDirtyRegistry.getState().clearFile(fileId);
    set((s) => {
      const next = { ...s.sessions };
      delete next[fileId];
      return { sessions: next };
    });
  },

  flushDraft: async (fileId) => {
    clearLooseDraftTimer(fileId);
    const s = get().sessions[fileId];
    if (!s || !isSessionDirty(s)) return;
    await api
      .fsDraftSave(
        { file: s.fileId },
        "",
        {
          text: s.currentText,
          encoding: s.encoding,
          hasBom: s.hasBom,
          eol: s.eol,
          baseMtimeMs: s.mtimeMs,
          updatedAtMs: Date.now(),
        },
      )
      .catch(() => {});
  },

  flushAllDrafts: async () => {
    const dirty = get().getDirtySessions();
    await Promise.all(
      dirty.map((s) => {
        clearLooseDraftTimer(s.fileId);
        return api
          .fsDraftSave(
            { file: s.fileId },
            "",
            {
              text: s.currentText,
              encoding: s.encoding,
              hasBom: s.hasBom,
              eol: s.eol,
              baseMtimeMs: s.mtimeMs,
              updatedAtMs: Date.now(),
            },
          )
          .catch(() => {});
      }),
    );
  },

  getDirtySessions: () =>
    Object.values(get().sessions).filter((s) => isSessionDirty(s)),

  isDirty: (fileId) => isSessionDirty(get().sessions[fileId]),
}));
