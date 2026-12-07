import * as vscode from "vscode";
import { post } from "../protocol";
import { errorMessage } from "../../core/errors";
import { readPausedKind, runPausedStep, type PausedKind, type PausedStep } from "../../core/pausedOp";
import {
  isRebaseInProgress,
  readRebaseCommits,
  resolveRebaseBase,
  runInteractiveRebase,
  REWORD_TOO_LONG,
  type RebaseAction,
  type RebaseTodoItem,
} from "../../core/rebaseRun";
import { confirm, OP_NAMES } from "./common";
import { getActiveRepoRoot } from "./repos";

export function isPausedKind(s: unknown): s is PausedKind {
  return s === "rebase" || s === "merge" || s === "cherry-pick" || s === "revert";
}

export function isPausedStep(s: unknown): s is PausedStep {
  return s === "continue" || s === "skip" || s === "abort";
}

export function isRebaseAction(s: unknown): s is RebaseAction {
  return s === "pick" || s === "reword" || s === "drop" || s === "squash" || s === "fixup";
}

export async function sendRebaseCommits(webview: Pick<vscode.Webview, "postMessage">, base: string): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  try {
    const busy = await readPausedKind(root);
    if (busy) {
      post(webview, {
        type: "rebaseError",
        message: vscode.l10n.t("A {0} is in progress. Finish or abort it first (banner above).", OP_NAMES[busy]()),
      });
      return;
    }
    const commits = await readRebaseCommits(root, await resolveRebaseBase(root, base));
    post(webview, { type: "rebaseCommits", base, commits });
  } catch (e: unknown) {
    const msg = errorMessage(e);
    post(webview, { type: "rebaseError", message: msg });
  }
}

export async function applyRebase(
  webview: Pick<vscode.Webview, "postMessage">,
  base: string,
  items: RebaseTodoItem[],
): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  if (items.length === 0) {
    post(webview, { type: "rebaseError", message: vscode.l10n.t("Nothing to rebase.") });
    return;
  }
  const keptOrSquashed = items.filter((i) => i.action !== "drop");
  if (keptOrSquashed.length === 0 || (keptOrSquashed[0].action !== "pick" && keptOrSquashed[0].action !== "reword")) {
    post(webview, {
      type: "rebaseError",
      message: vscode.l10n.t("First non-dropped commit must be 'pick' or 'reword' (cannot squash/fixup onto nothing)."),
    });
    return;
  }
  // git refuses an empty message half-way through; say so before anything is rewritten.
  if (items.some((i) => i.action === "reword" && !(i.message ?? "").trim())) {
    post(webview, { type: "rebaseError", message: vscode.l10n.t("A reworded commit needs a message.") });
    return;
  }
  const yes = await confirm(
    vscode.l10n.t("Rewrite {0} commit(s) with interactive rebase?", String(items.length)),
    true,
  );
  if (!yes) return;
  try {
    await runInteractiveRebase(root, await resolveRebaseBase(root, base), items);
    post(webview, { type: "rebaseDone" });
    post(webview, { type: "reloadNow" });
  } catch (e: unknown) {
    const msg = errorMessage(e) === REWORD_TOO_LONG
      ? vscode.l10n.t("A reworded message is too long to apply. Shorten it, then try again.")
      : errorMessage(e);
    if (await isRebaseInProgress(root)) {
      post(webview, {
        type: "rebaseError",
        message: vscode.l10n.t("Rebase paused (likely a conflict). Resolve in the SCM view, then continue or abort.\n{0}", msg),
      });
      // The banner with the conflicted files comes with the reload.
      post(webview, { type: "reloadNow" });
    } else {
      post(webview, { type: "rebaseError", message: msg });
    }
  }
}

/** A banner step is running: a second click must not start git again (it would hit index.lock). */
let pausedStepRunning = false;

/** Continue / Skip / Abort from the banner, on the operation the banner showed. */
export async function pausedStepAndReload(webview: Pick<vscode.Webview, "postMessage">, kind: PausedKind, step: PausedStep): Promise<void> {
  if (pausedStepRunning) return;
  pausedStepRunning = true;
  try {
    await pausedStepOnce(webview, kind, step);
  } finally {
    pausedStepRunning = false;
  }
}

async function pausedStepOnce(webview: Pick<vscode.Webview, "postMessage">, kind: PausedKind, step: PausedStep): Promise<void> {
  const root = await getActiveRepoRoot();
  if (!root) return;
  const op = OP_NAMES[kind]();
  const confirmText =
    step === "abort"
      ? vscode.l10n.t("Abort the {0}? Your branch goes back to where it was before it started.", op)
      : step === "skip"
        ? vscode.l10n.t("Skip the current commit and continue the {0}?", op)
        : undefined;
  await runPausedStep(root, kind, step, (m) => void post(webview, m), {
    unresolved: (n) =>
      vscode.l10n.t("{0} file(s) still have conflicts. Resolve them and stage them (+) in Source Control, then continue.", String(n)),
    stillPaused: vscode.l10n.t("Still paused — there are unresolved conflicts. Resolve them in the SCM view, then continue again."),
  }, { confirm: confirmText ? () => confirm(confirmText, step === "abort") : undefined });
}

