import type { StatusEntry } from "@/ipc/types";

export interface GroupByOptions {
  directory: boolean;
  module: boolean;
}

export type CheckState = "checked" | "unchecked" | "indeterminate";

export interface ChangeTreeNode {
  id: string;
  kind: "root" | "module" | "dir" | "file";
  label: string;
  sublabel?: string;
  fileCount: number;
  checkState: CheckState;
  entry?: StatusEntry;
  children: ChangeTreeNode[];
  /** All descendant file paths belonging to this node */
  filePaths: string[];
}

/**
 * Pure IDEA-style change tree builder (Spec 7.1):
 * - Stackable Group By: Directory + Module (or flat when neither enabled)
 * - Compacts single-child directory chains into `src/main/java/com/acme`
 * - Disambiguates duplicate module basenames as `name (rel/path)`
 * - Computes tri-state checkbox status & file counts bottom-up
 */
export function buildChangeSectionTree(params: {
  sectionId: string;
  sectionLabel: string;
  entries: StatusEntry[];
  checkedPaths: Set<string>;
  groupBy: GroupByOptions;
  modules: string[];
  rootModuleLabel: string;
}): ChangeTreeNode {
  const {
    sectionId,
    sectionLabel,
    entries,
    checkedPaths,
    groupBy,
    modules,
    rootModuleLabel,
  } = params;

  const sortedModules = [...modules].sort((a, b) => b.length - a.length);

  let children: ChangeTreeNode[];

  if (groupBy.module) {
    // Partition entries into modules by longest prefix match
    const byMod = new Map<string, StatusEntry[]>();
    for (const entry of entries) {
      const mod = findOwnerModule(entry.path, sortedModules);
      const list = byMod.get(mod) ?? [];
      list.push(entry);
      byMod.set(mod, list);
    }

    // Detect duplicate module display names
    const baseNameCounts = new Map<string, number>();
    for (const modPath of byMod.keys()) {
      const base = moduleBaseName(modPath, rootModuleLabel);
      baseNameCounts.set(base, (baseNameCounts.get(base) ?? 0) + 1);
    }

    const modKeys = [...byMod.keys()].sort((a, b) => {
      if (a === "") return -1;
      if (b === "") return 1;
      return a.localeCompare(b, undefined, { sensitivity: "base" });
    });

    children = modKeys.map((modPath) => {
      const modEntries = byMod.get(modPath) ?? [];
      const base = moduleBaseName(modPath, rootModuleLabel);
      const isDup = (baseNameCounts.get(base) ?? 0) > 1 && modPath !== "";
      const modNodeId = `${sectionId}::mod:${modPath || "_root"}`;
      const modChildren = groupBy.directory
        ? buildDirectoryTree(modEntries, modPath, modNodeId, checkedPaths)
        : buildFlatFileNodes(modEntries, modPath, modNodeId, checkedPaths);

      return finalizeContainer({
        id: modNodeId,
        kind: "module",
        label: base,
        sublabel: isDup ? modPath : undefined,
        children: modChildren,
        checkedPaths,
      });
    });
  } else if (groupBy.directory) {
    children = buildDirectoryTree(entries, "", sectionId, checkedPaths);
  } else {
    children = buildFlatFileNodes(entries, "", sectionId, checkedPaths);
  }

  return finalizeContainer({
    id: sectionId,
    kind: "root",
    label: sectionLabel,
    children,
    checkedPaths,
  });
}

function findOwnerModule(relPath: string, sortedModulesDesc: string[]): string {
  for (const mod of sortedModulesDesc) {
    if (mod === "") return "";
    if (relPath === mod || relPath.startsWith(`${mod}/`)) {
      return mod;
    }
  }
  return "";
}

function moduleBaseName(modPath: string, rootLabel: string): string {
  if (!modPath) return rootLabel;
  const parts = modPath.split("/");
  return parts[parts.length - 1] || rootLabel;
}

interface TrieDir {
  name: string;
  relDirPath: string;
  dirs: Map<string, TrieDir>;
  files: StatusEntry[];
}

function buildDirectoryTree(
  entries: StatusEntry[],
  basePrefix: string,
  parentIdPrefix: string,
  checkedPaths: Set<string>,
): ChangeTreeNode[] {
  const root: TrieDir = {
    name: "",
    relDirPath: basePrefix,
    dirs: new Map(),
    files: [],
  };

  for (const entry of entries) {
    const innerPath = stripPrefix(entry.path, basePrefix);
    const parts = innerPath.split("/");
    if (parts.length <= 1) {
      root.files.push(entry);
    } else {
      let cur = root;
      let acc = basePrefix;
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        acc = acc ? `${acc}/${seg}` : seg;
        let child = cur.dirs.get(seg);
        if (!child) {
          child = { name: seg, relDirPath: acc, dirs: new Map(), files: [] };
          cur.dirs.set(seg, child);
        }
        cur = child;
      }
      cur.files.push(entry);
    }
  }

  return trieChildrenToNodes(root, parentIdPrefix, checkedPaths);
}

