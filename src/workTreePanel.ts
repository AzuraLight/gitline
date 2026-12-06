import * as path from "path";
import * as vscode from "vscode";
import { generateCommitMessage, readCommitMessageSettings } from "./aiCommitMessage";
import { AiMessageError } from "./commitMessageError";
import { commitFileUri } from "./commitShowProvider";
import { errorMessage } from "./errors";
import { firstChangedLineInWorkTree } from "./gitExec";
import {
  addToGitignore,
  canStashStagedOnly,
  cleanUntracked,
  commit,
  discardAllTracked,
  discardFile,
  EMPTY_MESSAGE,
  headIsPushed,
  lastCommitMessage,
  NO_COMMIT_YET,
  NOTHING_TO_STASH,
  pathInHead,
  planDiscard,
  readWorkingFiles,
  stageAll,
  stagePaths,
  stashPush,
  unstagePaths,
  untrackedToClean,
  type DiscardPlan,
  type WorkGroup,
} from "./workTree";

/**
 * The panel side of the "Working changes" view (1.9.0): turns webview messages into the git
 * operations in workTree.ts, with the confirmations and messages around them. Every write ends with
 * `workFiles` (the webview redraws the lists) and `reloadNow` (the graph, counts, stashes). Writes
 * run one at a time: a second click waits for the first instead of hitting git's index.lock.
 */

export const WORK_WRITE_MESSAGES = [
  "workStage", "workUnstage", "workStageAll", "workUnstageAll", "workCommit",
  "workStash", "workDiscardAll", "workClean", "workDiscardFile", "workDiscardFiles",
  "workAddToGitignore",
] as const;

/** The AI message request: not a write, so it does not queue behind one (see handleWorkMessage). */
export const WORK_AI_MESSAGE = "workGenerateMessage";

export type WorkMessage = {
  type?: string;
  paths?: unknown;
  path?: unknown;
  group?: unknown;
  message?: unknown;
  amend?: unknown;
  items?: unknown;
  /** Adds to .gitignore: the row is a folder, so the pattern ends with a slash. */
  folder?: unknown;
  /** A rename's committed side lives at the old path. */
  oldPath?: unknown;
};

type Post = (m: unknown) => void;
type Confirm = (message: string, destructive?: boolean) => Promise<boolean>;

const GROUPS: WorkGroup[] = ["staged", "unstaged", "untracked", "conflicted"];
const isGroup = (g: unknown): g is WorkGroup => typeof g === "string" && (GROUPS as string[]).includes(g);

/** Paths from the webview that git currently lists in `group` (or any group) — nothing else is touched. */
async function knownPaths(root: string, raw: unknown, group?: WorkGroup): Promise<string[]> {
  if (!Array.isArray(raw)) return [];
  const files = await readWorkingFiles(root);
  const listed = new Set((group ? files[group] : GROUPS.flatMap((g) => files[g])).map((f) => f.path));
  return raw.filter((p): p is string => typeof p === "string" && listed.has(p));
}

export async function sendWorkFiles(root: string, post: Post): Promise<void> {
  try {
    const [files, stagedOnly] = await Promise.all([readWorkingFiles(root), canStashStagedOnly(root)]);
    // The root lets the webview drop a list that arrives after it switched repositories.
    post({ type: "workFiles", root, files, canStashStagedOnly: stagedOnly });
  } catch (e: unknown) {
    post({ type: "workError", message: errorMessage(e) });
  }
}

async function afterWrite(root: string, post: Post): Promise<void> {
  await sendWorkFiles(root, post);
  post({ type: "reloadNow" });
}

let queue: Promise<unknown> = Promise.resolve();

/** Handles one working-tree message; false when it is not one. Writes are queued (see above). */
export async function handleWorkMessage(root: string, msg: WorkMessage, post: Post, confirm: Confirm): Promise<boolean> {
  const isWrite = (WORK_WRITE_MESSAGES as readonly string[]).includes(msg.type ?? "");
  if (!isWrite) return handleWorkMessageNow(root, msg, post, confirm);
  const run = queue.then(() => handleWorkMessageNow(root, msg, post, confirm));
  queue = run.catch(() => undefined);
  return run;
}

