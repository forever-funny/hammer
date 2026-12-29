export interface AppError {
  code: string;
  message: string;
  detail?: string | null;
}

export interface AppSettings {
  version: number;
  theme: string;
  language: string;
  fontFamily: string;
  fontSize: number;
  uiFontSize: number;
  tabSize: number;
  wordWrap: boolean;
  gitPath: string | null;
  updateMethod: "merge" | "rebase" | string;
  showUnformattedBanner: boolean;
  maxLoadedProjects: number;
  showGitMissingNotice: boolean;
  showSubdirRepoBanner: boolean;
  autoFetchMinutes: number;
  highlightAmbiguousCharacters: boolean;
}

export interface EditorConfigIndent {
  indentSize: number | null;
  useTabs: boolean | null;
}

export interface GitEnv {
  available: boolean;
  path: string | null;
  version: string | null;
  tooOld: boolean;
  checked: boolean;
}

export type EntryRef = { project: string } | { file: string };
export type Scope = { project: string } | { file: string };

export function isProjectRef(ref: EntryRef | null | undefined): ref is { project: string } {
  return Boolean(ref && "project" in ref);
}

export function isFileRef(ref: EntryRef | null | undefined): ref is { file: string } {
  return Boolean(ref && "file" in ref);
}

export function sameEntryRef(a: EntryRef | null | undefined, b: EntryRef | null | undefined): boolean {
  if (!a || !b) return a === b;
  if ("project" in a && "project" in b) return a.project === b.project;
  if ("file" in a && "file" in b) return a.file === b.file;
  return false;
}

export interface ProjectEntry {
  id: string;
  path: string;
  name: string;
  kind: "git" | "folder" | string;
  missing: boolean;
  loaded: boolean;
  cachedBranch?: string | null;
  cachedAhead?: number | null;
  cachedBehind?: number | null;
  cachedChanges?: number | null;
}

export interface LooseFileEntry {
  id: string;
  path: string;
  name: string;
  missing: boolean;
  temporary?: boolean;
}

export interface SaveTempFileResult {
  entry: LooseFileEntry;
  writeResult: WriteResult;
}

export interface WorkspaceState {
  version: number;
  projects: ProjectEntry[];
  files: LooseFileEntry[];
  active: EntryRef | null;
  sidebarWidth: number;
  projectsCollapsed: boolean;
  filesCollapsed: boolean;
  filesFirst: boolean;
}

export type OpenResult =
  | { kind: "project"; id: string }
  | { kind: "projectFile"; id: string; relPath: string }
  | { kind: "looseFile"; id: string }
  | { kind: "external"; path: string; reason: "office" | "notFound" | string };

export interface WorkspaceActivateEvent {
  entry: EntryRef;
  relPath: string | null;
}

export interface ProjectInfo {
  id: string;
  root: string;
  name: string;
  kind: "git" | "folder" | string;
  repoRoot: string | null;
  repoName: string | null;
  viewPrefix: string;
  modules: string[];
}

export interface ProjectKindChangedEvent {
  projectId: string;
  kind: "git" | "folder" | string;
  info: ProjectInfo;
}

export interface ProjectUnloadedEvent {
  projectId: string;
}

export interface LooseFileChangedEvent {
  fileId: string;
  kind: "modified" | "removed" | string;
}

export interface FsEntry {
  name: string;
  relPath: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number;
  mtimeMs: number;
  ignored: boolean;
  hidden: boolean;
}

export interface FileContent {
  relPath: string;
  kind: "text" | "image" | "binary" | "large";
  text: string | null;
  encoding: string;
  hasBom: boolean;
  eol: "LF" | "CRLF" | string;
  size: number;
  mtimeMs: number;
  readonly: boolean;
  mime: string | null;
  isSvg: boolean;
  absPath: string;
}

export interface FileBytesChunk {
  offset: number;
  totalSize: number;
  base64: string;
  textPreview: string | null;
}

export interface WriteResult {
  mtimeMs: number;
  size: number;
}

export interface DraftEntry {
  text: string;
  encoding: string;
  hasBom: boolean;
  eol: string;
  baseMtimeMs: number;
  updatedAtMs: number;
}

export interface FsChangedEvent {
  projectId: string;
  paths: string[];
  modulesChanged: boolean;
  fullRefresh?: boolean;
}

export interface GitRefsChangedEvent {
  projectId: string;
}

export type GitFileStatusKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked"
  | "conflicted"
  | "typechanged";

export interface StatusEntry {
  path: string;
  origPath: string | null;
  status: GitFileStatusKind;
  indexCode: string;
  worktreeCode: string;
  isUntracked: boolean;
  isStaged: boolean;
}

