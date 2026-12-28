use crate::diff::{compute_diff, compute_line_markers, DiffHunk, IgnoreWhitespace, LineMarker};
use crate::error::AppResult;
use crate::git::branch::{
    check_branch_name, checkout_and_rebase_onto_current, checkout_target, compare_refs,
    create_branch, create_tag, delete_branch, delete_tag, list_branches, merge_into_current,
    push_tag, rebase_current_onto, remote_add, remote_remove, remote_set_url, rename_branch,
    restore_branch, start_checkout, BranchCompareResult, BranchesSnapshot, CheckoutResult,
    CreateBranchRequest, DeleteBranchResult, GitOpResult,
};
use crate::git::commit::{
    add_files, add_to_gitignore, commit_selected, get_amend_info, get_git_file_content,
    rollback_files, AmendInfo, CommitRequest, CommitResult, GitFileContent,
};
use crate::git::history::{
    checkout_path_from_rev, get_blame, get_file_history, get_path_history, BlameLine,
    FileHistoryEntry, PathHistoryPage, PathHistoryRequest,
};
use crate::git::init::{get_default_init_branch, init_repo_at};
use crate::git::log::{
    cherry_pick, drop_commit, edit_commit_message, fixup_or_squash_commit, get_commit_details,
    get_log_page, locate_in_log, reset_branch, revert_commit, undo_head_commit, CommitDetails,
    LogFilter, LogPage,
};
use crate::git::ops::{
    accept_conflict_side, get_interactive_rebase_plan, get_merge_versions, git_op_control,
    list_conflicts, resolve_conflict, run_interactive_rebase, ConflictFile,
    InteractiveRebaseRequest, MergeVersions, RebasePlanCommit,
};
use crate::git::remote::{
    cancel_clone, cancel_task, get_push_preview, start_clone, start_fetch, start_pull, start_push,
    start_update_project, PushPreview, PushRequest,
};
use crate::git::stash::{
    list_stashes, stash_apply_or_pop, stash_branch, stash_drop, stash_files, stash_push, StashItem,
};
use crate::git::status::{refresh_status_and_emit, StatusEntry, StatusSnapshot};
use crate::settings::load_commit_messages;
use crate::state::AppState;
use crate::workspace::loader::ensure_project_loaded;
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn git_default_branch(state: State<'_, AppState>) -> AppResult<String> {
    let Some(git_exe) = state.git_executable() else {
        return Ok("main".to_string());
    };
    Ok(get_default_init_branch(&git_exe).await)
}

#[tauri::command]
pub async fn git_init(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    initial_branch: String,
) -> AppResult<()> {
    let git_exe = state.require_git_executable()?;
    let git_version = state.git_env.read().version.clone();
    let ctx = ensure_project_loaded(Some(&app), &state, &project_id).await?;
    init_repo_at(
        Some(&app),
        Some(&state),
        &ctx,
        &git_exe,
        git_version.as_deref(),
        &initial_branch,
    )
    .await
}

#[tauri::command]
pub async fn git_status(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<StatusSnapshot> {
    let ctx = state.get_project(&project_id)?;
    refresh_status_and_emit(&app, &ctx).await
}

#[tauri::command]
pub async fn git_file_content(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rev: String,
    rel_path: String,
) -> AppResult<GitFileContent> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_git_file_content(Some(&app), &ctx, &git_exe, &rev, &rel_path).await
}

#[tauri::command]
pub fn git_diff_texts(
    left: String,
    right: String,
    ignore_ws: Option<IgnoreWhitespace>,
) -> Vec<DiffHunk> {
    compute_diff(&left, &right, ignore_ws.unwrap_or_default())
}

#[tauri::command]
pub async fn git_line_markers(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
    current_text: String,
) -> AppResult<Vec<LineMarker>> {
    let ctx = state.get_project(&project_id)?;
    if !ctx.is_git_repo() {
        return Ok(Vec::new());
    }
    let Some(git_exe) = state.git_executable() else {
        return Ok(Vec::new());
    };
    let head = get_git_file_content(Some(&app), &ctx, &git_exe, "HEAD", &rel_path).await?;
    if !head.exists {
        return Ok(Vec::new());
    }
    Ok(compute_line_markers(&head.text, &current_text))
}