async function handleWorkMessageNow(root: string, msg: WorkMessage, post: Post, confirm: Confirm): Promise<boolean> {
  const fail = (e: unknown) => post({ type: "workError", message: friendly(errorMessage(e)) });
  switch (msg.type) {
    case "requestWorkFiles":
      await sendWorkFiles(root, post);
      return true;
    case "requestAmendMessage": {
      const [message, pushed] = await Promise.all([lastCommitMessage(root), headIsPushed(root)]);
      post({ type: "amendMessage", message, pushed });
      return true;
    }
    case "workStage":
    case "workUnstage": {
      try {
        const paths = await knownPaths(root, msg.paths);
        if (msg.type === "workStage") await stagePaths(root, paths);
        else await unstagePaths(root, paths);
      } catch (e: unknown) {
        fail(e);
      }
      await afterWrite(root, post);
      return true;
    }
    case "workStageAll":
      try {
        await stageAll(root);
      } catch (e: unknown) {
        fail(e);
      }
      await afterWrite(root, post);
      return true;
    case "workUnstageAll":
      try {
        await unstagePaths(root, (await readWorkingFiles(root)).staged.map((f) => f.path));
      } catch (e: unknown) {
        fail(e);
      }
      await afterWrite(root, post);
      return true;
    case "workCommit":
      try {
        await commitFromPanel(root, msg, post, confirm);
      } finally {
        // Also after a "no" in a confirmation: the webview unlocks its Commit button on this.
        post({ type: "workSettled" });
      }
      return true;
    case "workStash":
      await stashFromPanel(root, post);
      return true;
    case WORK_AI_MESSAGE:
      await generateMessageForPanel(root, post);
      return true;
    case "workDiscardAll":
      await discardAllFromPanel(root, post, confirm);
      return true;
    case "workClean":
      await cleanFromPanel(root, post, confirm);
      return true;
    case "workDiscardFile":
      await discardFileFromPanel(root, msg, post, confirm);
      return true;
    case "workDiscardFiles":
      await discardFilesFromPanel(root, msg, post, confirm);
      return true;
    case "openWorkDiff":
      await openWorkDiff(root, msg);
      return true;
    case "openWorkFile":
      await openWorkFile(root, msg);
      return true;
    case "openWorkFileHead":
      await openWorkFileHead(root, msg, post);
      return true;
    case "revealWorkFile":
      await revealWorkFile(root, msg);
      return true;
    case "revealWorkFileInExplorer":
      await revealWorkFileInExplorer(root, msg);
      return true;
    case "copyWorkPath":
      await copyWorkPath(root, msg);
      return true;
    case "workAddToGitignore":
      await addToGitignoreFromPanel(root, msg, post);
      return true;
    default:
      return false;
  }
}

function friendly(raw: string): string {
  if (raw.includes(EMPTY_MESSAGE)) return vscode.l10n.t("Write a commit message first.");
  if (raw.includes(NO_COMMIT_YET)) return vscode.l10n.t("There is no commit yet to go back to.");
  if (raw.includes(NOTHING_TO_STASH)) return vscode.l10n.t("Nothing was stashed: the chosen changes are empty.");
  return raw;
}

/** The running AI request, so a second click replaces the first instead of asking twice. */
let messageRequest: vscode.CancellationTokenSource | null = null;

/**
 * "Generate commit message": the model reads the change and answers with a message, which the pane
 * puts in its box for the user to edit before committing. Nothing is committed here. A request that
 * is still running when a newer one starts (the pane was reopened on another repository) is
 * cancelled: its answer would be about a change that is no longer on screen.
 */
async function generateMessageForPanel(root: string, post: Post): Promise<void> {
  messageRequest?.cancel();
  const source = new vscode.CancellationTokenSource();
  messageRequest = source;
  const done = () => {
    if (messageRequest === source) messageRequest = null;
    source.dispose();
  };
  try {
    const message = await generateCommitMessage(root, readCommitMessageSettings(), source.token);
    if (source.token.isCancellationRequested) return;
    // The root lets the webview drop an answer that arrives after it switched repositories.
    post({ type: "workGeneratedMessage", root, message });
  } catch (e: unknown) {
    if (source.token.isCancellationRequested) return;
    post({ type: "workMessageError", root, message: hintForAiError(e) });
  } finally {
    done();
  }
}

