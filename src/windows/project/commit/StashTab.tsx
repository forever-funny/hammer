import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { Archive, ChevronDown, ChevronRight, GitBranchPlus, Play, RefreshCw, Trash2 } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { StashItem, StatusEntry } from "@/ipc/types";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useNotifications } from "@/stores/notifications";

export const StashTab: React.FC<{ store: ProjectStoreApi }> = ({ store }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const refsVersion = useStore(store, (s) => s.refsVersion);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);
  const setConflictsModalOpen = useStore(store, (s) => s.setConflictsModalOpen);

  const [stashes, setStashes] = useState<StashItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [keepIndex, setKeepIndex] = useState(false);
  const [expandedRef, setExpandedRef] = useState<string | null>(null);
  const [filesByRef, setFilesByRef] = useState<Record<string, StatusEntry[]>>({});

  const loadStashes = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.gitStashList(projectId);
      setStashes(list);
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadStashes();
  }, [loadStashes, refsVersion]);

  const toggleExpand = async (ref: string) => {
    if (expandedRef === ref) {
      setExpandedRef(null);
      return;
    }
    setExpandedRef(ref);
    if (!filesByRef[ref]) {
      try {
        const files = await api.gitStashFiles(projectId, ref);
        setFilesByRef((prev) => ({ ...prev, [ref]: files }));
      } catch (err) {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
      }
    }
  };

  const handlePush = async () => {
    try {
      const out = await api.gitStashPush(projectId, {
        message: message.trim() || undefined,
        includeUntracked,
        keepIndex,
      });
      setMessage("");
      useNotifications.getState().push("success", "已创建储藏", out || undefined);
      await loadStashes();
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  };

  const handleApply = async (ref: string, pop: boolean) => {
    try {
      const res = await api.gitStashApply(projectId, ref, pop);
      useNotifications
        .getState()
        .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
      if (res.hasConflicts) setConflictsModalOpen(true);
      await loadStashes();
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  };

  const handleDrop = async (ref: string) => {
    if (!window.confirm(t("stash.dropConfirm", { ref }))) return;
    try {
      await api.gitStashDrop(projectId, ref);
      useNotifications.getState().push("info", `已删除储藏 ${ref}`);
      await loadStashes();
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  };

  const handleBranch = async (ref: string) => {
    const name = window.prompt(`从 ${ref} 创建新分支，请输入分支名：`);
    if (!name || !name.trim()) return;
    try {
      await api.gitStashBranch(projectId, name.trim(), ref);
      useNotifications.getState().push("success", `已从储藏创建并切换到分支「${name.trim()}」`);
      await loadStashes();
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  };

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      {/* Create Stash Form */}
      <div
        style={{
          padding: 8,
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          flexDirection: "column",
          gap: 6,
          background: "var(--bg-panel-sub)",
        }}
      >
        <input
          className="hm-input"
          placeholder={t("stash.messagePlaceholder")}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={includeUntracked}
              onChange={(e) => setIncludeUntracked(e.target.checked)}
              style={{ accentColor: "var(--accent)" }}
            />
            {t("stash.includeUntracked")}
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={keepIndex}
              onChange={(e) => setKeepIndex(e.target.checked)}
              style={{ accentColor: "var(--accent)" }}
            />
            {t("stash.keepIndex")}
          </label>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            style={{ flex: 1, height: 24, fontSize: 11.5 }}
            onClick={() => void handlePush()}
          >
            <Archive size={12} />
            {t("stash.createBtn")}
          </button>
          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 24, height: 24 }}
            title={t("common.refresh")}
            onClick={() => void loadStashes()}
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      {/* Stash List */}
      <div style={{ flex: 1, overflow: "auto", padding: "4px 0" }}>
        {loading && stashes.length === 0 ? (
          <div style={{ padding: 16, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
            {t("common.loading")}
          </div>
        ) : stashes.length === 0 ? (
          <div style={{ padding: 16, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
            {t("stash.empty")}
          </div>
        ) : (
          stashes.map((st) => {
            const expanded = expandedRef === st.reference;
            const files = filesByRef[st.reference] ?? [];
            return (
              <div
                key={st.reference}
                style={{ borderBottom: "1px solid var(--border-subtle)", padding: "6px 8px" }}
              >
                <div
                  style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}
                  onClick={() => void toggleExpand(st.reference)}
                >
                  {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--accent)", flexShrink: 0 }}>
                    {st.reference}
                  </span>
                  <span
                    style={{
                      fontSize: 12,
                      color: "var(--text-bright)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      flex: 1,
                    }}
                    title={st.message}
                  >
                    {st.message}
                  </span>
                </div>

                <div style={{ display: "flex", gap: 4, marginTop: 5, paddingLeft: 16, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="hm-btn"
                    style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                    onClick={() => void handleApply(st.reference, false)}
                  >
                    <Play size={10} />
                    {t("stash.apply")}
                  </button>
                  <button
                    type="button"
                    className="hm-btn hm-btn-primary"
                    style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                    onClick={() => void handleApply(st.reference, true)}
                  >
                    {t("stash.pop")}
                  </button>
                  <button
                    type="button"
                    className="hm-btn"
                    style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                    onClick={() => void handleBranch(st.reference)}
                  >
                    <GitBranchPlus size={10} />
                    {t("stash.branch")}
                  </button>
                  <button
                    type="button"
                    className="hm-btn hm-btn-danger"
                    style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                    onClick={() => void handleDrop(st.reference)}
                  >
                    <Trash2 size={10} />
                    {t("stash.drop")}
                  </button>
                </div>

                {expanded && (
                  <div style={{ marginTop: 6, paddingLeft: 16, display: "flex", flexDirection: "column", gap: 2 }}>
                    {files.length === 0 ? (
                      <span style={{ fontSize: 11, color: "var(--text-muted)" }}>无改动文件</span>
                    ) : (
                      files.map((f) => (
                        <div
                          key={f.path}
                          className="hm-tree-row"
                          style={{ padding: "2px 6px", fontSize: 11.5 }}
                          onDoubleClick={() =>
                            openDiffTab({
                              relPath: f.path,
                              origPath: f.origPath,
                              leftRev: `${st.reference}^`,
                              rightRev: st.reference,
                              title: `${f.path} (${st.reference})`,
                            })
                          }
                        >
                          <span
                            className={`git-status-${f.status}`}
                            style={{ fontFamily: "var(--font-mono)", fontWeight: 700, width: 14, textAlign: "center", flexShrink: 0 }}
                          >
                            {f.indexCode}
                          </span>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {f.path}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