#[tauri::command]
pub async fn git_amend_info(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<AmendInfo> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_amend_info(Some(&app), &ctx, &git_exe).await
}

#[tauri::command]
pub async fn git_commit(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    req: CommitRequest,
) -> AppResult<CommitResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    commit_selected(Some(&app), Some(&state.data_dir), &ctx, &git_exe, req).await
}

#[tauri::command]
pub fn git_commit_messages(state: State<'_, AppState>) -> Vec<String> {
    load_commit_messages(&state.data_dir)
}

#[tauri::command]
pub async fn git_rollback(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_paths: Vec<String>,
    delete_untracked: bool,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    rollback_files(Some(&app), &ctx, &git_exe, rel_paths, delete_untracked).await
}

#[tauri::command]
pub async fn git_add(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_paths: Vec<String>,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    add_files(Some(&app), &ctx, &git_exe, rel_paths).await
}

#[tauri::command]
pub async fn git_ignore_add(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_paths: Vec<String>,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    add_to_gitignore(Some(&app), &ctx, rel_paths).await
}

#[tauri::command]
pub async fn git_push_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<PushPreview> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_push_preview(Some(&app), &ctx, &git_exe).await
}

#[tauri::command]
pub fn git_fetch(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<String> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    Ok(start_fetch(app, ctx, git_exe))
}

#[tauri::command]
pub fn git_push(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    req: PushRequest,
) -> AppResult<String> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    Ok(start_push(app, ctx, git_exe, req))
}

#[tauri::command]
pub fn git_update_project(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    strategy: String,
) -> AppResult<String> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    Ok(start_update_project(app, ctx, git_exe, strategy))
}

#[tauri::command]
pub fn git_task_cancel(
    state: State<'_, AppState>,
    project_id: String,
    task_id: String,
) -> AppResult<bool> {
    let ctx = state.get_project(&project_id)?;
    Ok(cancel_task(&ctx, &task_id))
}

// ---------- M2: Branches, Tags, Remotes ----------

#[tauri::command]
pub async fn git_branches(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<BranchesSnapshot> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    list_branches(Some(&app), &ctx, &git_exe).await
}

#[tauri::command]
pub async fn git_check_branch_name(
    state: State<'_, AppState>,
    project_id: String,
    name: String,
) -> AppResult<bool> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    check_branch_name(&ctx, &git_exe, &name).await
}

#[tauri::command]
pub async fn git_checkout(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    target: String,
    is_remote: bool,
    detach: bool,
    mode: String,
) -> AppResult<CheckoutResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    checkout_target(
        Some(&app),
        &ctx,
        &git_exe,
        &target,
        is_remote,
        detach,
        &mode,
    )
    .await
}

#[tauri::command]
pub fn git_checkout_start(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    target: String,
    is_remote: bool,
    detach: bool,
    mode: String,
) -> AppResult<String> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    Ok(start_checkout(
        app, ctx, git_exe, target, is_remote, detach, mode,
    ))
}

#[tauri::command]
pub async fn git_branch_create(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    req: CreateBranchRequest,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    create_branch(Some(&app), &ctx, &git_exe, req).await
}

#[tauri::command]
pub async fn git_branch_rename(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    old_name: String,
    new_name: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    rename_branch(Some(&app), &ctx, &git_exe, &old_name, &new_name).await
}

#[tauri::command]
pub async fn git_branch_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    name: String,
    is_remote: bool,
    force: bool,
) -> AppResult<DeleteBranchResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    delete_branch(Some(&app), &ctx, &git_exe, &name, is_remote, force).await
}

#[tauri::command]
pub async fn git_branch_restore(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    name: String,
    sha: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    restore_branch(Some(&app), &ctx, &git_exe, &name, &sha).await
}

#[tauri::command]
pub async fn git_merge(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    source_ref: String,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    merge_into_current(Some(&app), &ctx, &git_exe, &source_ref).await
}

#[tauri::command]
pub async fn git_rebase(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    onto_ref: String,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    rebase_current_onto(Some(&app), &ctx, &git_exe, &onto_ref).await
}

#[tauri::command]
pub async fn git_checkout_and_rebase(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    target_branch: String,
    is_remote: bool,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    checkout_and_rebase_onto_current(Some(&app), &ctx, &git_exe, &target_branch, is_remote).await
}

