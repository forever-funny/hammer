export type KeyCommandId =
  | "openCommit"
  | "openPush"
  | "openUpdate"
  | "rollback"
  | "toggleSidebar"
  | "toggleProjectPanel"
  | "toggleCommitPanel"
  | "toggleGitPanel"
  | "showDiff"
  | "nextDiff"
  | "prevDiff"
  | "formatDocument"
  | "saveActive"
  | "saveAll"
  | "findFile"
  | "findInFiles"
  | "recentFiles"
  | "vcsPopup"
  | "locateInTree"
  | "closeTab"
  | "openSettings"
  | "openFile"
  | "newTempFile"
  | "nextEntry"
  | "prevEntry"
  | "escape";

export interface KeyBindingDef {
  id: KeyCommandId;
  combo: string;
  description: string;
  requiresGit?: boolean;
}

export const IDEA_KEYMAP: KeyBindingDef[] = [
  { id: "openCommit", combo: "Ctrl+K", description: "打开提交面板", requiresGit: true },
  { id: "openPush", combo: "Ctrl+Shift+K", description: "推送到远程", requiresGit: true },
  { id: "openUpdate", combo: "Ctrl+T", description: "更新项目", requiresGit: true },
  { id: "rollback", combo: "Ctrl+Alt+Z", description: "回滚改动", requiresGit: true },
  { id: "toggleSidebar", combo: "Ctrl+B", description: "显示 / 隐藏侧边栏" },
  { id: "toggleProjectPanel", combo: "Alt+1", description: "切换项目侧栏" },
  { id: "toggleCommitPanel", combo: "Alt+0", description: "切换提交工具窗口", requiresGit: true },
  { id: "toggleGitPanel", combo: "Alt+9", description: "切换 Git 控制台", requiresGit: true },
  { id: "showDiff", combo: "Ctrl+D", description: "显示差异对比", requiresGit: true },
  { id: "nextDiff", combo: "F7", description: "下一处差异" },
  { id: "prevDiff", combo: "Shift+F7", description: "上一处差异" },
  { id: "formatDocument", combo: "Ctrl+Alt+L", description: "格式化文档" },
  { id: "saveActive", combo: "Ctrl+S", description: "保存当前文件" },
  { id: "saveAll", combo: "Ctrl+Shift+S", description: "保存全部文件" },
  { id: "findFile", combo: "Ctrl+Shift+N", description: "按文件名查找" },
  { id: "findInFiles", combo: "Ctrl+Shift+F", description: "全局全文搜索" },
  { id: "recentFiles", combo: "Ctrl+E", description: "最近打开的文件" },
  { id: "vcsPopup", combo: "Alt+`", description: "VCS 操作快捷弹窗", requiresGit: true },
  { id: "locateInTree", combo: "Alt+F1", description: "在项目树定位当前文件" },
  { id: "closeTab", combo: "Ctrl+F4", description: "关闭当前标签" },
  { id: "openSettings", combo: "Ctrl+Alt+S", description: "打开设置" },
  { id: "openFile", combo: "Ctrl+O", description: "打开文件" },
  { id: "newTempFile", combo: "Ctrl+N", description: "新建临时文件" },
  { id: "nextEntry", combo: "Ctrl+Alt+]", description: "切换到下一个侧栏条目" },
  { id: "prevEntry", combo: "Ctrl+Alt+[", description: "切换到上一个侧栏条目" },
  { id: "escape", combo: "Escape", description: "关闭弹窗 / 返回编辑器" },
];

export const GIT_ONLY_COMMANDS: ReadonlySet<KeyCommandId> = new Set(
  IDEA_KEYMAP.filter((b) => b.requiresGit).map((b) => b.id),
);

export function matchKeyEvent(e: KeyboardEvent): KeyCommandId | null {
  const key = e.key;
  const lower = key.toLowerCase();
  const ctrl = e.ctrlKey || e.metaKey;
  const shift = e.shiftKey;
  const alt = e.altKey;

  if (key === "Escape" && !ctrl && !shift && !alt) return "escape";
  if (key === "F7" && !ctrl && !alt) return shift ? "prevDiff" : "nextDiff";
  if (key === "F4" && ctrl && !shift && !alt) return "closeTab";
  if (key === "F1" && alt && !ctrl && !shift) return "locateInTree";

  if (alt && !ctrl && !shift) {
    if (key === "1") return "toggleProjectPanel";
    if (key === "0") return "toggleCommitPanel";
    if (key === "9") return "toggleGitPanel";
    if (key === "`" || e.code === "Backquote") return "vcsPopup";
  }

  if (ctrl && !alt && !shift) {
    if (lower === "b") return "toggleSidebar";
    if (lower === "k") return "openCommit";
    if (lower === "t") return "openUpdate";
    if (lower === "s") return "saveActive";
    if (lower === "o") return "openFile";
    if (lower === "n") return "newTempFile";
    if (lower === "e") return "recentFiles";
  }

  if (ctrl && shift && !alt) {
    if (lower === "k") return "openPush";
    if (lower === "s") return "saveAll";
    if (lower === "n") return "findFile";
    if (lower === "f") return "findInFiles";
  }

  if (ctrl && alt && !shift) {
    if (lower === "l") return "formatDocument";
    if (lower === "z") return "rollback";
    if (lower === "s") return "openSettings";
    if (key === "]" || e.code === "BracketRight") return "nextEntry";
    if (key === "[" || e.code === "BracketLeft") return "prevEntry";
  }

  return null;
}

export function findDuplicateCombos(bindings: KeyBindingDef[] = IDEA_KEYMAP): string[] {
  const seen = new Set<string>();
  const dups: string[] = [];
  for (const b of bindings) {
    const norm = b.combo.toLowerCase();
    if (seen.has(norm)) dups.push(b.combo);
    seen.add(norm);
  }
  return dups;
}
