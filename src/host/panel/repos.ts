import * as vscode from "vscode";
import { post } from "../protocol";
import { existingRecent, normalizeRecent, pushRecent, repoLabel } from "../../core/repoScan";
import { listRepoRoots, pickCommitGraphRepoRoot, sameRepo } from "../repoPick";
import { SELECTED_REPO_KEY, panel } from "./state";

/**
 * The repo the panel should act on: the user's picked repo when it is still
 * present in the current window, otherwise the auto-detected default. All
 * backend handlers resolve through here so the multi-repo picker is honored.
 */
export async function getActiveRepoRoot(): Promise<string | null> {
  const stored = panel.context?.workspaceState.get<string>(SELECTED_REPO_KEY);
  if (stored) {
    const { all } = await listAllRepos();
    const hit = all.find((r) => sameRepo(r, stored));
    if (hit) {
      return hit;
    }
    // The picked repository is gone (deleted, moved, its recent entry cleared): forget it, so the
    // panel does not keep pointing at a folder that is not there.
    await panel.context?.workspaceState.update(SELECTED_REPO_KEY, undefined);
  }
  return pickCommitGraphRepoRoot();
}

/** The picker's choice (also used by the integration tests). Ignored unless the repository is listed. */
export async function setSelectedRepo(root: string): Promise<void> {
  const { all, workspace } = await listAllRepos();
  const target = all.find((r) => sameRepo(r, root));
  if (!target) {
    return;
  }
  await panel.context?.workspaceState.update(SELECTED_REPO_KEY, target);
  // Picking a repository from outside the workspace keeps it near the top of the recent list.
  if (!workspace.some((w) => sameRepo(w, target))) await rememberRecent(target);
}

// ---- Recent repositories (opened from outside the workspace) ------------------------------------

/**
 * Global, not per workspace: "recent" means across windows, as in Fork / GitKraken. One list per
 * remote kind (local, ssh-remote, wsl, …), so a path opened on one machine is not offered on another
 * where the same path may be a different repository — or none.
 */
export function recentReposKey(): string {
  return vscode.env.remoteName ? `gitline.recentRepos:${vscode.env.remoteName}` : "gitline.recentRepos";
}

async function readRecent(): Promise<string[]> {
  const existing = await existingRecent(normalizeRecent(panel.context?.globalState.get(recentReposKey())));
  // The same folder stored twice in different spellings (case, /private/var) shows once.
  return existing.filter((p, i) => existing.findIndex((q) => sameRepo(p, q)) === i);
}

export async function rememberRecent(root: string): Promise<void> {
  const list = normalizeRecent(panel.context?.globalState.get(recentReposKey()));
  await panel.context?.globalState.update(recentReposKey(), pushRecent(list, root));
}

/** Workspace repositories, recent ones not already among them, and both together. */
async function listAllRepos(force = false): Promise<{ workspace: string[]; recent: string[]; all: string[] }> {
  const workspace = await listRepoRoots({ force });
  const recent = (await readRecent()).filter((r) => !workspace.some((w) => sameRepo(w, r)));
  return { workspace, recent, all: [...workspace, ...recent] };
}

export type RepoItem = { path: string; name: string; detail: string; group: "workspace" | "recent" };

/** What the picker shows for each repository: name, where it is, and which section it belongs to. */
export async function repoItems(force = false): Promise<RepoItem[]> {
  const { workspace, recent } = await listAllRepos(force);
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const item = (p: string, group: RepoItem["group"]): RepoItem => ({ path: p, group, ...repoLabel(p, folders) });
  return [...workspace.map((p) => item(p, "workspace")), ...recent.map((p) => item(p, "recent"))];
}

export async function sendRepoList(webview: Pick<vscode.Webview, "postMessage">, force: boolean): Promise<void> {
  const items = await repoItems(force);
  const selected = await getActiveRepoRoot();
  void post(webview, { type: "repoList", items, selectedRepo: selected ?? "" });
}

export async function selectRepoAndReload(webview: Pick<vscode.Webview, "postMessage">, root: string): Promise<void> {
  await setSelectedRepo(root);
  post(webview, { type: "reloadNow" });
}

