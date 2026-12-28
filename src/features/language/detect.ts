export interface LanguageInfo {
  id: string;
  label: string;
  formatKind:
    | "json"
    | "jsonc"
    | "yaml"
    | "toml"
    | "xml"
    | "markdown"
    | "html"
    | "css"
    | "scss"
    | "less"
    | "javascript"
    | "typescript"
    | null;
  canMinify?: boolean;
}

export const ALL_LANGUAGES: LanguageInfo[] = [
  { id: "plaintext", label: "纯文本", formatKind: null },
  { id: "json", label: "JSON", formatKind: "json", canMinify: true },
  { id: "jsonc", label: "JSONC", formatKind: "jsonc" },
  { id: "yaml", label: "YAML", formatKind: "yaml" },
  { id: "ini", label: "TOML", formatKind: "toml" },
  { id: "xml", label: "XML", formatKind: "xml", canMinify: true },
  { id: "markdown", label: "Markdown", formatKind: "markdown" },
  { id: "properties", label: "Properties", formatKind: null },
  { id: "html", label: "HTML", formatKind: "html" },
  { id: "css", label: "CSS", formatKind: "css" },
  { id: "scss", label: "SCSS", formatKind: "scss" },
  { id: "less", label: "LESS", formatKind: "less" },
  { id: "javascript", label: "JavaScript", formatKind: "javascript" },
  { id: "typescript", label: "TypeScript", formatKind: "typescript" },
  { id: "java", label: "Java", formatKind: null },
  { id: "kotlin", label: "Kotlin", formatKind: null },
  { id: "rust", label: "Rust", formatKind: null },
  { id: "go", label: "Go", formatKind: null },
  { id: "python", label: "Python", formatKind: null },
  { id: "c", label: "C", formatKind: null },
  { id: "cpp", label: "C++", formatKind: null },
  { id: "csharp", label: "C#", formatKind: null },
  { id: "sql", label: "SQL", formatKind: null },
  { id: "shell", label: "Shell", formatKind: null },
  { id: "powershell", label: "PowerShell", formatKind: null },
  { id: "bat", label: "Batch", formatKind: null },
  { id: "dockerfile", label: "Dockerfile", formatKind: null },
  { id: "php", label: "PHP", formatKind: null },
  { id: "ruby", label: "Ruby", formatKind: null },
  { id: "lua", label: "Lua", formatKind: null },
  { id: "swift", label: "Swift", formatKind: null },
  { id: "dart", label: "Dart", formatKind: null },
  { id: "groovy", label: "Groovy", formatKind: null },
];