function trieChildrenToNodes(
  dir: TrieDir,
  parentIdPrefix: string,
  checkedPaths: Set<string>,
): ChangeTreeNode[] {
  const dirNodes: ChangeTreeNode[] = [];
  const sortedDirs = [...dir.dirs.values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );

  for (const childDir of sortedDirs) {
    // Compact single-child directory chain (F-CMT-03)
    let compactedLabel = childDir.name;
    let cur = childDir;
    while (cur.files.length === 0 && cur.dirs.size === 1) {
      const onlyChild = [...cur.dirs.values()][0];
      compactedLabel = `${compactedLabel}/${onlyChild.name}`;
      cur = onlyChild;
    }
    const dirId = `${parentIdPrefix}::dir:${cur.relDirPath}`;
    const children = trieChildrenToNodes(cur, parentIdPrefix, checkedPaths);
    dirNodes.push(
      finalizeContainer({
        id: dirId,
        kind: "dir",
        label: compactedLabel,
        children,
        checkedPaths,
      }),
    );
  }

  const sortedFiles = [...dir.files].sort((a, b) => {
    const na = a.path.split("/").pop() ?? a.path;
    const nb = b.path.split("/").pop() ?? b.path;
    return na.localeCompare(nb, undefined, { sensitivity: "base" });
  });

  const fileNodes: ChangeTreeNode[] = sortedFiles.map((entry) =>
    makeFileNode(entry, parentIdPrefix, undefined, checkedPaths),
  );

  return [...dirNodes, ...fileNodes];
}

function buildFlatFileNodes(
  entries: StatusEntry[],
  basePrefix: string,
  parentIdPrefix: string,
  checkedPaths: Set<string>,
): ChangeTreeNode[] {
  const sorted = [...entries].sort((a, b) => {
    const na = a.path.split("/").pop() ?? a.path;
    const nb = b.path.split("/").pop() ?? b.path;
    return (
      na.localeCompare(nb, undefined, { sensitivity: "base" }) ||
      a.path.localeCompare(b.path)
    );
  });

  return sorted.map((entry) => {
    const inner = stripPrefix(entry.path, basePrefix);
    const lastSlash = inner.lastIndexOf("/");
    const parentRel = lastSlash >= 0 ? inner.slice(0, lastSlash) : undefined;
    return makeFileNode(entry, parentIdPrefix, parentRel, checkedPaths);
  });
}

function makeFileNode(
  entry: StatusEntry,
  parentIdPrefix: string,
  sublabel: string | undefined,
  checkedPaths: Set<string>,
): ChangeTreeNode {
  const fileName = entry.path.split("/").pop() ?? entry.path;
  const displayLabel = entry.origPath
    ? `${entry.origPath.split("/").pop() ?? entry.origPath} → ${fileName}`
    : fileName;
  const checked = checkedPaths.has(entry.path);
  return {
    id: `${parentIdPrefix}::file:${entry.path}`,
    kind: "file",
    label: displayLabel,
    sublabel,
    fileCount: 1,
    checkState: checked ? "checked" : "unchecked",
    entry,
    children: [],
    filePaths: [entry.path],
  };
}

function finalizeContainer(params: {
  id: string;
  kind: "root" | "module" | "dir";
  label: string;
  sublabel?: string;
  children: ChangeTreeNode[];
  checkedPaths: Set<string>;
}): ChangeTreeNode {
  const filePaths: string[] = [];
  for (const child of params.children) {
    filePaths.push(...child.filePaths);
  }
  let checkedCount = 0;
  for (const p of filePaths) {
    if (params.checkedPaths.has(p)) checkedCount++;
  }
  let checkState: CheckState = "unchecked";
  if (filePaths.length > 0 && checkedCount === filePaths.length) {
    checkState = "checked";
  } else if (checkedCount > 0) {
    checkState = "indeterminate";
  }

  return {
    id: params.id,
    kind: params.kind,
    label: params.label,
    sublabel: params.sublabel,
    fileCount: filePaths.length,
    checkState,
    children: params.children,
    filePaths,
  };
}

function stripPrefix(path: string, prefix: string): string {
  if (!prefix) return path;
  if (path.startsWith(`${prefix}/`)) {
    return path.slice(prefix.length + 1);
  }
  return path;
}

export function collectExpandableIds(node: ChangeTreeNode, out: string[] = []): string[] {
  if (node.kind !== "file") {
    out.push(node.id);
    for (const c of node.children) {
      collectExpandableIds(c, out);
    }
  }
  return out;
}
