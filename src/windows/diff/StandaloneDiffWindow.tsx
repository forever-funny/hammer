import React, { useEffect, useMemo, useState } from "react";
import { api } from "@/ipc/client";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { getOrCreateProjectStore, type DiffTab } from "@/stores/projectStoreFactory";
import { IdeaDiffViewer } from "@/windows/project/diff/IdeaDiffViewer";
import { NotificationCenter } from "@/components/NotificationCenter";

/**
 * Standalone Diff Window rendered when URL contains `?view=diff&...` (F-DIF-10 & Spec 4.1).
 */
export const StandaloneDiffWindow: React.FC = () => {
  const setSettingsDirect = useAppConfigStore((s) => s.setSettingsDirect);
  const [navSignal, setNavSignal] = useState<{ dir: 1 | -1; nonce: number } | null>(null);

  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const projectId = params.get("projectId") ?? "";
  const relPath = params.get("relPath") ?? "";
  const origPath = params.get("origPath") || null;
  const leftRev = params.get("leftRev") ?? "HEAD";
  const rightRev = params.get("rightRev") || undefined;
  const title = params.get("title") ?? `${relPath}（差异）`;

  const store = useMemo(() => getOrCreateProjectStore(projectId), [projectId]);

  const tab: DiffTab = useMemo(
    () => ({
      kind: "diff",
      id: `standalone:${leftRev}:${rightRev ?? "WT"}:${relPath}`,
      relPath,
      origPath,
      title,
      leftRev,
      rightRev,
      isUntracked: !leftRev,
      isDeleted: false,
      revisionNonce: 1,
    }),
    [relPath, origPath, title, leftRev, rightRev],
  );

  useEffect(() => {
    void api
      .settingsGet()
      .then(setSettingsDirect)
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F7") {
        e.preventDefault();
        setNavSignal({ dir: e.shiftKey ? -1 : 1, nonce: Date.now() });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSettingsDirect]);

  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column" }}>
      <IdeaDiffViewer store={store} tab={tab} navSignal={navSignal} isStandalone />
      <NotificationCenter />
    </div>
  );
};
