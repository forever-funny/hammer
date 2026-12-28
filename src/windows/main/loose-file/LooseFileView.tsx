import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  FilePenLine,
  FileText,
  Pencil,
  Save,
  Trash2,
  X,
} from "lucide-react";
import type { LooseFileEntry, Scope } from "@/ipc/types";
import { useLooseFileStore } from "@/stores/looseFileStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { PromptDialog } from "@/components/PromptDialog";
import { ImageViewer } from "@/windows/project/viewers/ImageViewer";
import { BinaryHexViewer } from "@/windows/project/viewers/BinaryHexViewer";
import { LargeFileViewer } from "@/windows/project/viewers/LargeFileViewer";

interface Props {
  entry: LooseFileEntry;
  /** Rendered when the loose file is text so MainWindow can keep a SINGLE Monaco instance mounted */
  renderTextEditor: () => React.ReactNode;
  toolbarSlotRef?: React.Ref<HTMLDivElement>;
}

export const LooseFileView: React.FC<Props> = ({
  entry,
  renderTextEditor,
  toolbarSlotRef,
}) => {
  const { t } = useTranslation();
  const session = useLooseFileStore((s) => s.sessions[entry.id]);
  const toggleSvgMode = useLooseFileStore((s) => s.toggleSvgMode);
  const saveTempFileAs = useLooseFileStore((s) => s.saveTempFileAs);
  const relocateEntry = useWorkspaceStore((s) => s.relocateEntry);
  const removeEntry = useWorkspaceStore((s) => s.removeEntry);
  const renameTempFile = useWorkspaceStore((s) => s.renameTempFile);

  const [renameOpen, setRenameOpen] = useState(false);

  const scope: Scope = { file: entry.id };
  const isTemp = Boolean(entry.temporary && (session ? session.temporary : true));
  const displayName = session?.name ?? entry.name;
  const isDirty = Boolean(
    session &&
      session.content?.kind === "text" &&
      session.currentText !== session.savedText,
  );
  const isMissing =
    !isTemp &&
    (entry.missing || Boolean(session?.deletedExternally && !session?.content));

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/* Spec 4.12: Loose File Info Bar (replaces tabs bar) */}
      <div
        style={{
          height: 38,
          padding: "0 12px",
          background: "var(--bg-panel-header)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          position: "relative",
          zIndex: 20,
          overflow: "visible",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          {isTemp ? (
            <FilePenLine size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
          ) : (
            <FileText size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
          )}
          <span
            data-testid="loose-file-name"
            title={displayName}
            style={{
              fontWeight: 600,
              color: "var(--text-bright)",
              fontSize: 12.5,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              flexShrink: isTemp ? 0 : 1,
            }}
          >
            {displayName}
            {isDirty ? " *" : ""}
          </span>
          {isTemp && (
            <span
              data-testid="temp-file-hint"
              style={{
                fontSize: 11.5,
                color: "var(--text-muted)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {t("workspace.tempFileHint")}
            </span>
          )}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexShrink: 0,
            position: "relative",
          }}
        >
          <div
            ref={toolbarSlotRef}
            data-testid="loose-file-toolbar-slot"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              flexShrink: 0,
              position: "relative",
            }}
          />

          {isTemp && (
            <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
              <button
                type="button"
                data-testid="temp-file-save-as-btn"
                className="hm-btn hm-btn-primary"
                style={{ height: 22, padding: "0 9px", fontSize: 11.5 }}
                onClick={() => void saveTempFileAs(entry.id)}
              >
                <Save size={12} />
                <span>{t("workspace.saveAs")}</span>
              </button>
              <button
                type="button"
                data-testid="temp-file-rename-btn"
                className="hm-btn hm-btn-ghost"
                style={{ height: 22, padding: "0 7px", fontSize: 11.5 }}
                onClick={() => setRenameOpen(true)}
              >
                <Pencil size={12} />
                <span>{t("common.rename")}</span>
              </button>
              <button
                type="button"
                data-testid="temp-file-close-btn"
                className="hm-btn hm-btn-ghost"
                style={{ height: 22, padding: "0 7px", fontSize: 11.5 }}
                title={t("workspace.closeTempFile")}
                onClick={() => void removeEntry({ file: entry.id })}
              >
                <X size={12} />
                <span>{t("common.close")}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Content body */}
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {isMissing ? (
          <div
            style={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 12,
              padding: 24,
              color: "var(--text-secondary)",
            }}
          >
            <AlertTriangle size={34} color="var(--warning)" />
            <div style={{ fontSize: 13.5, color: "var(--text-bright)" }}>
              {t("workspace.pathMissing")}：{entry.path}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                onClick={() => void relocateEntry({ file: entry.id })}
              >
                {t("workspace.relocate")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-danger"
                onClick={() => void removeEntry({ file: entry.id })}
              >
                <Trash2 size={13} />
                {t("workspace.removeFromList")}
              </button>
            </div>
          </div>
        ) : !session || session.loading || !session.content ? (
          <div
            style={{
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--text-secondary)",
            }}
          >
            {t("common.loading")}
          </div>
        ) : session.content.kind === "image" ? (
          <ImageViewer
            content={session.content}
            onToggleSvgSource={
              session.content.isSvg ? () => void toggleSvgMode(entry.id) : undefined
            }
          />
        ) : session.content.kind === "binary" ? (
          <BinaryHexViewer scope={scope} content={session.content} />
        ) : session.content.kind === "large" ? (
          <LargeFileViewer scope={scope} content={session.content} />
        ) : (
          renderTextEditor()
        )}
      </div>

      {renameOpen && (
        <PromptDialog
          title={t("workspace.renameTempFile")}
          label={t("workspace.renameTempFilePrompt")}
          initialValue={displayName}
          onConfirm={(val) => {
            setRenameOpen(false);
            void renameTempFile(entry.id, val);
          }}
          onCancel={() => setRenameOpen(false)}
        />
      )}
    </div>
  );
};
