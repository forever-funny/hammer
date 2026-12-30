import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useStore } from "zustand";
import { Bell, Check, Copy, Loader2, Lock, PanelBottom, XCircle } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import { isFileRef, isProjectRef, type Scope } from "@/ipc/types";
import { ALL_LANGUAGES, detectLanguageByPath, getLanguageById } from "@/features/language/detect";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useLooseFileStore } from "@/stores/looseFileStore";
import type { FileTab, ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useGitAvailable, useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";
import { GitOpBanner } from "@/windows/project/merge/ConflictsDialog";

const ENCODINGS = ["UTF-8", "GBK", "UTF-16LE", "UTF-16BE", "ISO-8859-1"];

interface ActiveFileLocation {
  absPath: string;
  scope: Scope;
  relPath: string;
}

export function joinNativePath(baseRoot: string, relPath: string): string {
  const sep = baseRoot.includes("\\") ? "\\" : "/";
  const trimmedRel = relPath.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep);
  if (!baseRoot) return trimmedRel;
  if (!trimmedRel) return baseRoot;
  if (baseRoot === "/" || baseRoot === "\\") {
    return `${baseRoot}${trimmedRel}`;
  }
  const trimmedBase = baseRoot.replace(/[\\/]+$/, "");
  return `${trimmedBase}${sep}${trimmedRel}`;
}

export function splitPathForMiddleEllipsis(absPath: string): {
  dirPart: string;
  tailPart: string;
} {
  const lastSlash = Math.max(absPath.lastIndexOf("\\"), absPath.lastIndexOf("/"));
  if (lastSlash <= 0) {
    return { dirPart: "", tailPart: absPath };
  }
  return {
    dirPart: absPath.slice(0, lastSlash),
    tailPart: absPath.slice(lastSlash),
  };
}

interface ActiveTextDocStatus {
  pathForLang: string;
  cursorLine: number;
  cursorCol: number;
  eol: string;
  encoding: string;
  hasBom: boolean;
  languageOverride?: string;
  readonly: boolean;
  onSetEol: (eol: "LF" | "CRLF") => void;
  onReloadEncoding: (enc: string) => void;
  onSaveEncoding: (enc: string) => void;
  onSetLanguage: (langId: string) => void;
}

interface Props {
  activeProjectStore: ProjectStoreApi | null;
}