#[tauri::command]
pub async fn git_compare_refs(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    base_ref: String,
    target_ref: String,
    with_working_tree: bool,
) -> AppResult<BranchCompareResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    compare_refs(
        Some(&app),
        &ctx,
        &git_exe,
        &base_ref,
        &target_ref,
        with_working_tree,
    )
    .await
}

#[tauri::command]
pub async fn git_tag_create(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    name: String,
    target: Option<String>,
    message: Option<String>,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    create_tag(
        Some(&app),
        &ctx,
        &git_exe,
        &name,
        target.as_deref(),
        message.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn git_tag_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    name: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    delete_tag(Some(&app), &ctx, &git_exe, &name).await
}

#[tauri::command]
pub async fn git_tag_push(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    remote: String,
    name: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    push_tag(Some(&app), &ctx, &git_exe, &remote, &name).await
}

#[tauri::command]
pub async fn git_remote_add(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    name: String,
    url: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    remote_add(Some(&app), &ctx, &git_exe, &name, &url).await
}

#[tauri::command]
pub async fn git_remote_set_url(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    name: String,
    url: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    remote_set_url(Some(&app), &ctx, &git_exe, &name, &url).await
}

#[tauri::command]
pub async fn git_remote_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    name: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    remote_remove(Some(&app), &ctx, &git_exe, &name).await
}

// ---------- M2: Git Log & Commit Actions ----------

#[tauri::command]
pub async fn git_log(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    filter: LogFilter,
    offset: usize,
    limit: usize,
    force_refresh: bool,
) -> AppResult<LogPage> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_log_page(
        Some(&app),
        &ctx,
        &git_exe,
        filter,
        offset,
        limit,
        force_refresh,
    )
    .await
}

#[tauri::command]
pub async fn git_log_locate(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    query: String,
) -> AppResult<Option<usize>> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    locate_in_log(Some(&app), &ctx, &git_exe, &query).await
}

#[tauri::command]
pub async fn git_commit_details(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    sha: String,
) -> AppResult<CommitDetails> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_commit_details(Some(&app), &ctx, &git_exe, &sha).await
}

#[tauri::command]
pub async fn git_cherry_pick(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    sha: String,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    cherry_pick(Some(&app), &ctx, &git_exe, &sha).await
}

#[tauri::command]
pub async fn git_revert_commit(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    sha: String,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    revert_commit(Some(&app), &ctx, &git_exe, &sha).await
}

#[tauri::command]
pub async fn git_reset(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    sha: String,
    mode: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    reset_branch(Some(&app), &ctx, &git_exe, &sha, &mode).await
}

#[tauri::command]
pub async fn git_undo_commit(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<String> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    undo_head_commit(Some(&app), &ctx, &git_exe).await
}

#[tauri::command]
pub async fn git_edit_commit_message(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    sha: String,
    new_message: String,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    edit_commit_message(Some(&app), &ctx, &git_exe, &sha, &new_message).await
}

#[tauri::command]
pub async fn git_drop_commit(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    sha: String,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    drop_commit(Some(&app), &ctx, &git_exe, &sha).await
}

#[tauri::command]
pub async fn git_fixup_commit(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    source_sha: String,
    target_sha: String,
    squash: bool,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    fixup_or_squash_commit(Some(&app), &ctx, &git_exe, &source_sha, &target_sha, squash).await
}

// ---------- M3: Conflicts, 3-Way Merge, Interactive Rebase, Stash, Blame, History, Pull/Clone ----------

#[tauri::command]
pub async fn git_op_action(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    action: String,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    git_op_control(Some(&app), &ctx, &git_exe, &action).await
}

#[tauri::command]
pub async fn git_conflicts(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Vec<ConflictFile>> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    list_conflicts(Some(&app), &ctx, &git_exe).await
}

#[tauri::command]
pub async fn git_merge_versions(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
) -> AppResult<MergeVersions> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_merge_versions(Some(&app), &ctx, &git_exe, &rel_path).await
}

