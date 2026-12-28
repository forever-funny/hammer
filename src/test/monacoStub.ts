export const Uri = {
  parse: (s: string) => ({ toString: () => s }),
};

export const editor = {
  setTheme: () => {},
  defineTheme: () => {},
  getModel: () => null,
  getModels: () => [],
  createModel: (value: string, _lang?: string, uri?: { toString: () => string }) => ({
    uri: uri ?? { toString: () => "hammer://stub" },
    getValue: () => value,
    setValue: () => {},
    getLanguageId: () => "plaintext",
    isDisposed: () => false,
    dispose: () => {},
  }),
  setModelLanguage: () => {},
  setModelMarkers: () => {},
};