/** The AI errors the user can resolve (no model, no consent, nothing to describe) become hints. */
function hintForAiError(e: unknown): string {
  if (!(e instanceof AiMessageError)) return errorMessage(e);
  switch (e.code) {
    case "no-api":
      return vscode.l10n.t("Generating a commit message needs VS Code 1.90 or newer with the language model API (e.g. GitHub Copilot).");
    case "no-models": {
      const label = modelLabel();
      return e.detail
        ? vscode.l10n.t("No AI model for {0} — available: {1}. Sign in to a chat model provider (Copilot) or pick another provider / model in gitline.commitMessage.", label, e.detail)
        : vscode.l10n.t("No AI model for {0} — install or sign in to a chat model provider (Copilot), or pick another provider / model in gitline.commitMessage.", label);
    }
    case "no-changes":
      return vscode.l10n.t("There are no changes to describe yet.");
    case "empty-answer":
      return vscode.l10n.t("The AI model returned nothing usable. Try again, or another model.");
    case "refused":
      return e.detail || vscode.l10n.t("The AI model refused the request.");
  }
}

function modelLabel(): string {
  const s = readCommitMessageSettings();
  return `${s.provider}/${s.model}`;
}

async function commitFromPanel(root: string, msg: WorkMessage, post: Post, confirm: Confirm): Promise<void> {
  const message = typeof msg.message === "string" ? msg.message : "";
  const amend = msg.amend === true;
  if (!message.trim()) {
    post({ type: "workError", message: friendly(EMPTY_MESSAGE) });
    return;
  }
  try {
    const files = await readWorkingFiles(root);
    if (files.conflicted.length) {
      post({ type: "workError", message: vscode.l10n.t("Resolve the conflicted files first.") });
      return;
    }
    if (!files.staged.length && !amend) {
      const changes = files.unstaged.length + files.untracked.length;
      if (!changes) {
        post({ type: "workError", message: vscode.l10n.t("There are no changes to commit.") });
        return;
      }
      // As VS Code's own commit does: nothing staged → offer to commit everything.
      if (!(await confirm(vscode.l10n.t("Nothing is staged. Stage all {0} changes and commit them?", String(changes))))) return;
      await stageAll(root);
    }
    if (amend && (await headIsPushed(root))) {
      const ok = await confirm(
        vscode.l10n.t("The last commit is already pushed. Amending it rewrites it, so the next push needs Force push (with lease). Amend anyway?"),
        true,
      );
      if (!ok) return;
    }
    await commit(root, message, { amend });
    post({ type: "workCommitted" });
  } catch (e: unknown) {
    post({ type: "workError", message: friendly(errorMessage(e)) });
  }
  await afterWrite(root, post);
}

async function stashFromPanel(root: string, post: Post): Promise<void> {
  const files = await readWorkingFiles(root);
  if (!files.staged.length && !files.unstaged.length && !files.untracked.length) {
    post({ type: "workError", message: vscode.l10n.t("There are no changes to stash.") });
    return;
  }
  const message = await vscode.window.showInputBox({
    prompt: vscode.l10n.t("Stash message (optional)"),
    placeHolder: vscode.l10n.t("e.g. half-done login form"),
  });
  if (message === undefined) return;
  type Pick = vscode.QuickPickItem & { opts: { includeUntracked?: boolean; stagedOnly?: boolean } };
  const tracked = files.staged.length + files.unstaged.length > 0;
  const picks: Pick[] = [
    { label: vscode.l10n.t("All changes, with untracked files"), opts: { includeUntracked: true } },
  ];
  // Only offered when there is something for it to stash.
  if (tracked && files.untracked.length) {
    picks.push({ label: vscode.l10n.t("Changes to tracked files only"), description: vscode.l10n.t("untracked files stay"), opts: { includeUntracked: false } });
  }
  if (files.staged.length && (await canStashStagedOnly(root))) {
    picks.push({ label: vscode.l10n.t("Staged changes only"), description: vscode.l10n.t("the rest stays"), opts: { stagedOnly: true } });
  }
  const pick = await vscode.window.showQuickPick(picks, { placeHolder: vscode.l10n.t("What to stash") });
  if (!pick) return;
  try {
    await stashPush(root, { message, ...pick.opts });
  } catch (e: unknown) {
    post({ type: "workError", message: friendly(errorMessage(e)) });
  }
  await afterWrite(root, post);
}