const ProjectStatusBridge: React.FC<{
  store: ProjectStoreApi;
  gitAvailable: boolean;
  projectEntryPath: string | null;
  projectMissing: boolean;
  render: (info: {
    textDoc: ActiveTextDocStatus | null;
    fileLocation: ActiveFileLocation | null;
    leftGitStatusNode: React.ReactNode;
  }) => React.ReactNode;
}> = ({ store, gitAvailable, projectEntryPath, projectMissing, render }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const projectInfo = useStore(store, (s) => s.projectInfo);
  const tabs = useStore(store, (s) => s.tabs);
  const activeTabId = useStore(store, (s) => s.activeTabId);
  const activeTask = useStore(store, (s) => s.activeTask);
  const setTabLanguage = useStore(store, (s) => s.setTabLanguage);
  const setTabEol = useStore(store, (s) => s.setTabEol);
  const reloadFileWithEncoding = useStore(store, (s) => s.reloadFileWithEncoding);
  const saveFileTab = useStore(store, (s) => s.saveFileTab);

  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const fileTab: FileTab | null =
    activeTab?.kind === "file" && activeTab.content?.kind === "text" ? activeTab : null;

  let fileLocation: ActiveFileLocation | null = null;
  if (!projectMissing && activeTab) {
    let absPath: string | null = null;
    if (activeTab.kind === "file" && activeTab.content?.absPath) {
      absPath = activeTab.content.absPath;
    } else {
      const baseRoot = projectInfo?.repoRoot ?? projectInfo?.root ?? projectEntryPath;
      if (baseRoot) {
        absPath = joinNativePath(baseRoot, activeTab.relPath);
      }
    }
    if (absPath) {
      fileLocation = {
        absPath,
        scope: { project: projectId },
        relPath: activeTab.relPath,
      };
    }
  }

  const textDoc: ActiveTextDocStatus | null = fileTab
    ? {
        pathForLang: fileTab.relPath,
        cursorLine: fileTab.cursorLine,
        cursorCol: fileTab.cursorCol,
        eol: fileTab.eol,
        encoding: fileTab.encoding,
        hasBom: fileTab.hasBom,
        languageOverride: fileTab.languageOverride,
        readonly: fileTab.content?.readonly ?? false,
        onSetEol: (eol) => setTabEol(fileTab.id, eol),
        onReloadEncoding: (enc) => void reloadFileWithEncoding(fileTab.id, enc),
        onSaveEncoding: (enc) => void saveFileTab(fileTab.id, enc),
        onSetLanguage: (langId) => setTabLanguage(fileTab.id, langId),
      }
    : null;

  const leftGitStatusNode = gitAvailable ? (
    <>
      <GitOpBanner store={store} compact />

      {activeTask && (
        <div
          data-testid="statusbar-active-task"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexShrink: 0,
            maxWidth: "60%",
            minWidth: 0,
          }}
        >
          <Loader2
            size={12}
            className="hm-spin"
            color="var(--accent)"
            style={{ flexShrink: 0 }}
          />
          <span
            data-testid="statusbar-task-label"
            style={{
              color: "var(--text-bright)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
            title={
              activeTask.progress?.line ||
              t("remote.runningTask", { label: activeTask.label })
            }
          >
            {activeTask.progress?.line ||
              t("remote.runningTask", { label: activeTask.label })}
          </span>
          <div
            style={{
              width: 84,
              height: 6,
              background: "var(--border-subtle)",
              borderRadius: 3,
              overflow: "hidden",
              flexShrink: 0,
            }}
          >
            {activeTask.progress?.percent != null ? (
              <div
                data-testid="statusbar-progress-fill"
                style={{
                  width: `${activeTask.progress.percent}%`,
                  height: "100%",
                  background: "var(--accent)",
                  transition: "width 0.12s ease",
                }}
              />
            ) : (
              <div
                data-testid="statusbar-progress-indeterminate"
                className="hm-progress-indeterminate"
              />
            )}
          </div>
          {activeTask.progress?.percent != null && (
            <span
              data-testid="statusbar-progress-percent"
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 10.5,
                color: "var(--text-secondary)",
                flexShrink: 0,
              }}
            >
              {activeTask.progress.percent}%
            </span>
          )}
          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 18, height: 18, flexShrink: 0 }}
            title={t("remote.cancelTask")}
            onClick={() => void api.gitTaskCancel(projectId, activeTask.taskId)}
          >
            <XCircle size={13} color="var(--danger)" />
          </button>
        </div>
      )}
    </>
  ) : null;

  return <>{render({ textDoc, fileLocation, leftGitStatusNode })}</>;
};

const ActiveProjectBottomToggle: React.FC<{
  store: ProjectStoreApi;
  gitAvailable: boolean;
}> = ({ store, gitAvailable }) => {
  const { t } = useTranslation();
  const bottomPanel = useStore(store, (s) => s.bottomPanel);
  const setBottomPanel = useStore(store, (s) => s.setBottomPanel);
  const effectiveOpen =
    bottomPanel !== null &&
    !((bottomPanel === "git" || bottomPanel === "history") && !gitAvailable);

  return (
    <button
      type="button"
      data-testid="toggle-bottom-panel-btn"
      className={`hm-icon-btn${effectiveOpen ? " active" : ""}`}
      style={{ width: 20, height: 20 }}
      aria-label={t("topbar.toggleBottomPanel")}
      aria-pressed={effectiveOpen}
      title={t("topbar.toggleBottomPanel")}
      onClick={() =>
        setBottomPanel(effectiveOpen ? null : gitAvailable ? "git" : "find")
      }
    >
      <PanelBottom size={13} />
    </button>
  );
};