export interface StatusSnapshot {
  isGitRepo: boolean;
  branch: string;
  headOid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  isDetached: boolean;
  isUnborn: boolean;
  opState: "none" | "merge" | "rebase" | "cherry-pick" | "revert" | string;
  entries: StatusEntry[];
  dirStatuses: Record<string, string>;
}

export interface StatusChangedEvent {
  projectId: string;
  snapshot: StatusSnapshot;
}

export interface GitFileContent {
  rev: string;
  relPath: string;
  exists: boolean;
  text: string;
  encoding: string;
  eol: string;
}

export type IgnoreWhitespace = "none" | "trim" | "all" | "allAndBlankLines";

export interface InlineRange {
  line: number;
  startCol: number;
  endCol: number;
}

export interface DiffHunk {
  id: number;
  kind: "insert" | "delete" | "modify";
  leftStart: number;
  leftCount: number;
  rightStart: number;
  rightCount: number;
  leftWordRanges: InlineRange[];
  rightWordRanges: InlineRange[];
}

export interface LineMarker {
  id: number;
  kind: "added" | "modified" | "deleted";
  startLine: number;
  endLine: number;
  originalStart: number;
  originalCount: number;
  originalText: string;
}

export interface AmendInfo {
  message: string;
  files: StatusEntry[];
}

export interface CommitFileSpec {
  path: string;
  origPath?: string | null;
}

export interface PartialFileSpec {
  path: string;
  origPath?: string | null;
  includedLeftLines: number[];
  includedRightLines: number[];
}

export interface CommitRequest {
  message: string;
  amend: boolean;
  files: CommitFileSpec[];
  uncheckedAmendFiles?: string[];
  partialFiles?: PartialFileSpec[];
}

export interface CommitResult {
  sha: string;
  subject: string;
  fileCount: number;
  output: string;
}

export interface OutgoingCommit {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
  files: StatusEntry[];
}

export interface PushPreview {
  branch: string;
  remotes: string[];
  defaultRemote: string | null;
  targetBranch: string;
  isNewBranch: boolean;
  commits: OutgoingCommit[];
}

export interface PushRequest {
  branch: string;
  remote: string;
  targetBranch: string;
  forceWithLease: boolean;
  pushTags: boolean;
  setUpstream: boolean;
}

export interface GitConsoleEvent {
  projectId: string;
  id: string;
  timestamp: string;
  command: string;
  durationMs: number;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface GitProgressEvent {
  projectId: string;
  taskId: string;
  phase: string;
  percent: number | null;
  line: string;
}

export interface GitTaskDoneEvent {
  projectId: string;
  taskId: string;
  action: "fetch" | "push" | "update" | "pull" | "checkout" | string;
  ok: boolean;
  summary: string;
  output: string;
  rejectedNonFf?: boolean;
  conflictLocalChanges?: boolean;
  checkoutTarget?: string;
  checkoutIsRemote?: boolean;
  checkoutDetach?: boolean;
  checkoutRecentBranch?: string;
  warning?: boolean;
}

export interface CloneDoneEvent {
  taskId: string;
  ok: boolean;
  targetDir: string;
  summary: string;
  output: string;
}

export interface FileMatch {
  relPath: string;
  name: string;
  score: number;
}

export interface TextSearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
  includeIgnored: boolean;
  fileGlob?: string | null;
  maxResults?: number;
}

export interface TextMatch {
  relPath: string;
  lineNumber: number;
  column: number;
  matchLen: number;
  lineText: string;
}

export interface SearchResultEvent {
  projectId: string;
  searchId: string;
  matches: TextMatch[];
  done: boolean;
  truncated: boolean;
  totalFound: number;
}

export interface ProjectUiState {
  openTabs?: string[];
  activeTabId?: string | null;
  expandedDirs?: string[];
  commitExpandedNodes?: string[];
  groupBy?: { directory: boolean; module: boolean };
  bottomPanel?: "git" | "find" | "history" | null;
  bottomHeight?: number;
  gitBottomTab?: "log" | "console";
  commitMessageDraft?: string;
  markdownModes?: Record<string, "source" | "split" | "preview">;
  fileLanguages?: Record<string, string>;
  alwaysSelectOpenFile?: boolean;
  showDiffPreview?: boolean;
  favoriteBranches?: string[];
  recentBranches?: string[];
  recentFiles?: string[];
}

// ---------- M2: Branches, Tags, Remotes, Git Log ----------

export interface BranchItem {
  name: string;
  fullRef: string;
  isRemote: boolean;
  remote: string | null;
  isCurrent: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  lastCommitSha: string;
  lastCommitSubject: string;
  lastCommitTime: number;
}

export interface TagItem {
  name: string;
  sha: string;
  message: string;
  taggerDate: number;
  isAnnotated: boolean;
}

