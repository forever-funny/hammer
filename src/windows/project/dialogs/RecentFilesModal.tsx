import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { Clock, FileText, X } from "lucide-react";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";

/** Recent Files Modal (Ctrl+E, F-ED-09) */
export const RecentFilesModal: React.FC<{ store: ProjectStoreApi | null }> = ({ store }) => {
  const open = useWorkspaceStore((s) => s.recentFilesOpen);
  const setOpen = useWorkspaceStore((s) => s.setRecentFilesOpen);
  if (!open || !store) return null;
  return <RecentFilesInner store={store} onClose={() => setOpen(false)} />;
};

const RecentFilesInner: React.FC<{ store: ProjectStoreApi; onClose: () => void }> = ({
  store,
  onClose,
}) => {
  const { t } = useTranslation();
  const recentFiles = useStore(store, (s) => s.recentFiles);
  const tabs = useStore(store, (s) => s.tabs);
  const openFile = useStore(store, (s) => s.openFile);

  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 20);
  }, []);

  const allPaths = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const p of recentFiles) {
      if (!seen.has(p)) {
        seen.add(p);
        list.push(p);
      }
    }
    for (const tab of tabs) {
      if (tab.kind === "file" && !seen.has(tab.relPath)) {
        seen.add(tab.relPath);
        list.push(tab.relPath);
      }
    }
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((p) => p.toLowerCase().includes(q));
  }, [recentFiles, tabs, query]);

  useEffect(() => {
    setIdx(0);
  }, [query]);

  const openSelected = (relPath: string) => {
    onClose();
    void openFile(relPath);
  };

  return (
    <div
      className="hm-modal-backdrop"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          onClose();
        } else if (e.key === "ArrowDown" && allPaths.length > 0) {
          e.preventDefault();
          setIdx((i) => (i + 1) % allPaths.length);
        } else if (e.key === "ArrowUp" && allPaths.length > 0) {
          e.preventDefault();
          setIdx((i) => (i <= 0 ? allPaths.length - 1 : i - 1));
        } else if (e.key === "Enter" && allPaths[idx]) {
          e.preventDefault();
          openSelected(allPaths[idx]);
        }
      }}
    >
      <div className="hm-modal" style={{ width: 520, maxHeight: "70vh" }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Clock size={14} color="var(--accent)" />
            {t("m4.recentFilesTitle")}
          </span>
          <button type="button" className="hm-icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--border-subtle)" }}>
          <input
            ref={inputRef}
            className="hm-input"
            style={{ width: "100%" }}
            placeholder={t("m4.recentFilesPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div style={{ maxHeight: 340, overflow: "auto", padding: "4px 0" }}>
          {allPaths.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
              暂无最近文件记录
            </div>
          ) : (
            allPaths.map((p, i) => {
              const name = p.split("/").pop() ?? p;
              const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
              const active = i === idx;
              return (
                <button
                  key={p}
                  type="button"
                  className="hm-menu-item"
                  style={{
                    width: "100%",
                    background: active ? "var(--bg-selection)" : undefined,
                    color: active ? "var(--bg-selection-text)" : undefined,
                    padding: "6px 12px",
                  }}
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => openSelected(p)}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <FileText size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                    <span style={{ fontWeight: 500, color: active ? "var(--bg-selection-text)" : "var(--text-bright)" }}>
                      {name}
                    </span>
                    {dir && (
                      <span
                        style={{
                          fontSize: 11,
                          color: active ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {dir}
                      </span>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
