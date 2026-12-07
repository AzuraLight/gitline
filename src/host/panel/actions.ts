import * as vscode from "vscode";
import {
  createBranchFrom,
  createTagAt,
  fetchAll,
  isValidRefName,
  pullCurrent,
  pushCurrent,
  readRemoteUrl,
  readUpstream,
  remotesContaining,
  renameBranch,
  splitRemoteBranch,
  runBranchAction,
  runCommitAction,
  runStashAction,
  type BranchActionId,
  type CommitActionId,
  type StashActionId,
} from "../../core/gitPanelActions";
import { branchWebUrl, commitWebUrl, remoteWebBase, type RemoteWeb } from "../../core/remoteWebUrl";
import { confirm, reportAndReload } from "./common";
import { getActiveRepoRoot } from "./repos";

export async function dispatchCommitAction(
  webview: Pick<vscode.Webview, "postMessage">,
  action: CommitActionId,
  hash: string,
): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const short = hash.slice(0, 7);
  const prompts: Record<CommitActionId, { msg: string; destructive: boolean }> = {
    "checkout-detached": { msg: vscode.l10n.t("Checkout detached at {0}?", short), destructive: false },
    "merge-commit": { msg: vscode.l10n.t("Merge {0} into the current branch?", short), destructive: false },
    "rebase-onto": { msg: vscode.l10n.t("Rebase the current branch onto {0}?", short), destructive: false },
    "cherry-pick": { msg: vscode.l10n.t("Cherry-pick {0}?", short), destructive: false },
    "revert": { msg: vscode.l10n.t("Create a revert commit for {0}?", short), destructive: false },
    "reset-soft": { msg: vscode.l10n.t("Move branch tip to {0} (soft)?", short), destructive: false },
    "reset-mixed": { msg: vscode.l10n.t("Move branch tip to {0} (mixed)?", short), destructive: false },
    "reset-hard": {
      msg: vscode.l10n.t("HARD reset to {0}? Discards local commits and changes after that point.", short),
      destructive: true,
    },
  };
  const p = prompts[action];
  if (!(await confirm(p.msg, p.destructive))) return;
  await reportAndReload(webview, () => runCommitAction(root, action, hash));
}

export async function dispatchBranchAction(
  webview: Pick<vscode.Webview, "postMessage">,
  action: BranchActionId,
  branch: string,
): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const prompts: Record<BranchActionId, { msg: string; destructive: boolean }> = {
    "branch-checkout": { msg: vscode.l10n.t("Checkout {0}?", branch), destructive: false },
    "branch-checkout-remote": {
      msg: vscode.l10n.t("Create local branch tracking {0}?", branch),
      destructive: false,
    },
    "branch-delete": { msg: vscode.l10n.t("Delete branch {0}?", branch), destructive: true },
    "branch-delete-force": {
      msg: vscode.l10n.t("Force delete branch {0}? Unmerged commits will be lost.", branch),
      destructive: true,
    },
    "branch-delete-remote": {
      msg: vscode.l10n.t("Delete REMOTE branch {0}? This pushes a delete.", branch),
      destructive: true,
    },
    "branch-fetch": { msg: vscode.l10n.t("Fetch {0}?", branch), destructive: false },
    "branch-push": { msg: vscode.l10n.t("Push {0} to its remote?", branch), destructive: false },
    "branch-push-force": {
      msg: vscode.l10n.t("Force-push {0} (with lease)? Overwrites the remote branch.", branch),
      destructive: true,
    },
    "branch-merge-into-current": {
      msg: vscode.l10n.t("Merge {0} into the current branch?", branch),
      destructive: false,
    },
    "branch-rebase-current-onto": {
      msg: vscode.l10n.t("Rebase current branch onto {0}?", branch),
      destructive: false,
    },
  };
  const p = prompts[action];
  if (!(await confirm(p.msg, p.destructive))) return;
  await reportAndReload(webview, () => runBranchAction(root, action, branch));
}

export async function dispatchStashAction(
  webview: Pick<vscode.Webview, "postMessage">,
  action: StashActionId,
  ref: string,
): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const prompts: Record<StashActionId, { msg: string; destructive: boolean }> = {
    "stash-apply": { msg: vscode.l10n.t("Apply {0} to the working tree?", ref), destructive: false },
    "stash-pop": {
      msg: vscode.l10n.t("Pop {0} (apply and drop)?", ref),
      destructive: true,
    },
    "stash-drop": { msg: vscode.l10n.t("Drop {0}? Cannot be undone.", ref), destructive: true },
  };
  const p = prompts[action];
  if (!(await confirm(p.msg, p.destructive))) return;
  await reportAndReload(webview, () => runStashAction(root, action, ref));
}

export type SyncOp = "pull" | "push" | "fetch";

/** Runs pull / push / fetch with a cancellable-looking progress notice — they can take a while on slow remotes. */
export async function runSyncWithProgress(root: string, op: SyncOp): Promise<void> {
  const titles: Record<SyncOp, string> = {
    pull: vscode.l10n.t("Gitline: Pulling…"),
    push: vscode.l10n.t("Gitline: Pushing…"),
    fetch: vscode.l10n.t("Gitline: Fetching…"),
  };
  const run = op === "pull" ? pullCurrent : op === "push" ? pushCurrent : fetchAll;
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: titles[op] },
    () => run(root),
  );
}