export interface RemoteItem {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface BranchesSnapshot {
  current: string;
  isDetached: boolean;
  headSha: string | null;
  local: BranchItem[];
  remote: BranchItem[];
  tags: TagItem[];
  remotes: RemoteItem[];
}

export interface CheckoutResult {
  ok: boolean;
  conflictLocalChanges: boolean;
  message: string;
  output: string;
}

export interface DeleteBranchResult {
  deleted: boolean;
  needsForce: boolean;
  restoredSha: string;
  branchName: string;
  message: string;
}

export interface GitOpResult {
  ok: boolean;
  hasConflicts: boolean;
  message: string;
  output: string;
}

export interface CompareCommitItem {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
}

export interface BranchCompareResult {
  baseRef: string;
  targetRef: string;
  incomingCommits: CompareCommitItem[];
  outgoingCommits: CompareCommitItem[];
  files: StatusEntry[];
}

export interface CreateBranchRequest {
  name: string;
  startPoint?: string | null;
  checkout: boolean;
}

export interface LogFilter {
  text: string;
  useRegex: boolean;
  caseSensitive: boolean;
  branch: string | null;
  user: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  path: string | null;
}

export interface RefBadge {
  name: string;
  kind: "head" | "local" | "remote" | "tag" | string;
}

export interface GraphEdge {
  fromCol: number;
  toCol: number;
  color: number;
  kind: "pass" | "out" | "in" | string;
}

export interface LogRow {
  sha: string;
  shortSha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorTime: number;
  committerName: string;
  committerTime: number;
  refs: RefBadge[];
  subject: string;
  isHead: boolean;
  onCurrentBranch: boolean;
  isMerge: boolean;
  col: number;
  color: number;
  maxLanes: number;
  edges: GraphEdge[];
}

export interface LogPage {
  rows: LogRow[];
  total: number;
  offset: number;
  maxLanes: number;
  headSha: string | null;
  truncated: boolean;
}

export interface CommitDetails {
  sha: string;
  shortSha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorDate: string;
  committerName: string;
  committerEmail: string;
  committerDate: string;
  fullMessage: string;
  branches: string[];
  files: StatusEntry[];
}

// ---------- M3: Conflicts, 3-Way Merge, Interactive Rebase, Stash, Blame, History ----------

export interface ConflictFile {
  path: string;
  statusCode: string;
  oursState: string;
  theirsState: string;
}

export interface MergeChunk {
  id: number;
  kind: "common" | "ours" | "theirs" | "both-same" | "conflict" | string;
  baseStart: number;
  baseCount: number;
  oursStart: number;
  oursCount: number;
  theirsStart: number;
  theirsCount: number;
  baseText: string;
  oursText: string;
  theirsText: string;
}

export interface MergeVersions {
  relPath: string;
  base: string;
  ours: string;
  theirs: string;
  baseExists: boolean;
  oursExists: boolean;
  theirsExists: boolean;
  encoding: string;
  hasBom: boolean;
  eol: string;
  chunks: MergeChunk[];
}

export interface RebasePlanCommit {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
  fullMessage: string;
}

export interface RebaseTodoItem {
  sha: string;
  action: "pick" | "reword" | "edit" | "squash" | "fixup" | "drop";
  newMessage?: string | null;
}

export interface InteractiveRebaseRequest {
  baseSha: string;
  items: RebaseTodoItem[];
}

export interface StashItem {
  reference: string;
  sha: string;
  shortSha: string;
  message: string;
  timestamp: number;
}

export interface BlameLine {
  lineNumber: number;
  sha: string;
  shortSha: string;
  author: string;
  authorMail: string;
  authorTime: number;
  summary: string;
  isUncommitted: boolean;
}

export interface FileHistoryEntry {
  sha: string;
  shortSha: string;
  parentSha: string | null;
  authorName: string;
  authorEmail: string;
  authorTime: number;
  subject: string;
  pathAtCommit: string;
  origPath: string | null;
  status: string;
}

export interface PathHistoryRequest {
  relPath: string;
  isDir: boolean;
  allBranches?: boolean;
  followRenames?: boolean;
  noMerges?: boolean;
  text?: string | null;
  author?: string | null;
  dateFrom?: string | null;
  skip?: number;
  limit?: number;
}

export interface PathHistoryEntry {
  sha: string;
  shortSha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorTime: number;
  committerName: string;
  committerTime: number;
  refs: RefBadge[];
  subject: string;
  isMerge: boolean;
  pathAtCommit: string | null;
  origPath: string | null;
  fileStatus: string | null;
}

export interface PathHistoryPage {
  entries: PathHistoryEntry[];
  hasMore: boolean;
  targetPath: string;
  isDir: boolean;
}

export interface LooseFileUiState {
  cursorLine?: number;
  cursorCol?: number;
  scrollTop?: number;
  markdownMode?: "source" | "split" | "preview";
  markdownModeCustomized?: boolean;
  languageOverride?: string;
  encodingOverride?: string;
}