async function discardAllFromPanel(root: string, post: Post, confirm: Confirm): Promise<void> {
  const files = await readWorkingFiles(root);
  const n = new Set([...files.staged, ...files.unstaged, ...files.conflicted].map((f) => f.path)).size;
  if (!n) {
    post({ type: "workError", message: vscode.l10n.t("There are no changes to tracked files to discard.") });
    return;
  }
  const ok = await confirm(
    vscode.l10n.t("Discard all changes to {0} tracked file(s), staged or not? This cannot be undone. Untracked files are kept.", String(n)),
    true,
  );
  if (!ok) return;
  try {
    await discardAllTracked(root);
  } catch (e: unknown) {
    post({ type: "workError", message: friendly(errorMessage(e)) });
  }
  await afterWrite(root, post);
}

async function cleanFromPanel(root: string, post: Post, confirm: Confirm): Promise<void> {
  const list = await untrackedToClean(root);
  if (!list.length) {
    post({ type: "workError", message: vscode.l10n.t("There are no untracked files to delete.") });
    return;
  }
  const shown = list.slice(0, 8).join("\n") + (list.length > 8 ? `\n… +${list.length - 8}` : "");
  const ok = await confirm(
    vscode.l10n.t("Delete {0} untracked file(s) and folder(s)? This cannot be undone. Ignored files are kept.\n\n{1}", String(list.length), shown),
    true,
  );
  if (!ok) return;
  try {
    await cleanUntracked(root);
  } catch (e: unknown) {
    post({ type: "workError", message: friendly(errorMessage(e)) });
  }
  await afterWrite(root, post);
}

async function discardFileFromPanel(root: string, msg: WorkMessage, post: Post, confirm: Confirm): Promise<void> {
  if (!isGroup(msg.group) || msg.group === "conflicted") return;
  const file = typeof msg.path === "string" ? msg.path : "";
  const plan = file ? await planDiscard(root, file, msg.group) : null;
  if (!plan) {
    await afterWrite(root, post); // the list was stale: show the current one
    return;
  }
  const text =
    plan.kind === "deleteUntracked"
      ? vscode.l10n.t("Delete the untracked file {0}? This cannot be undone.", file)
      : plan.kind === "deleteNew"
        ? vscode.l10n.t("{0} is a new file that is in no commit. Delete it? Its content cannot be recovered.", file)
        : plan.kind === "renameBack"
          ? vscode.l10n.t("Undo the rename {0} → {1}? {0} comes back as in the last commit and {1} is deleted, with its changes. This cannot be undone.", plan.orig, file)
          : msg.group === "staged"
            ? vscode.l10n.t("Discard all changes to {0}, staged and not, back to the last commit? This cannot be undone.", file)
            : vscode.l10n.t("Discard the unstaged changes to {0}? This cannot be undone.", file);
  if (!(await confirm(text, true))) return;
  try {
    await discardFile(root, file, msg.group);
  } catch (e: unknown) {
    post({ type: "workError", message: friendly(errorMessage(e)) });
  }
  await afterWrite(root, post);
}

/**
 * Discard a whole folder from the pane: each file with the group git lists it in (a folder in
 * "Changes" holds modified and untracked files, and the two discard differently). One confirmation
 * for the lot, then one git call per file — the paths come from the webview, so only what git
 * still lists here is touched, and a stale entry is skipped rather than guessed at.
 */
