import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileCode2, Search } from "lucide-react";
import { api } from "@/ipc/client";
import type { FileMatch } from "@/ipc/types";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";

interface Props {
  store: ProjectStoreApi | null;
  gitAvailable: boolean;
}

export const FindFileModal: React.FC<Props> = ({ store, gitAvailable }) => {
  const { t } = useTranslation();
  const open = useWorkspaceStore((s) => s.findFileOpen);
  const setOpen = useWorkspaceStore((s) => s.setFindFileOpen);

  const [query, setQuery] = useState("");
  const [includeIgnored, setIncludeIgnored] = useState(false);
  const [matches, setMatches] = useState<FileMatch[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const projectId = store ? store.getState().projectId : null;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIdx(0);
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void api.searchProjectFiles(projectId, query, includeIgnored, 100).then((res) => {
        if (!cancelled) {
          setMatches(res);
          setActiveIdx(0);
        }
      });
    }, 80);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, projectId, query, includeIgnored]);

  if (!open || !store) return null;

  const choose = (item?: FileMatch) => {
    if (!item) return;
    setOpen(false);
    void store.getState().openFile(item.relPath);
  };

  return (
    <div
      className="hm-modal-backdrop"
      style={{ alignItems: "flex-start", paddingTop: "10vh" }}
      onClick={() => setOpen(false)}
    >
      <div
        className="hm-modal"
        style={{ width: 620, maxHeight: "65vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 14px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <Search size={15} color="var(--text-secondary)" />
          <input
            ref={inputRef}
            style={{
              flex: 1,
              background: "transparent",
              border: "none",
              outline: "none",
              color: "var(--text-bright)",
              fontSize: 13.5,
            }}
            placeholder={t("search.findFilePlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setOpen(false);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => Math.min(matches.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(matches[activeIdx]);
              }
            }}
          />
          {gitAvailable && (
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: 11,
                color: "var(--text-secondary)",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <input
                type="checkbox"
                checked={includeIgnored}
                onChange={(e) => setIncludeIgnored(e.target.checked)}
              />
              {t("search.includeIgnored")}
            </label>
          )}
        </div>

        <div style={{ overflow: "auto", maxHeight: 380, padding: 6 }}>
          {matches.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
              {t("search.noFileMatches")}
            </div>
          ) : (
            matches.map((m, idx) => {
              const parent = m.relPath.includes("/")
                ? m.relPath.slice(0, m.relPath.lastIndexOf("/"))
                : "";
              const active = idx === activeIdx;
              return (
                <div
                  key={m.relPath}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => choose(m)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 5,
                    cursor: "pointer",
                    background: active ? "var(--bg-selection)" : "transparent",
                  }}
                >
                  <FileCode2 size={14} color="var(--git-modified)" style={{ flexShrink: 0 }} />
                  <span style={{ color: active ? "var(--bg-selection-text)" : "var(--text-bright)", fontWeight: 500 }}>
                    {m.name}
                  </span>
                  {parent && (
                    <span
                      style={{
                        color: active ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                        fontSize: 11.5,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {parent}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
