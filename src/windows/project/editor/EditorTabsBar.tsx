import React, { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileCode2, GitCompare, X } from "lucide-react";
import { useStore } from "zustand";
import type { EditorTab, ProjectStoreApi } from "@/stores/projectStoreFactory";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";

interface Props {
  store: ProjectStoreApi;
  gitAvailable: boolean;
  toolbarSlotRef?: React.Ref<HTMLDivElement>;
}

export const EditorTabsBar: React.FC<Props> = ({
  store,
  gitAvailable,
  toolbarSlotRef,
}) => {
  const { t } = useTranslation();
  const tabs = useStore(store, (s) => s.tabs);
  const activeTabId = useStore(store, (s) => s.activeTabId);
  const status = useStore(store, (s) => s.status);
  const setActiveTab = useStore(store, (s) => s.setActiveTab);
  const requestCloseTabs = useStore(store, (s) => s.requestCloseTabs);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);
  const openFileHistory = useStore(store, (s) => s.openFileHistory);

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; tab: EditorTab } | null>(null);

  const statusMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!gitAvailable) return map;
    for (const e of status?.entries ?? []) {
      map.set(e.path, e.status);
    }
    return map;
  }, [status, gitAvailable]);

  if (tabs.length === 0) return null;

  const buildMenu = (tab: EditorTab): ContextMenuItem[] => {
    const idx = tabs.findIndex((item) => item.id === tab.id);
    const items: ContextMenuItem[] = [
      {
        id: "close",
        label: t("editor.closeTab"),
        shortcut: "Ctrl+F4",
        onClick: () => requestCloseTabs([tab.id]),
      },
      {
        id: "close-others",
        label: t("editor.closeOtherTabs"),
        disabled: tabs.length <= 1,
        onClick: () => requestCloseTabs(tabs.filter((x) => x.id !== tab.id).map((x) => x.id)),
      },
      {
        id: "close-right",
        label: t("editor.closeRightTabs"),
        disabled: idx === tabs.length - 1,
        onClick: () => requestCloseTabs(tabs.slice(idx + 1).map((x) => x.id)),
      },
      {
        id: "close-all",
        label: t("editor.closeAllTabs"),
        onClick: () => requestCloseTabs(tabs.map((x) => x.id)),
      },
    ];
    if (tab.kind === "file" && gitAvailable) {
      items.push({ id: "sep", separator: true });
      if (statusMap.has(tab.relPath)) {
        items.push({
          id: "show-diff",
          label: t("projectTree.showDiff"),
          onClick: () => openDiffTab({ relPath: tab.relPath }),
        });
      }
      items.push({
        id: "show-history",
        label: t("history.title"),
        onClick: () => openFileHistory(tab.relPath, false),
      });
    }
    return items;
  };

  return (
    <div
      style={{
        height: 38,
        background: "var(--bg-panel-header)",
        borderBottom: "1px solid var(--border-subtle)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 6,
        padding: "0 8px",
        overflow: "visible",
        position: "relative",
        zIndex: 20,
        flexShrink: 0,
      }}
    >
      <div
        style={{
          flex: 1,
          minWidth: 0,
          height: "100%",
          display: "flex",
          alignItems: "center",
          gap: 4,
          overflowX: "auto",
          overflowY: "hidden",
        }}
      >
        {tabs.map((tab) => {
        const active = tab.id === activeTabId;
        const isDirty =
          tab.kind === "file" &&
          tab.content?.kind === "text" &&
          tab.currentText !== tab.savedText;
        const gitSt = tab.kind === "file" && gitAvailable ? statusMap.get(tab.relPath) : undefined;

        return (
          <div
            key={tab.id}
            title={tab.relPath}
            onClick={() => setActiveTab(tab.id)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                requestCloseTabs([tab.id]);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxMenu({ x: e.clientX, y: e.clientY, tab });
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              height: 28,
              padding: "0 10px",
              borderRadius: "var(--radius-control)",
              cursor: "pointer",
              background: active ? "var(--bg-elevated)" : "transparent",
              border: active ? "1px solid var(--border-subtle)" : "1px solid transparent",
              boxShadow: active ? "var(--shadow-btn)" : "none",
              fontSize: 12,
              fontWeight: active ? 600 : 400,
              whiteSpace: "nowrap",
              flexShrink: 0,
              maxWidth: 240,
              transition: "background 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease",
            }}
            onMouseEnter={(e) => {
              if (!active) e.currentTarget.style.background = "var(--bg-hover)";
            }}
            onMouseLeave={(e) => {
              if (!active) e.currentTarget.style.background = "transparent";
            }}
          >
            {tab.kind === "diff" ? (
              <GitCompare size={13} color="var(--git-modified)" />
            ) : (
              <FileCode2 size={13} color="var(--text-secondary)" />
            )}
            <span
              className={gitSt ? `git-status-${gitSt}` : ""}
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                color: !gitSt ? (active ? "var(--text-bright)" : "var(--text-secondary)") : undefined,
              }}
            >
              {tab.title}
              {isDirty ? " •" : ""}
            </span>
            <button
              type="button"
              className="hm-icon-btn"
              style={{ width: 18, height: 18, marginLeft: 2, borderRadius: "var(--radius-sm)" }}
              onClick={(e) => {
                e.stopPropagation();
                requestCloseTabs([tab.id]);
              }}
            >
              <X size={11} />
            </button>
          </div>
        );
      })}
      </div>

      <div
        ref={toolbarSlotRef}
        data-testid="editor-tabs-toolbar-slot"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
          position: "relative",
        }}
      />

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildMenu(ctxMenu.tab)}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
};