async function discardFilesFromPanel(root: string, msg: WorkMessage, post: Post, confirm: Confirm): Promise<void> {
  const raw = Array.isArray(msg.items) ? msg.items : [];
  const wanted: { path: string; group: WorkGroup }[] = [];
  for (const item of raw) {
    const it = item as { path?: unknown; group?: unknown };
    if (typeof it?.path === "string" && isGroup(it.group) && it.group !== "conflicted") {
      wanted.push({ path: it.path, group: it.group });
    }
  }
  const files = await readWorkingFiles(root);
  const plans: { path: string; group: WorkGroup; plan: DiscardPlan }[] = [];
  for (const w of wanted) {
    if (!files[w.group].some((f) => f.path === w.path)) continue;
    const plan = await planDiscard(root, w.path, w.group);
    if (plan) plans.push({ path: w.path, group: w.group, plan });
  }
  if (!plans.length) {
    await afterWrite(root, post); // nothing of it is left: show the current list
    return;
  }
  const shown = plans.slice(0, 8).map((p) => p.path).join("\n") + (plans.length > 8 ? `\n… +${plans.length - 8}` : "");
  const text = vscode.l10n.t(
    "Discard changes to {0} file(s)? This cannot be undone. Untracked and new files among them are deleted.\n\n{1}",
    String(plans.length),
    shown,
  );
  if (!(await confirm(text, true))) return;
  for (const p of plans) {
    try {
      await discardFile(root, p.path, p.group);
    } catch (e: unknown) {
      post({ type: "workError", message: friendly(errorMessage(e)) });
      break;
    }
  }
  await afterWrite(root, post);
}

type GitApi = { toGitUri(uri: vscode.Uri, ref: string): vscode.Uri };

/** The built-in Git extension's API when it is there: its URIs let VS Code stage selected lines from the diff. */
function gitApi(): GitApi | null {
  const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitApi }>("vscode.git");
  try {
    return ext?.isActive ? ext.exports.getAPI(1) : null;
  } catch {
    return null;
  }
}

/**
 * A changed file's diff: staged → HEAD vs index; unstaged → index vs the working file (where VS
 * Code offers "Stage Selected Ranges"); untracked → the file itself. With the built-in Git
 * extension the sides are its git: URIs; without it, Gitline's own read-only views.
 */
async function openWorkDiff(root: string, msg: WorkMessage): Promise<void> {
  if (!isGroup(msg.group)) return;
  const [file] = await knownPaths(root, [msg.path], msg.group);
  if (!file) return;
  const abs = vscode.Uri.file(path.join(root, file));
  const title = path.basename(file);
  try {
    if (msg.group === "untracked" || msg.group === "conflicted") {
      await vscode.window.showTextDocument(abs, { preview: true });
      return;
    }
    const api = gitApi();
    const index = api ? api.toGitUri(abs, "") : commitFileUri(root, "INDEX", file);
    if (msg.group === "staged") {
      const head = api ? api.toGitUri(abs, "HEAD") : commitFileUri(root, "HEAD", file);
      await vscode.commands.executeCommand("vscode.diff", head, index, vscode.l10n.t("{0} (Index)", title), { preview: true });
    } else {
      await vscode.commands.executeCommand("vscode.diff", index, abs, vscode.l10n.t("{0} (Working Tree)", title), { preview: true });
    }
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", errorMessage(e)));
  }
}

/**
 * The file icon on a working-changes row: opens the file in the working tree — the one the diff
 * would compare against, not the diff — scrolled to its first uncommitted change. Only a path git
 * lists for this repository is opened.
 */
async function openWorkFile(root: string, msg: WorkMessage): Promise<void> {
  const [file] = await knownPaths(root, [msg.path]);
  if (!file) return;
  try {
    const abs = vscode.Uri.file(path.join(root, file));
    const doc = await vscode.workspace.openTextDocument(abs);
    const line = await firstChangedLineInWorkTree(root, file);
    const row = Math.min(Math.max(line - 1, 0), Math.max(doc.lineCount - 1, 0));
    const pos = new vscode.Position(row, 0);
    const editor = await vscode.window.showTextDocument(doc, {
      preview: true,
      selection: new vscode.Range(pos, pos),
    });
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", errorMessage(e)));
  }
}