export const StatusBar: React.FC<Props> = ({ activeProjectStore }) => {
  const { t } = useTranslation();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const active = workspace.active;
  const statusMessage = useAppConfigStore((s) => s.statusMessage);
  const gitAvailable = useGitAvailable();

  const looseSessions = useLooseFileStore((s) => s.sessions);
  const setLooseEol = useLooseFileStore((s) => s.setEol);
  const setLooseEncoding = useLooseFileStore((s) => s.setEncoding);
  const reloadLooseEnc = useLooseFileStore((s) => s.reloadWithEncoding);
  const saveLooseFile = useLooseFileStore((s) => s.saveLooseFile);
  const setLooseLang = useLooseFileStore((s) => s.setLanguage);

  const notifCount = useNotifications((s) => s.items.length);
  const historyOpen = useNotifications((s) => s.historyOpen);
  const setHistoryOpen = useNotifications((s) => s.setHistoryOpen);

  const [openMenu, setOpenMenu] = useState<"encoding" | "eol" | "lang" | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [openMenu]);

  const handleRevealFile = async (loc: ActiveFileLocation) => {
    try {
      await api.fsReveal(loc.scope, loc.relPath);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  const handleCopyPath = async (absPath: string) => {
    try {
      await writeText(absPath);
      setCopiedPath(absPath);
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = setTimeout(() => {
        setCopiedPath(null);
        copiedTimerRef.current = null;
      }, 1800);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  const renderBar = (
    textDoc: ActiveTextDocStatus | null,
    fileLocation: ActiveFileLocation | null,
    leftGitStatusNode: React.ReactNode,
  ) => {
    const langInfo = textDoc
      ? textDoc.languageOverride
        ? getLanguageById(textDoc.languageOverride, textDoc.pathForLang)
        : detectLanguageByPath(textDoc.pathForLang)
      : null;

    const splitPath = fileLocation
      ? splitPathForMiddleEllipsis(fileLocation.absPath)
      : null;

    return (
      <div
        className="hm-panel-card"
        style={{
          height: "var(--statusbar-height)",
          borderRadius: "var(--radius-statusbar)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 12px",
          fontSize: 11,
          color: "var(--text-secondary)",
          flexShrink: 0,
          position: "relative",
          overflow: "visible",
          zIndex: 30,
          gap: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            minWidth: 0,
            flex: 1,
            overflow: "hidden",
          }}
        >
          {statusMessage ? (
            <span
              data-testid="statusbar-message"
              style={{
                color: "var(--text-bright)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                minWidth: 0,
              }}
            >
              {statusMessage}
            </span>
          ) : (
            fileLocation &&
            splitPath && (
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 2,
                  minWidth: 0,
                  maxWidth: "100%",
                  flex: "0 1 auto",
                }}
              >
                <button
                  type="button"
                  data-testid="statusbar-file-path"
                  className="hm-btn hm-btn-ghost"
                  style={{
                    height: 20,
                    padding: "0 6px",
                    fontSize: 11,
                    color: "var(--text-secondary)",
                    fontFamily: "var(--font-mono)",
                    justifyContent: "flex-start",
                    gap: 0,
                    minWidth: 0,
                    maxWidth: "100%",
                    flex: "0 1 auto",
                    overflow: "hidden",
                  }}
                  title={`${fileLocation.absPath}\n${t("projectTree.revealInExplorer")}`}
                  onClick={() => void handleRevealFile(fileLocation)}
                >
                  {splitPath.dirPart && (
                    <span
                      data-testid="statusbar-file-path-dir"
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        flex: "0 1 auto",
                        minWidth: 0,
                      }}
                    >
                      {splitPath.dirPart}
                    </span>
                  )}
                  <span
                    data-testid="statusbar-file-path-tail"
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      flex: "0 0 auto",
                      maxWidth: "100%",
                    }}
                  >
                    {splitPath.tailPart}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="statusbar-copy-path"
                  className="hm-btn hm-btn-ghost"
                  style={{
                    height: 20,
                    padding: copiedPath === fileLocation.absPath ? "0 6px" : "0 4px",
                    fontSize: 11,
                    gap: 3,
                    color:
                      copiedPath === fileLocation.absPath
                        ? "var(--success)"
                        : "var(--text-secondary)",
                    flexShrink: 0,
                  }}
                  title={
                    copiedPath === fileLocation.absPath
                      ? t("projectTree.copied")
                      : t("projectTree.copyPath")
                  }
                  aria-label={t("projectTree.copyPath")}
                  onClick={() => void handleCopyPath(fileLocation.absPath)}
                >
                  {copiedPath === fileLocation.absPath ? (
                    <>
                      <Check size={12} />
                      <span>{t("status.copied")}</span>
                    </>
                  ) : (
                    <Copy size={12} />
                  )}
                </button>
              </div>
            )
          )}
          {leftGitStatusNode}
        </div>

        <div
          ref={menuRef}
          style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}
        >
          {textDoc && (
            <>
              <span>
                {t("editor.lineCol", {
                  line: textDoc.cursorLine,
                  col: textDoc.cursorCol,
                })}
              </span>

              <div style={{ position: "relative" }}>
                <button
                  type="button"
                  className="hm-btn hm-btn-ghost"
                  style={{ height: 20, padding: "0 5px", fontSize: 11 }}
                  onClick={() => setOpenMenu(openMenu === "eol" ? null : "eol")}
                >
                  {textDoc.eol}
                </button>
                {openMenu === "eol" && (
                  <div
                    className="hm-menu"
                    style={{ position: "absolute", right: 0, bottom: 24, minWidth: 110 }}
                  >
                    {(["LF", "CRLF"] as const).map((eol) => (
                      <button
                        key={eol}
                        type="button"
                        className="hm-menu-item"
                        onClick={() => {
                          setOpenMenu(null);
                          textDoc.onSetEol(eol);
                        }}
                      >
                        <span>{eol}</span>
                        {textDoc.eol === eol && <span>✓</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ position: "relative" }}>
                <button
                  type="button"
                  className="hm-btn hm-btn-ghost"
                  style={{ height: 20, padding: "0 5px", fontSize: 11 }}
                  onClick={() => setOpenMenu(openMenu === "encoding" ? null : "encoding")}
                >
                  {textDoc.encoding}
                  {textDoc.hasBom ? " (BOM)" : ""}
                </button>
                {openMenu === "encoding" && (
                  <div
                    className="hm-menu"
                    style={{ position: "absolute", right: 0, bottom: 24, minWidth: 220 }}
                  >
                    <div style={{ padding: "4px 10px", fontSize: 11, color: "var(--text-muted)" }}>
                      {t("editor.reloadWithEncoding")}
                    </div>
                    {ENCODINGS.map((enc) => (
                      <button
                        key={`reload-${enc}`}
                        type="button"
                        className="hm-menu-item"
                        onClick={() => {
                          setOpenMenu(null);
                          textDoc.onReloadEncoding(enc);
                        }}
                      >
                        <span>{enc}</span>
                        {textDoc.encoding === enc && <span>✓</span>}
                      </button>
                    ))}
                    <div className="hm-menu-sep" />
                    <div style={{ padding: "4px 10px", fontSize: 11, color: "var(--text-muted)" }}>
                      {t("editor.convertToEncoding")}
                    </div>
                    {ENCODINGS.map((enc) => (
                      <button
                        key={`conv-${enc}`}
                        type="button"
                        className="hm-menu-item"
                        onClick={() => {
                          setOpenMenu(null);
                          textDoc.onSaveEncoding(enc);
                        }}
                      >
                        <span>转为 {enc} 保存</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {langInfo && (
                <div style={{ position: "relative" }}>
                  <button
                    type="button"
                    className="hm-btn hm-btn-ghost"
                    style={{ height: 20, padding: "0 5px", fontSize: 11 }}
                    onClick={() => setOpenMenu(openMenu === "lang" ? null : "lang")}
                  >
                    {langInfo.label}
                  </button>
                  {openMenu === "lang" && (
                    <div
                      className="hm-menu"
                      style={{
                        position: "absolute",
                        right: 0,
                        bottom: 24,
                        minWidth: 160,
                        maxHeight: 280,
                        overflow: "auto",
                      }}
                    >
                      {ALL_LANGUAGES.map((l) => (
                        <button
                          key={l.label}
                          type="button"
                          className="hm-menu-item"
                          onClick={() => {
                            setOpenMenu(null);
                            textDoc.onSetLanguage(l.formatKind === "toml" ? "toml" : l.id);
                          }}
                        >
                          <span>{l.label}</span>
                          {langInfo.label === l.label && <span>✓</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {textDoc.readonly && (
                <span
                  title={t("editor.readonly")}
                  style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "var(--warning)" }}
                >
                  <Lock size={11} />
                </span>
              )}
            </>
          )}

          {isProjectRef(active) && activeProjectStore && (
            <ActiveProjectBottomToggle
              store={activeProjectStore}
              gitAvailable={gitAvailable}
            />
          )}

          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 20, height: 20, position: "relative" }}
            onClick={() => setHistoryOpen(!historyOpen)}
            title="通知历史"
          >
            <Bell size={12} />
            {notifCount > 0 && (
              <span
                style={{
                  position: "absolute",
                  top: 2,
                  right: 2,
                  width: 5,
                  height: 5,
                  borderRadius: "50%",
                  background: "var(--accent)",
                }}
              />
            )}
          </button>
        </div>
      </div>
    );
  };

  if (activeProjectStore) {
    const activeProjectEntry = isProjectRef(active)
      ? workspace.projects.find((p) => p.id === active.project) ?? null
      : null;
    return (
      <ProjectStatusBridge
        store={activeProjectStore}
        gitAvailable={gitAvailable}
        projectEntryPath={activeProjectEntry?.path ?? null}
        projectMissing={Boolean(activeProjectEntry?.missing)}
        render={({ textDoc, fileLocation, leftGitStatusNode }) =>
          renderBar(textDoc, fileLocation, leftGitStatusNode)
        }
      />
    );
  }

  // Loose file mode status bar (Spec 4.12)
  let looseDoc: ActiveTextDocStatus | null = null;
  let looseFileLocation: ActiveFileLocation | null = null;
  if (isFileRef(active)) {
    const looseEntry = workspace.files.find((f) => f.id === active.file) ?? null;
    const session = looseSessions[active.file];
    const isTemp = Boolean(looseEntry?.temporary && (session ? session.temporary : true));
    if (looseEntry && !looseEntry.missing && !isTemp) {
      const absPath = session?.content?.absPath || session?.path || looseEntry.path;
      if (absPath) {
        looseFileLocation = {
          absPath,
          scope: { file: looseEntry.id },
          relPath: "",
        };
      }
    }
    if (session && session.content?.kind === "text") {
      looseDoc = {
        pathForLang: session.name,
        cursorLine: session.cursorLine,
        cursorCol: session.cursorCol,
        eol: session.eol,
        encoding: session.encoding,
        hasBom: session.hasBom,
        languageOverride: session.languageOverride,
        readonly: session.content.readonly,
        onSetEol: (eol) => setLooseEol(session.fileId, eol),
        onReloadEncoding: (enc) =>
          isTemp
            ? setLooseEncoding(session.fileId, enc)
            : void reloadLooseEnc(session.fileId, enc),
        onSaveEncoding: (enc) =>
          isTemp
            ? setLooseEncoding(session.fileId, enc)
            : void saveLooseFile(session.fileId, enc),
        onSetLanguage: (langId) => setLooseLang(session.fileId, langId),
      };
    }
  }

  return renderBar(looseDoc, looseFileLocation, null);
};
