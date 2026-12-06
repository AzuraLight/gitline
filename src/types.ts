/** One row from `git log` machine output. */
export type GitCommitRef = {
  /** Display label (e.g. "main", "origin/main", "v1.2.0"). */
  label: string;
  /** "head" (current branch), "local", "remote", "tag", or "other". */
  kind: "head" | "local" | "remote" | "tag" | "other";
};

export type GitCommitRow = {
  hash: string;
  parents: string[];
  subject: string;
  author: string;
  dateSec: number;
  refs: GitCommitRef[];
  /** Set when the view is not HEAD's own log and this commit is not reachable from HEAD. */
  offHead?: boolean;
};

/** Grouped refs for the branch tree (SourceTree-style sidebar). */
export type GitRemoteBranchGroup = { remote: string; branches: string[] };

export type GitBranchTreePayload = {
  current: string;
  locals: string[];
  remotes: GitRemoteBranchGroup[];
};

/** One line from `git blame --porcelain`. */
export type GitWorkingState = {
  staged: number;
  modified: number;
  untracked: number;
  conflicted: number;
};

export type GitStashEntry = {
  /** Stash ref like `stash@{0}`. */
  ref: string;
  /** Short SHA the stash sits on. */
  parentShort: string;
  subject: string;
  dateSec: number;
};

/** Upstream tracking state of the current branch for the remote-sync toolbar. */
export type GitSyncState = {
  /** Upstream ref like `origin/main`, or null when the branch has no upstream. */
  upstream: string | null;
  /** Commits on HEAD not on upstream. */
  ahead: number;
  /** Commits on upstream not on HEAD. */
  behind: number;
};

export type GitCommitFile = {
  /** Single-letter status: A/M/D/R/C/T. */
  status: string;
  /** Repo-relative path after the change (rename target). */
  path: string;
  /** Original path when renamed/copied. */
  oldPath?: string;
  insertions: number;
  deletions: number;
};

/** One worktree entry from `git worktree list --porcelain`. */
export type GitWorktreeEntry = {
  /** Resolved filesystem path of the worktree. */
  path: string;
  /** Commit SHA checked out in this worktree, or empty. */
  head: string;
  /** Short local branch name when checked out on a branch, or null when detached/bare. */
  branch: string | null;
  /** True when HEAD is detached. */
  detached: boolean;
  /** True for a bare repository entry. */
  bare: boolean;
  /** True when locked (`git worktree lock`). */
  locked: boolean;
  /** Optional lock reason. */
  lockReason?: string;
  /** True when prunable (directory missing on disk). */
  prunable: boolean;
  /** Optional prunable reason. */
  prunableReason?: string;
  /** True for the main worktree (always the first entry). */
  isMain: boolean;
  /** True when this worktree is the repository root currently shown in Gitline. */
  isCurrent: boolean;
};

