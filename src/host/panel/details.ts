import * as path from "path";
import * as vscode from "vscode";
import { post } from "../protocol";
import { errorMessage } from "../../core/errors";
import { readCommitFiles, readCompareFiles, readFirstParent, readStashFiles } from "../../core/gitExec";
import { readConflictedFiles } from "../../core/pausedOp";
import { commitFileUri, commitShowUri, compareShowUri } from "../commitShowProvider";
import { getActiveRepoRoot } from "./repos";
import { panel } from "./state";

export async function openCommitPreview(sha: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) {
    return;
  }
  const doc = await vscode.workspace.openTextDocument(commitShowUri(root, sha));
  await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true });
}

export async function sendStashFiles(webview: Pick<vscode.Webview, "postMessage">, ref: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  try {
    const files = await readStashFiles(root, ref);
    post(webview, { type: "stashFiles", ref, files });
  } catch (e: unknown) {
    const msg = errorMessage(e);
    post(webview, { type: "stashFilesError", ref, message: msg });
  }
}

export async function openStashFileDiff(ref: string, filePath: string, oldPath: string | undefined): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const before = oldPath || filePath;
  const leftUri = commitFileUri(root, `${ref}^1`, before);
  const rightUri = commitFileUri(root, ref, filePath);
  const title = vscode.l10n.t("{0} ({1})", filePath, ref);
  await vscode.commands.executeCommand("vscode.diff", leftUri, rightUri, title, {
    preview: true,
    preserveFocus: true,
  });
}

/**
 * A conflicted file from the banner: open it, where VS Code offers its conflict actions and merge
 * editor. Resolved against the repository on screen, and only a path git lists as conflicted there:
 * the path comes from the webview.
 */
export async function openConflictFile(rel: string): Promise<void> {
  const root = panel.shownRoot;
  if (!root || typeof rel !== "string" || !rel) return;
  if (!(await readConflictedFiles(root)).includes(rel)) return;
  const abs = path.join(root, rel);
  try {
    await vscode.window.showTextDocument(vscode.Uri.file(abs), { preview: false });
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", errorMessage(e)));
  }
}

export async function sendCompareFiles(webview: Pick<vscode.Webview, "postMessage">, a: string, b: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  try {
    const files = await readCompareFiles(root, a, b);
    post(webview, { type: "compareFiles", a, b, files });
  } catch (e: unknown) {
    const msg = errorMessage(e);
    post(webview, { type: "compareFilesError", a, b, message: msg });
  }
}

export async function openComparePatch(a: string, b: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const doc = await vscode.workspace.openTextDocument(compareShowUri(root, a, b));
  await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true });
}

export async function openCompareFileDiff(
  a: string,
  b: string,
  filePath: string,
  status: string,
  oldPath: string | undefined,
): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const sa = a.slice(0, 7);
  const sb = b.slice(0, 7);
  const title =
    status === "R" && oldPath
      ? vscode.l10n.t("{0} → {1} ({2}..{3})", oldPath, filePath, sa, sb)
      : vscode.l10n.t("{0} ({1}..{2})", filePath, sa, sb);
  let leftUri: vscode.Uri;
  let rightUri: vscode.Uri;
  if (status === "A") {
    leftUri = commitFileUri(root, "", filePath);
    rightUri = commitFileUri(root, b, filePath);
  } else if (status === "D") {
    leftUri = commitFileUri(root, a, filePath);
    rightUri = commitFileUri(root, "", filePath);
  } else if (status === "R" && oldPath) {
    leftUri = commitFileUri(root, a, oldPath);
    rightUri = commitFileUri(root, b, filePath);
  } else {
    leftUri = commitFileUri(root, a, filePath);
    rightUri = commitFileUri(root, b, filePath);
  }
  await vscode.commands.executeCommand("vscode.diff", leftUri, rightUri, title, {
    preview: true,
    preserveFocus: true,
  });
}

export async function sendCommitFiles(webview: Pick<vscode.Webview, "postMessage">, hash: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) {
    return;
  }
  try {
    const files = await readCommitFiles(root, hash);
    post(webview, { type: "commitFiles", hash, files });
  } catch (e: unknown) {
    const msg = errorMessage(e);
    post(webview, { type: "commitFilesError", hash, message: msg });
  }
}

export async function openCommitFileDiff(
  hash: string,
  filePath: string,
  status: string,
  oldPath: string | undefined,
): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) {
    return;
  }
  const parent = await readFirstParent(root, hash);
  const short = hash.slice(0, 7);
  const title =
    status === "R" && oldPath
      ? vscode.l10n.t("{0} → {1} ({2})", oldPath, filePath, short)
      : vscode.l10n.t("{0} ({1})", filePath, short);
  // For Added (A): left side empty, right is current commit.
  // For Deleted (D): left is parent, right empty.
  // For Renamed (R): left = parent at oldPath, right = current at new path.
  let leftUri: vscode.Uri;
  let rightUri: vscode.Uri;
  if (status === "A") {
    leftUri = commitFileUri(root, "", filePath);
    rightUri = commitFileUri(root, hash, filePath);
  } else if (status === "D") {
    leftUri = commitFileUri(root, parent, filePath);
    rightUri = commitFileUri(root, "", filePath);
  } else if (status === "R" && oldPath) {
    leftUri = commitFileUri(root, parent, oldPath);
    rightUri = commitFileUri(root, hash, filePath);
  } else {
    leftUri = commitFileUri(root, parent, filePath);
    rightUri = commitFileUri(root, hash, filePath);
  }
  await vscode.commands.executeCommand("vscode.diff", leftUri, rightUri, title, {
    preview: true,
    preserveFocus: true,
  });
}