export async function dispatchSyncOp(webview: Pick<vscode.Webview, "postMessage">, op: SyncOp): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  await reportAndReload(webview, () => runSyncWithProgress(root, op));
}

export async function promptCreateBranch(webview: Pick<vscode.Webview, "postMessage">, refspec: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const name = await vscode.window.showInputBox({
    prompt: vscode.l10n.t("New branch name (at {0})", refspec.slice(0, 7)),
    validateInput: (v) => (isValidRefName(v) ? undefined : vscode.l10n.t("Invalid branch name")),
  });
  if (!name) return;
  await reportAndReload(webview, () => createBranchFrom(root, name, refspec));
}

export async function promptCreateTag(webview: Pick<vscode.Webview, "postMessage">, refspec: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const name = await vscode.window.showInputBox({
    prompt: vscode.l10n.t("Tag name (at {0})", refspec.slice(0, 7)),
    validateInput: (v) => (isValidRefName(v) ? undefined : vscode.l10n.t("Invalid tag name")),
  });
  if (!name) return;
  // Escape cancels; an empty message makes a lightweight tag, as before 1.8.0.
  const message = await vscode.window.showInputBox({
    prompt: vscode.l10n.t("Tag message (leave empty for a lightweight tag)"),
    placeHolder: vscode.l10n.t("e.g. Release 1.8.0"),
  });
  if (message === undefined) return;
  await reportAndReload(webview, () => createTagAt(root, name, refspec, message));
}

export async function promptRenameBranch(webview: Pick<vscode.Webview, "postMessage">, branch: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const next = await vscode.window.showInputBox({
    prompt: vscode.l10n.t("Rename {0} to…", branch),
    value: branch,
    validateInput: (v) => (isValidRefName(v) ? undefined : vscode.l10n.t("Invalid branch name")),
  });
  if (!next || next === branch) return;
  await reportAndReload(webview, () => renameBranch(root, branch, next));
}

export async function copyToClipboard(text: string): Promise<void> {
  await vscode.env.clipboard.writeText(text);
  void vscode.window.setStatusBarMessage(vscode.l10n.t("Copied to clipboard"), 1500);
}

function gitlabHosts(): string[] {
  const v = vscode.workspace.getConfiguration("gitline.remotes").get<unknown>("gitlabHosts");
  return Array.isArray(v) ? v.filter((h): h is string => typeof h === "string") : [];
}

/** Web base of a remote, or null after telling the user why it cannot be opened. */
async function remoteWebOrExplain(root: string, remote: string): Promise<RemoteWeb | null> {
  const web = remoteWebBase(await readRemoteUrl(root, remote), gitlabHosts());
  if (!web) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t(
        "Gitline can't open remote {0} in a browser: only GitHub, GitLab and Azure DevOps remotes are supported. For a self-hosted GitLab, add its host to the gitline.remotes.gitlabHosts setting.",
        remote,
      ),
    );
  }
  return web;
}

// The URL goes to openExternal as a string: VS Code then opens that exact text. A Uri would be
// printed again by VS Code's own encoder, which turns "=" in "?version=GB…" into "%3D".
function openUrl(url: string): void {
  void (vscode.env.openExternal as unknown as (target: string) => Thenable<boolean>)(url);
}

export async function openCommitInBrowser(hash: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const remotes = await remotesContaining(root, hash);
  if (remotes.length === 0) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t("Commit {0} is not on any remote branch yet. Push it first.", hash.slice(0, 7)),
    );
    return;
  }
  const choices: { label: string; description: string; web: RemoteWeb }[] = [];
  for (const remote of remotes) {
    const web = remoteWebBase(await readRemoteUrl(root, remote), gitlabHosts());
    if (web) choices.push({ label: web.base, description: remote, web });
  }
  if (choices.length === 0) {
    await remoteWebOrExplain(root, remotes[0]);
    return;
  }
  const pick = choices.length === 1
    ? choices[0]
    : await vscode.window.showQuickPick(choices, { placeHolder: vscode.l10n.t("Open the commit on which remote?") });
  if (pick) openUrl(commitWebUrl(pick.web, hash));
}

/** `isRemote`: `branch` is a remote-tracking name like `origin/feature/x`; else a local branch. */
export async function openBranchInBrowser(branch: string, isRemote: boolean): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  let target: { remote: string; branch: string } | null;
  if (isRemote) {
    target = await splitRemoteBranch(root, branch);
  } else {
    const up = await readUpstream(root, branch);
    if (up.state === "none") {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("{0} has no upstream branch on a remote. Push it with an upstream first.", branch),
      );
      return;
    }
    if (up.state === "gone") {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("The upstream of {0} ({1}/{2}) is not on the remote: it was not pushed yet or was deleted there.", branch, up.remote, up.branch),
      );
      return;
    }
    target = up;
  }
  if (!target) return;
  const web = await remoteWebOrExplain(root, target.remote);
  if (web) openUrl(branchWebUrl(web, target.branch));
}


