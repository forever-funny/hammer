import React from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { useLooseFileStore } from "@/stores/looseFileStore";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";

interface Props {
  store: ProjectStoreApi | null;
}

const ProjectModalsInner: React.FC<{ store: ProjectStoreApi }> = ({ store }) => {
  const { t } = useTranslation();
  const tabs = useStore(store, (s) => s.tabs);
  const unsavedCloseQueue = useStore(store, (s) => s.unsavedCloseQueue);
  const resolveUnsavedClose = useStore(store, (s) => s.resolveUnsavedClose);
  const externalConflict = useStore(store, (s) => s.externalConflict);
  const resolveExternalConflict = useStore(store, (s) => s.resolveExternalConflict);

  const curUnsavedTab = unsavedCloseQueue
    ? tabs.find((x) => x.id === unsavedCloseQueue.tabIds[unsavedCloseQueue.currentIdx])
    : null;

  return (
    <>
      {curUnsavedTab && (
        <div className="hm-modal-backdrop">
          <div className="hm-modal" style={{ width: 420 }}>
            <div className="hm-modal-header">
              <span>{t("editor.unsavedTitle")}</span>
            </div>
            <div className="hm-modal-body" style={{ fontSize: 13, lineHeight: 1.6 }}>
              {t("editor.unsavedMessage", { name: curUnsavedTab.title })}
            </div>
            <div className="hm-modal-footer">
              <button
                type="button"
                className="hm-btn"
                onClick={() => void resolveUnsavedClose("cancel")}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-danger"
                onClick={() => void resolveUnsavedClose("discard")}
              >
                {t("common.dontSave")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                onClick={() => void resolveUnsavedClose("save")}
              >
                {t("common.save")}
              </button>
            </div>
          </div>
        </div>
      )}

      {externalConflict && (
        <div className="hm-modal-backdrop">
          <div className="hm-modal" style={{ width: 480 }}>
            <div className="hm-modal-header">
              <span>{t("editor.externalConflictTitle")}</span>
            </div>
            <div className="hm-modal-body" style={{ fontSize: 13, lineHeight: 1.6 }}>
              {t("editor.externalConflictDesc", { path: externalConflict.relPath })}
            </div>
            <div className="hm-modal-footer">
              <button
                type="button"
                className="hm-btn"
                onClick={() => resolveExternalConflict("memory")}
              >
                {t("editor.keepMemory")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                onClick={() => resolveExternalConflict("disk")}
              >
                {t("editor.loadFromDisk")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const ProjectModals: React.FC<Props> = ({ store }) => {
  const { t } = useTranslation();
  const looseConflict = useLooseFileStore((s) => s.externalConflict);
  const resolveLooseConflict = useLooseFileStore((s) => s.resolveExternalConflict);

  return (
    <>
      {store && <ProjectModalsInner store={store} />}

      {looseConflict && (
        <div className="hm-modal-backdrop">
          <div className="hm-modal" style={{ width: 480 }}>
            <div className="hm-modal-header">
              <span>{t("editor.externalConflictTitle")}</span>
            </div>
            <div className="hm-modal-body" style={{ fontSize: 13, lineHeight: 1.6 }}>
              {t("editor.externalConflictDesc", { path: looseConflict.path })}
            </div>
            <div className="hm-modal-footer">
              <button
                type="button"
                className="hm-btn"
                onClick={() => resolveLooseConflict("memory")}
              >
                {t("editor.keepMemory")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                onClick={() => resolveLooseConflict("disk")}
              >
                {t("editor.loadFromDisk")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
