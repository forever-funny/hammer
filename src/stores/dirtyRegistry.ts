import { create } from "zustand";

interface DirtyRegistryState {
  dirtyProjects: Set<string>;
  dirtyFiles: Set<string>;
  setProjectDirty: (projectId: string, dirty: boolean) => void;
  setFileDirty: (fileId: string, dirty: boolean) => void;
  clearProject: (projectId: string) => void;
  clearFile: (fileId: string) => void;
}

export const useDirtyRegistry = create<DirtyRegistryState>((set) => ({
  dirtyProjects: new Set<string>(),
  dirtyFiles: new Set<string>(),
  setProjectDirty: (projectId, dirty) =>
    set((s) => {
      const has = s.dirtyProjects.has(projectId);
      if (has === dirty) return s;
      const next = new Set(s.dirtyProjects);
      if (dirty) next.add(projectId);
      else next.delete(projectId);
      return { dirtyProjects: next };
    }),
  setFileDirty: (fileId, dirty) =>
    set((s) => {
      const has = s.dirtyFiles.has(fileId);
      if (has === dirty) return s;
      const next = new Set(s.dirtyFiles);
      if (dirty) next.add(fileId);
      else next.delete(fileId);
      return { dirtyFiles: next };
    }),
  clearProject: (projectId) =>
    set((s) => {
      if (!s.dirtyProjects.has(projectId)) return s;
      const next = new Set(s.dirtyProjects);
      next.delete(projectId);
      return { dirtyProjects: next };
    }),
  clearFile: (fileId) =>
    set((s) => {
      if (!s.dirtyFiles.has(fileId)) return s;
      const next = new Set(s.dirtyFiles);
      next.delete(fileId);
      return { dirtyFiles: next };
    }),
}));
