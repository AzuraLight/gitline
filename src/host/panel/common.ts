import * as vscode from "vscode";
import { post } from "../protocol";
import { errorMessage } from "../../core/errors";
import { readPausedKind, type PausedKind } from "../../core/pausedOp";
import { getActiveRepoRoot } from "./repos";

export async function confirm(message: string, destructive = false): Promise<boolean> {
  const yes = vscode.l10n.t("Confirm");
  const no = vscode.l10n.t("Cancel");
  const fn = destructive ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  const pick = await fn(message, { modal: true }, yes, no);
  return pick === yes;
}

export async function reportAndReload(
  webview: Pick<vscode.Webview, "postMessage">,
  task: () => Promise<void>,
): Promise<void> {
  const root = await getActiveRepoRoot();
  const pausedBefore = root ? await readPausedKind(root).catch(() => null) : null;
  try {
    await task();
    post(webview, { type: "reloadNow" });
  } catch (e: unknown) {
    const msg = errorMessage(e);
    // A merge / cherry-pick / revert / rebase that this action left stopped on a conflict is not a
    // failure to report raw: say what happened and where to go on; the reload brings up the banner.
    // Anything that was already paused before keeps git's own error (e.g. a tag name taken).
    const kind = root && !pausedBefore ? await readPausedKind(root).catch(() => null) : null;
    if (kind) {
      post(webview, { type: "reloadNow" });
      void vscode.window.showWarningMessage(
        vscode.l10n.t("The {0} stopped on conflicts. Resolve them in Source Control, then use Continue in the Gitline banner — or Abort.", OP_NAMES[kind]()),
      );
      return;
    }
    void vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", msg));
  }
}

export const OP_NAMES: Record<PausedKind, () => string> = {
  rebase: () => vscode.l10n.t("rebase"),
  merge: () => vscode.l10n.t("merge"),
  "cherry-pick": () => vscode.l10n.t("cherry-pick"),
  revert: () => vscode.l10n.t("revert"),
};

