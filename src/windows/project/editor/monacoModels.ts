import * as monaco from "monaco-editor";

/**
 * Manages Monaco text models and saved view states across all loaded projects and loose files
 * so Hammer can reuse a SINGLE Monaco editor instance without model URI collisions (Spec 6.4).
 */
const savedViewStates = new Map<string, monaco.editor.ICodeEditorViewState>();

export function buildProjectModelUri(projectId: string, relPath: string): monaco.Uri {
  const cleanRel = relPath
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return monaco.Uri.parse(`hammer://project/${encodeURIComponent(projectId)}/${cleanRel}`);
}

export function buildLooseModelUri(fileId: string, fileName: string): monaco.Uri {
  return monaco.Uri.parse(
    `hammer://loose/${encodeURIComponent(fileId)}/${encodeURIComponent(fileName || "file")}`,
  );
}

export function getOrCreateModel(
  uri: monaco.Uri,
  text: string,
  language: string,
): monaco.editor.ITextModel {
  const existing = monaco.editor.getModel(uri);
  if (existing) {
    if (existing.getLanguageId() !== language) {
      monaco.editor.setModelLanguage(existing, language);
    }
    return existing;
  }
  return monaco.editor.createModel(text, language, uri);
}

export function saveModelViewState(
  uriStr: string,
  viewState: monaco.editor.ICodeEditorViewState | null,
): void {
  if (viewState) {
    savedViewStates.set(uriStr, viewState);
  }
}

export function getModelViewState(uriStr: string): monaco.editor.ICodeEditorViewState | null {
  return savedViewStates.get(uriStr) ?? null;
}

export function disposeModelByUri(uri: monaco.Uri): void {
  const uriStr = uri.toString();
  savedViewStates.delete(uriStr);
  const model = monaco.editor.getModel(uri);
  if (model && !model.isDisposed()) {
    model.dispose();
  }
}

export function disposeProjectModels(projectId: string): void {
  const prefix = `hammer://project/${encodeURIComponent(projectId)}/`;
  for (const model of monaco.editor.getModels()) {
    const uriStr = model.uri.toString();
    if (uriStr.startsWith(prefix)) {
      savedViewStates.delete(uriStr);
      if (!model.isDisposed()) {
        model.dispose();
      }
    }
  }
}

export function disposeLooseModel(fileId: string): void {
  const prefix = `hammer://loose/${encodeURIComponent(fileId)}/`;
  for (const model of monaco.editor.getModels()) {
    const uriStr = model.uri.toString();
    if (uriStr.startsWith(prefix)) {
      savedViewStates.delete(uriStr);
      if (!model.isDisposed()) {
        model.dispose();
      }
    }
  }
}