/**
 * "Open file (HEAD)": the committed side of a changed file, as VS Code's Source Control menu has
 * it. Only a path git lists and that is in HEAD is opened — a new file has no such version.
 */
async function openWorkFileHead(root: string, msg: WorkMessage, post: Post): Promise<void> {
  const [file] = await knownPaths(root, [msg.path]);
  if (!file) return;
  // A rename's committed side is at its old path; a new file has no committed side at all.
  const old = typeof msg.oldPath === "string" && msg.oldPath ? msg.oldPath : "";
  const at = (await pathInHead(root, file)) ? file : old && (await pathInHead(root, old)) ? old : "";
  if (!at) {
    post({ type: "workError", message: vscode.l10n.t("{0} is not in the last commit — there is no committed version to open.", file) });
    return;
  }
  try {
    const doc = await vscode.workspace.openTextDocument(commitFileUri(root, "HEAD", at));
    await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true });
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", errorMessage(e)));
  }
}

/** The working copy as the Explorer sees it — a listed file, or a folder row's own folder. */
async function revealWorkFile(root: string, msg: WorkMessage): Promise<void> {
  const abs = await knownOrFolderPath(root, msg);
  if (!abs) return;
  try {
    await vscode.commands.executeCommand("revealInExplorer", abs);
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", errorMessage(e)));
  }
}

/** "Reveal in File Explorer / Finder": the OS file manager, which works without an Explorer view. */
async function revealWorkFileInExplorer(root: string, msg: WorkMessage): Promise<void> {
  const abs = await knownOrFolderPath(root, msg);
  if (!abs) return;
  try {
    await vscode.commands.executeCommand("revealFileInOS", abs);
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", errorMessage(e)));
  }
}

/**
 * The path a reveal acts on: a file git lists, or — for a folder row — that folder, as long as it
 * is inside the repository. Null when neither holds (a stale row).
 */
async function knownOrFolderPath(root: string, msg: WorkMessage): Promise<vscode.Uri | null> {
  const raw = typeof msg.path === "string" ? msg.path : "";
  if (!raw) return null;
  if (msg.folder === true) {
    if (raw.split("/").includes("..") || path.isAbsolute(raw)) return null;
    return vscode.Uri.file(path.join(root, raw));
  }
  const [file] = await knownPaths(root, [raw]);
  return file ? vscode.Uri.file(path.join(root, file)) : null;
}

/** "Copy Path": the full path on disk for a listed file or a folder row. */
async function copyWorkPath(root: string, msg: WorkMessage): Promise<void> {
  const abs = await knownOrFolderPath(root, msg);
  if (!abs) return;
  await vscode.env.clipboard.writeText(abs.fsPath);
  void vscode.window.setStatusBarMessage(vscode.l10n.t("Copied to clipboard"), 1500);
}

/**
 * "Add to .gitignore": the line goes to the nearest .gitignore above the path (the repository's
 * own when there is none), so a file under `src/` lands in `src/.gitignore` — as VS Code does.
 * The webview sends a row, which is a file, or a folder with `folder: true`; only a path inside
 * this repository is written.
 */
async function addToGitignoreFromPanel(root: string, msg: WorkMessage, post: Post): Promise<void> {
  const raw = typeof msg.path === "string" ? msg.path : "";
  if (!raw) return;
  const folder = msg.folder === true;
  const norm = raw.replace(/\\/g, "/");
  const outside = path.isAbsolute(raw) || norm.split("/").includes("..");
  // Paths outside the repository go straight to addToGitignore so they are refused with workError
  // instead of being silently dropped by knownPaths as a stale row.
  const rel = folder || outside ? norm.replace(/\/+$/, "") : (await knownPaths(root, [raw]))[0];
  if (!rel) return;
  try {
    if (path.isAbsolute(raw)) throw new Error("not inside the repository");
    const { file, pattern } = await addToGitignore(root, rel, folder);
    const shown = path.relative(root, file).split(path.sep).join("/");
    post({ type: "workNotice", message: vscode.l10n.t("Added {0} to {1}.", pattern, shown) });
  } catch (e: unknown) {
    post({ type: "workError", message: friendly(errorMessage(e)) });
  }
  await afterWrite(root, post);
}
