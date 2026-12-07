import * as path from "path";
import * as vscode from "vscode";
import { post } from "../protocol";
import { getRepoRoot } from "../../core/gitExec";
import { getActiveRepoRoot, rememberRecent, setSelectedRepo } from "./repos";
import { SELECTED_REPO_KEY, panel } from "./state";

/**
 * "Gitline: Open Repository…": pick any folder (on the remote side in a remote window), make sure
 * it is a Git repository, remember it as recent and show it.
 */
export async function openRepositoryCommand(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: vscode.l10n.t("Open Repository"),
    title: vscode.l10n.t("Gitline: Open Repository"),
  });
  const folder = picked?.[0];
  if (!folder) return;
  const top = await getRepoRoot(folder.fsPath);
  if (!top) {
    void vscode.window.showWarningMessage(vscode.l10n.t("“{0}” is not inside a Git repository.", folder.fsPath));
    return;
  }
  const root = path.resolve(top);
  await rememberRecent(root);
  await panel.context?.workspaceState.update(SELECTED_REPO_KEY, root);
  await revealCommitPanelAndReload();
}

/** Tells the webview to load history filtered to `relativePath`. */
export async function revealCommitPanelWithPath(relativePath: string): Promise<void> {
  await revealCommitPanelAndReload();
  if (panel.view) {
    post(panel.view.webview, { type: "setPathFilter", path: relativePath });
  }
}

/**
 * Opens the panel on `root` (switching the repo picker if needed) with `sha` selected.
 * The webview finds it through the SHA search, so it works however old the commit is.
 */
export async function revealCommitInPanel(root: string, sha: string): Promise<void> {
  if ((await getActiveRepoRoot()) !== root) {
    await setSelectedRepo(root);
  }
  await revealCommitPanelAndReload();
  if (panel.view) post(panel.view.webview, { type: "revealCommit", hash: sha });
}

/** Focuses the bottom commit panel and asks the webview to reload graph data. */
export async function revealCommitPanelAndReload(): Promise<void> {
  if (panel.view) {
    panel.view.show(true);
    post(panel.view.webview, { type: "reloadNow" });
    return;
  }
  const tryIds = ["gitline.panel.focus", "workbench.view.extension.gitlinePanel"];
  for (const id of tryIds) {
    try {
      await vscode.commands.executeCommand(id);
      break;
    } catch {
      // Try next id (varies by VS Code / Cursor build).
    }
  }
  await new Promise((r) => setTimeout(r, 150));
  if (panel.view) {
    (panel.view as vscode.WebviewView).show(true);
    post((panel.view as vscode.WebviewView).webview, { type: "reloadNow" });
  }
}