#[tauri::command]
pub async fn git_accept_conflict(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
    side: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    accept_conflict_side(Some(&app), &ctx, &git_exe, &rel_path, &side).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn git_resolve_conflict(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
    content: String,
    encoding: String,
    has_bom: bool,
    eol: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    resolve_conflict(
        Some(&app),
        &ctx,
        &git_exe,
        &rel_path,
        &content,
        &encoding,
        has_bom,
        &eol,
    )
    .await
}

#[tauri::command]
pub async fn git_rebase_plan(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    base_sha: String,
) -> AppResult<Vec<RebasePlanCommit>> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_interactive_rebase_plan(Some(&app), &ctx, &git_exe, &base_sha).await
}

#[tauri::command]
pub async fn git_rebase_interactive(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    req: InteractiveRebaseRequest,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    run_interactive_rebase(Some(&app), &ctx, &git_exe, req).await
}

#[tauri::command]
pub async fn git_stash_list(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Vec<StashItem>> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    list_stashes(Some(&app), &ctx, &git_exe).await
}

#[tauri::command]
pub async fn git_stash_files(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    stash_ref: String,
) -> AppResult<Vec<StatusEntry>> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    stash_files(Some(&app), &ctx, &git_exe, &stash_ref).await
}

#[tauri::command]
pub async fn git_stash_push(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    message: Option<String>,
    include_untracked: bool,
    keep_index: bool,
) -> AppResult<String> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    stash_push(
        Some(&app),
        &ctx,
        &git_exe,
        message.as_deref(),
        include_untracked,
        keep_index,
    )
    .await
}

#[tauri::command]
pub async fn git_stash_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    stash_ref: String,
    pop: bool,
) -> AppResult<GitOpResult> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    stash_apply_or_pop(Some(&app), &ctx, &git_exe, &stash_ref, pop).await
}

#[tauri::command]
pub async fn git_stash_drop(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    stash_ref: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    stash_drop(Some(&app), &ctx, &git_exe, &stash_ref).await
}

#[tauri::command]
pub async fn git_stash_branch(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    branch_name: String,
    stash_ref: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    stash_branch(Some(&app), &ctx, &git_exe, &branch_name, &stash_ref).await
}

#[tauri::command]
pub async fn git_blame(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
) -> AppResult<Vec<BlameLine>> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_blame(Some(&app), &ctx, &git_exe, &rel_path).await
}

#[tauri::command]
pub async fn git_file_history(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
    limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_file_history(Some(&app), &ctx, &git_exe, &rel_path, limit.unwrap_or(200)).await
}

#[tauri::command]
pub async fn git_path_history(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    req: PathHistoryRequest,
) -> AppResult<PathHistoryPage> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    get_path_history(Some(&app), &ctx, &git_exe, req).await
}

#[tauri::command]
pub async fn git_checkout_path_from_rev(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rev: String,
    source_path: String,
    target_path: Option<String>,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    checkout_path_from_rev(
        Some(&app),
        &ctx,
        &git_exe,
        &rev,
        &source_path,
        target_path.as_deref(),
    )
    .await
}

#[tauri::command]
pub fn git_pull(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    remote: String,
    branch: String,
    rebase: bool,
) -> AppResult<String> {
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    Ok(start_pull(app, ctx, git_exe, remote, branch, rebase))
}

#[tauri::command]
pub fn git_clone(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    target_dir: String,
) -> AppResult<String> {
    let git_exe = state.require_git_executable()?;
    start_clone(
        app,
        std::sync::Arc::clone(&state.clone_tasks),
        git_exe,
        url,
        target_dir,
    )
}

#[tauri::command]
pub fn git_clone_cancel(state: State<'_, AppState>, task_id: String) -> bool {
    cancel_clone(&state.clone_tasks, &task_id)
}

#[tauri::command]
pub async fn git_file_base64(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    rev: String,
    rel_path: String,
) -> AppResult<Option<String>> {
    use base64::Engine;
    let ctx = state.get_project(&project_id)?;
    let git_exe = state.require_git_executable()?;
    let spec = format!("{rev}:{rel_path}");
    let out = crate::git::runner::run_git(
        Some(&app),
        Some(&ctx.id),
        &git_exe,
        &ctx.access_root(),
        &["show", &spec],
        crate::git::runner::GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;
    if out.exit_code != 0 {
        return Ok(None);
    }
    Ok(Some(
        base64::engine::general_purpose::STANDARD.encode(&out.stdout),
    ))
}
