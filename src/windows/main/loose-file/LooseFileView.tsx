import React from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Trash2 } from "lucide-react";
import type { LooseFileEntry, Scope } from "@/ipc/types";
import { useLooseFileStore } from "@/stores/looseFileStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { ImageViewer } from "@/windows/project/viewers/ImageViewer";
import { BinaryHexViewer } from "@/windows/project/viewers/BinaryHexViewer";
import { LargeFileViewer } from "@/windows/project/viewers/LargeFileViewer";

interface Props {
  entry: LooseFileEntry;
  /** Rendered when the loose file is text so MainWindow can keep a SINGLE Monaco instance mounted */
  renderTextEditor: () => React.ReactNode;
}

export const LooseFileView: React.FC<Props> = ({
  entry,
  renderTextEditor,
}) => {
  const { t } = useTranslation();
  const session = useLooseFileStore((s) => s.sessions[entry.id]);
  const toggleSvgMode = useLooseFileStore((s) => s.toggleSvgMode);
  const relocateEntry = useWorkspaceStore((s) => s.relocateEntry);
  const removeEntry = useWorkspaceStore((s) => s.removeEntry);

  const scope: Scope = { file: entry.id };
  const isTemp = Boolean(entry.temporary && (session ? session.temporary : true));
  const isMissing =
    !isTemp &&
    (entry.missing || Boolean(session?.deletedExternally && !session?.content));

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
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
    </div>
  );
};