const BY_EXT: Record<string, LanguageInfo> = {
  json: ALL_LANGUAGES[1],
  jsonc: ALL_LANGUAGES[2],
  yaml: ALL_LANGUAGES[3],
  yml: ALL_LANGUAGES[3],
  toml: ALL_LANGUAGES[4],
  xml: ALL_LANGUAGES[5],
  pom: ALL_LANGUAGES[5],
  xsd: ALL_LANGUAGES[5],
  xsl: ALL_LANGUAGES[5],
  svg: ALL_LANGUAGES[5],
  plist: ALL_LANGUAGES[5],
  csproj: ALL_LANGUAGES[5],
  fsproj: ALL_LANGUAGES[5],
  vbproj: ALL_LANGUAGES[5],
  props: ALL_LANGUAGES[5],
  targets: ALL_LANGUAGES[5],
  md: ALL_LANGUAGES[6],
  markdown: ALL_LANGUAGES[6],
  mdx: ALL_LANGUAGES[6],
  properties: ALL_LANGUAGES[7],
  env: ALL_LANGUAGES[7],
  cfg: ALL_LANGUAGES[7],
  conf: ALL_LANGUAGES[7],
  ini: { id: "ini", label: "INI", formatKind: null },
  html: ALL_LANGUAGES[8],
  htm: ALL_LANGUAGES[8],
  vue: ALL_LANGUAGES[8],
  svelte: ALL_LANGUAGES[8],
  css: ALL_LANGUAGES[9],
  scss: ALL_LANGUAGES[10],
  less: ALL_LANGUAGES[11],
  js: ALL_LANGUAGES[12],
  mjs: ALL_LANGUAGES[12],
  cjs: ALL_LANGUAGES[12],
  jsx: ALL_LANGUAGES[12],
  ts: ALL_LANGUAGES[13],
  mts: ALL_LANGUAGES[13],
  cts: ALL_LANGUAGES[13],
  tsx: ALL_LANGUAGES[13],
  java: ALL_LANGUAGES[14],
  kt: ALL_LANGUAGES[15],
  kts: ALL_LANGUAGES[15],
  rs: ALL_LANGUAGES[16],
  go: ALL_LANGUAGES[17],
  py: ALL_LANGUAGES[18],
  pyw: ALL_LANGUAGES[18],
  c: ALL_LANGUAGES[19],
  h: ALL_LANGUAGES[19],
  cpp: ALL_LANGUAGES[20],
  cc: ALL_LANGUAGES[20],
  cxx: ALL_LANGUAGES[20],
  hpp: ALL_LANGUAGES[20],
  cs: ALL_LANGUAGES[21],
  sql: ALL_LANGUAGES[22],
  sh: ALL_LANGUAGES[23],
  bash: ALL_LANGUAGES[23],
  zsh: ALL_LANGUAGES[23],
  ps1: ALL_LANGUAGES[24],
  psm1: ALL_LANGUAGES[24],
  bat: ALL_LANGUAGES[25],
  cmd: ALL_LANGUAGES[25],
  php: ALL_LANGUAGES[27],
  rb: ALL_LANGUAGES[28],
  lua: ALL_LANGUAGES[29],
  swift: ALL_LANGUAGES[30],
  dart: ALL_LANGUAGES[31],
  groovy: ALL_LANGUAGES[32],
  gradle: ALL_LANGUAGES[32],
};

export function detectLanguageByPath(relPath: string): LanguageInfo {
  const normalized = relPath.replace(/\\/g, "/");
  const fileName = normalized.split("/").pop() ?? normalized;
  const lowerName = fileName.toLowerCase();

  if (lowerName === "dockerfile" || lowerName.startsWith("dockerfile.")) {
    return ALL_LANGUAGES[26];
  }
  if (lowerName === ".gitignore" || lowerName === ".dockerignore" || lowerName === ".editorconfig") {
    return ALL_LANGUAGES[7];
  }
  if (lowerName.startsWith(".env")) {
    return ALL_LANGUAGES[7];
  }
  if (
    lowerName === "tsconfig.json" ||
    /^tsconfig\..+\.json$/.test(lowerName) ||
    normalized.toLowerCase().includes("/.vscode/") && lowerName.endsWith(".json")
  ) {
    return ALL_LANGUAGES[2]; // JSONC
  }
  if (lowerName === "cargo.toml" || lowerName === "pyproject.toml") {
    return ALL_LANGUAGES[4]; // TOML
  }
  if (lowerName === "pom.xml") {
    return ALL_LANGUAGES[5];
  }
  if (lowerName === "gemfile") {
    return ALL_LANGUAGES[28];
  }

  const dotIdx = lowerName.lastIndexOf(".");
  if (dotIdx > 0) {
    const ext = lowerName.slice(dotIdx + 1);
    if (BY_EXT[ext]) {
      return BY_EXT[ext];
    }
  }
  return ALL_LANGUAGES[0];
}

export function getLanguageById(id: string, relPath?: string): LanguageInfo {
  // Handle Monaco `ini` shared between TOML and INI
  if (id === "toml") return ALL_LANGUAGES[4];
  if (id === "ini" && relPath?.toLowerCase().endsWith(".toml")) {
    return ALL_LANGUAGES[4];
  }
  return ALL_LANGUAGES.find((l) => l.id === id) ?? ALL_LANGUAGES[0];
}

export function getMonacoLanguageId(lang: LanguageInfo): string {
  if (lang.id === "jsonc") return "json";
  if (lang.id === "properties") return "ini";
  if (lang.id === "groovy") return "java";
  return lang.id;
}

export function isMarkdownPath(relPath: string, langId?: string): boolean {
  if (langId === "markdown") return true;
  const lower = relPath.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".mdx");
}
