import * as fs from "fs";
import * as path from "path";
import { runGitCommand } from "./gitExec";
import { assertRefName } from "./gitPanelActions";
import type { GitWorktreeEntry } from "./types";

function pathIdentity(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function sameWorktreePath(a: string, b: string): boolean {
  return pathIdentity(a) === pathIdentity(b);
}

/**
 * 解析 `git worktree list --porcelain` 输出为结构化列表。
 * 每个 worktree 块以空行分隔，第一项为主 worktree。
 */
export function parseWorktreeListPorcelain(output: string, currentRoot?: string): GitWorktreeEntry[] {
  const blocks = output
    .split(/\r?\n\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  const entries: GitWorktreeEntry[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split(/\r?\n/);
    let wtPath = "";
    let head = "";
    let branch: string | null = null;
    let detached = false;
    let bare = false;
    let locked = false;
    let lockReason: string | undefined;
    let prunable = false;
    let prunableReason: string | undefined;

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (line.startsWith("worktree ")) {
        wtPath = line.slice("worktree ".length);
      } else if (line.startsWith("HEAD ")) {
        head = line.slice("HEAD ".length).trim();
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim();
        branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "detached") {
        detached = true;
      } else if (line === "bare") {
        bare = true;
      } else if (line === "locked" || line.startsWith("locked ")) {
        locked = true;
        const reason = line.slice("locked".length).trim();
        if (reason) lockReason = reason;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
        const reason = line.slice("prunable".length).trim();
        if (reason) prunableReason = reason;
      }
    }

    if (!wtPath) continue;
    const isCurrent = currentRoot ? sameWorktreePath(wtPath, currentRoot) : false;
    entries.push({
      path: wtPath,
      head,
      branch,
      detached,
      bare,
      locked,
      lockReason,
      prunable,
      prunableReason,
      isMain: i === 0,
      isCurrent,
    });
  }

  return entries;
}

/**
 * 为新建 worktree 生成默认目录路径（位于仓库同级目录下，名称为 `<repo>-<suffix>`）。
 */
export function suggestedWorktreePath(repoRoot: string, refName: string): string {
  const abs = path.resolve(repoRoot);
  const parent = path.dirname(abs);
  const repoName = path.basename(abs) || "repo";
  const safeSuffix =
    refName
      .trim()
      .replace(/[/\\:*?"<>|\s]+/g, "-")
      .replace(/^-+|-+$/g, "") || "worktree";
  return path.join(parent, `${repoName}-${safeSuffix}`);
}

/** 读取仓库的所有 worktree（路径已规范化为系统绝对路径）。 */
export async function readWorktrees(cwd: string): Promise<GitWorktreeEntry[]> {
  const out = await runGitCommand(cwd, ["worktree", "list", "--porcelain"]);
  return parseWorktreeListPorcelain(out, cwd).map((entry) => ({
    ...entry,
    path: path.resolve(entry.path),
  }));
}

export type AddWorktreeOptions = {
  targetPath: string;
  /** 检出已有分支。 */
  branch?: string;
  /** 创建并检出新分支。 */
  newBranch?: string;
  /** 新分支或分离头指针基于的引用（默认 HEAD）。 */
  baseRef?: string;
  /** 以 detached HEAD 方式创建。 */
  detach?: boolean;
};

/** 创建新的 worktree。 */
export async function addWorktree(cwd: string, opts: AddWorktreeOptions): Promise<string> {
  const resolved = path.resolve(cwd, opts.targetPath);
  const args = ["worktree", "add"];
  if (opts.detach) {
    args.push("--detach", resolved);
    if (opts.baseRef) args.push(assertRefName(opts.baseRef));
  } else if (opts.newBranch) {
    args.push("-b", assertRefName(opts.newBranch), resolved);
    if (opts.baseRef) args.push(assertRefName(opts.baseRef));
  } else if (opts.branch) {
    args.push(resolved, assertRefName(opts.branch));
  } else {
    args.push(resolved);
    if (opts.baseRef) args.push(assertRefName(opts.baseRef));
  }
  await runGitCommand(cwd, args);
  return resolved;
}

/**
 * 删除指定的 worktree。
 * `force`: 强制删除包含未提交修改的 worktree；`forceLocked`: 连同锁定状态一起强制删除（`-f -f`）。
 */
export async function removeWorktree(
  cwd: string,
  targetPath: string,
  force = false,
  forceLocked = false,
): Promise<void> {
  const resolved = path.resolve(cwd, targetPath);
  const args = ["worktree", "remove"];
  if (forceLocked) {
    args.push("-f", "-f");
  } else if (force) {
    args.push("-f");
  }
  args.push(resolved);
  await runGitCommand(cwd, args);
}

/** 锁定指定的 worktree，防止被自动清理或误删。 */
export async function lockWorktree(cwd: string, targetPath: string, reason?: string): Promise<void> {
  const resolved = path.resolve(cwd, targetPath);
  const args = ["worktree", "lock"];
  const trimmed = reason?.trim();
  if (trimmed) args.push("--reason", trimmed);
  args.push(resolved);
  await runGitCommand(cwd, args);
}

/** 解锁指定的 worktree。 */
export async function unlockWorktree(cwd: string, targetPath: string): Promise<void> {
  const resolved = path.resolve(cwd, targetPath);
  await runGitCommand(cwd, ["worktree", "unlock", resolved]);
}

/** 清理已失效（目录不存在）的 worktree 管理信息。 */
export async function pruneWorktrees(cwd: string): Promise<void> {
  await runGitCommand(cwd, ["worktree", "prune"]);
}
