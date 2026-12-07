import * as path from "path";
import * as vscode from "vscode";
import { post } from "./protocol";
import { errorMessage } from "../core/errors";
import type { MergesMode } from "../core/gitExec";
import { isBranchActionId, isCommitActionId, isStashActionId } from "../core/gitPanelActions";
import type { RebaseTodoItem } from "../core/rebaseRun";
import { normalizeRevs } from "../core/viewSelection";
import { buildCommitGraphShellHtml } from "./commitGraphView";
import { getCommitGraphWebviewUi, getWebviewHtmlLang } from "./nls";
import { invalidateRepoScan, sameRepo } from "./repoPick";
import { handleWorkMessage, WORK_WRITE_MESSAGES, type WorkMessage } from "./workTreePanel";
import {
  copyToClipboard,
  dispatchBranchAction,
  dispatchCommitAction,
  dispatchStashAction,
  dispatchSyncOp,
  openBranchInBrowser,
  openCommitInBrowser,
  promptCreateBranch,
  promptCreateTag,
  promptRenameBranch,
} from "./panel/actions";
import { confirm } from "./panel/common";
import {
  openCommitFileDiff,
  openCommitPreview,
  openCompareFileDiff,
  openComparePatch,
  openConflictFile,
  openStashFileDiff,
  sendCommitFiles,
  sendCompareFiles,
  sendStashFiles,
} from "./panel/details";
import { sendGraphPayload } from "./panel/graph";
import { applyRebase, isPausedKind, isPausedStep, isRebaseAction, pausedStepAndReload, sendRebaseCommits } from "./panel/rebase";
import { getActiveRepoRoot, recentReposKey, selectRepoAndReload, sendRepoList } from "./panel/repos";
import {
  applyDisplayConfigChange,
  applyGraphConfigChange,
  readConfiguredOpeningRevs,
  readDisplayPrefs,
  readFileViewPref,
  rememberDefaultView,
  saveCurrentViewAsDefault,
  writeColumns,
} from "./panel/settings";
import { FILE_VIEW_KEY, panel } from "./panel/state";

/** Webview messages that change a repository: they must run where the graph on screen points. */
const WRITE_MESSAGES = new Set([
  "runSync", "commitAction", "branchAction", "stashAction", "createBranchAt", "createTagAt", "renameBranch",
  "requestRebaseCommits", "applyRebase", "pausedStep", ...WORK_WRITE_MESSAGES,
]);

/**
 * True when the repository Gitline would act on is the one the graph shows. Otherwise (the picked
 * repository was deleted, the recent list cleared, the active editor moved to another repository)
 * nothing runs: the graph reloads with the current repository and the user is told to try again.
 */
async function shownRepoIsActive(webview: vscode.Webview): Promise<boolean> {
  const active = await getActiveRepoRoot();
  if (!panel.shownRoot || !active || sameRepo(active, panel.shownRoot)) return true;
  void post(webview, { type: "reloadNow" });
  void vscode.window.showWarningMessage(
    vscode.l10n.t("The repository changed since the graph was drawn — now showing {0}. Please try again.", path.basename(active)),
  );
  return false;
}


export function registerGitlinePanelWebview(context: vscode.ExtensionContext): vscode.Disposable {
  panel.context = context;
  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(webviewView: vscode.WebviewView): void | Thenable<void> {
      panel.view = webviewView;
      const { webview } = webviewView;
      webview.options = {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")],
      };
      const ui = getCommitGraphWebviewUi();
      const htmlLang = getWebviewHtmlLang();
      webview.html = buildCommitGraphShellHtml(webview, context.extensionUri, ui, htmlLang, {
        fileView: readFileViewPref(),
        openingRevs: readConfiguredOpeningRevs(),
        display: readDisplayPrefs(),
      });

      webview.onDidReceiveMessage(
        async (msg: {
          type?: string;
          limit?: number;
          requestId?: number;
          session?: string;
          hash?: string;
          rev?: string;
          revs?: unknown;
          action?: string;
          pathFilter?: string;
          query?: string;
          path?: string;
          oldPath?: string;
          status?: string;
          branch?: string;
          /** openBranchInBrowser: `branch` is a remote-tracking name (`origin/x`). */
          remote?: boolean;
          text?: string;
          mergesMode?: string;
          a?: string;
          b?: string;
          base?: string;
          op?: string;
          root?: string;
          mode?: string;
          columns?: unknown;
          kind?: string;
          step?: string;
          items?: Array<{ sha?: string; subject?: string; action?: string; message?: string }>;
        }) => {
          // Anything that changes a repository must act on the one the graph shows.
          if (typeof msg?.type === "string" && WRITE_MESSAGES.has(msg.type) && !(await shownRepoIsActive(webview))) {
            // The Commit button waits for an answer: give it one.
            if (msg.type === "workCommit") void post(webview, { type: "workSettled" });
            return;
          }
          if (msg?.type === "setFileView" && (msg.mode === "list" || msg.mode === "tree")) {
            void panel.context?.workspaceState.update(FILE_VIEW_KEY, msg.mode);
            return;
          }
          if (msg?.type === "selectRepo" && typeof msg.root === "string") {
            void selectRepoAndReload(webview, msg.root);
            return;
          }
          // The picker opened: scan the disk again so a clone made a minute ago shows up.
          if (msg?.type === "refreshRepos") {
            void sendRepoList(webview, true);
            return;
          }
          if (msg?.type === "openRepository") {
            void vscode.commands.executeCommand("gitline.openRepository");
            return;
          }
          if (msg?.type === "clearRecentRepos") {
            // The graph may have been showing a recent repository: reload so screen and target agree.
            void panel.context?.globalState.update(recentReposKey(), []).then(async () => {
              await sendRepoList(webview, false);
              void post(webview, { type: "reloadNow" });
            });
            return;
          }
          if (
            msg?.type === "runSync" &&
            (msg.op === "pull" || msg.op === "push" || msg.op === "fetch")
          ) {
            void dispatchSyncOp(webview, msg.op);
            return;
          }
          if (typeof msg?.type === "string" && (msg.type.startsWith("work") || msg.type === "requestWorkFiles" || msg.type === "requestAmendMessage" || msg.type === "openWorkDiff")) {
            const root = await getActiveRepoRoot();
            if (root) await handleWorkMessage(root, msg as WorkMessage, (m) => void post(webview, m), confirm);
            return;
          }
          if (msg?.type === "setColumns") {
            void writeColumns(msg.columns).catch((e) => {
              void vscode.window.showErrorMessage(errorMessage(e));
              // The webview already shows the change: put it back to what the settings say.
              void post(webview, { type: "displayPrefs", display: readDisplayPrefs() });
            });
            return;
          }
          if (msg?.type === "saveViewAsDefault") {
            void saveCurrentViewAsDefault();
            return;
          }
          if (msg?.type === "requestGraph") {
            const lim = typeof msg.limit === "number" ? msg.limit : 200;
            const r = normalizeRevs(msg.revs, msg.rev);
            const pf = typeof msg.pathFilter === "string" ? msg.pathFilter : undefined;
            const q = typeof msg.query === "string" ? msg.query : undefined;
            const mm: MergesMode | undefined =
              msg.mergesMode === "hide" || msg.mergesMode === "only" || msg.mergesMode === "all"
                ? msg.mergesMode
                : undefined;
            const reqId = typeof msg.requestId === "number" ? msg.requestId : undefined;
            const session = typeof msg.session === "string" ? msg.session : undefined;
            void sendGraphPayload(webview, lim, r, pf, q, mm, reqId, session);
            return;
          }
          if (msg?.type === "requestCompareFiles" && typeof msg.a === "string" && typeof msg.b === "string") {
            void sendCompareFiles(webview, msg.a, msg.b);
            return;
          }
          if (msg?.type === "openComparePatch" && typeof msg.a === "string" && typeof msg.b === "string") {
            void openComparePatch(msg.a, msg.b);
            return;
          }
          if (
            msg?.type === "openCompareFileDiff" &&
            typeof msg.a === "string" &&
            typeof msg.b === "string" &&
            typeof msg.path === "string" &&
            typeof msg.status === "string"
          ) {
            void openCompareFileDiff(msg.a, msg.b, msg.path, msg.status, msg.oldPath);
            return;
          }
          if (msg?.type === "requestCommitFiles" && typeof msg.hash === "string") {
            void sendCommitFiles(webview, msg.hash);
            return;
          }
          if (msg?.type === "requestStashFiles" && typeof msg.hash === "string") {
            void sendStashFiles(webview, msg.hash);
            return;
          }
          if (
            msg?.type === "openStashFileDiff" &&
            typeof msg.hash === "string" &&
            typeof msg.path === "string"
          ) {
            void openStashFileDiff(msg.hash, msg.path, msg.oldPath);
            return;
          }
          if (msg?.type === "focusScm") {
            void vscode.commands.executeCommand("workbench.view.scm");
            return;
          }
          if (
            msg?.type === "openFileDiff" &&
            typeof msg.hash === "string" &&
            typeof msg.path === "string" &&
            typeof msg.status === "string"
          ) {
            void openCommitFileDiff(msg.hash, msg.path, msg.status, msg.oldPath);
            return;
          }
          if (msg?.type === "openCommitPatch" && typeof msg.hash === "string") {
            void openCommitPreview(msg.hash);
            return;
          }
          if (
            msg?.type === "commitAction" &&
            typeof msg.hash === "string" &&
            typeof msg.action === "string" &&
            isCommitActionId(msg.action)
          ) {
            void dispatchCommitAction(webview, msg.action, msg.hash);
            return;
          }
          if (
            msg?.type === "branchAction" &&
            typeof msg.branch === "string" &&
            typeof msg.action === "string" &&
            isBranchActionId(msg.action)
          ) {
            void dispatchBranchAction(webview, msg.action, msg.branch);
            return;
          }
          if (
            msg?.type === "stashAction" &&
            typeof msg.hash === "string" &&
            typeof msg.action === "string" &&
            isStashActionId(msg.action)
          ) {
            void dispatchStashAction(webview, msg.action, msg.hash);
            return;
          }
          if (msg?.type === "createBranchAt" && typeof msg.hash === "string") {
            void promptCreateBranch(webview, msg.hash);
            return;
          }
          if (msg?.type === "createTagAt" && typeof msg.hash === "string") {
            void promptCreateTag(webview, msg.hash);
            return;
          }
          if (msg?.type === "renameBranch" && typeof msg.branch === "string") {
            void promptRenameBranch(webview, msg.branch);
            return;
          }
          if (msg?.type === "openCommitInBrowser" && typeof msg.hash === "string") {
            openCommitInBrowser(msg.hash).catch((e: unknown) =>
              vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", errorMessage(e))));
            return;
          }
          if (msg?.type === "openBranchInBrowser" && typeof msg.branch === "string") {
            openBranchInBrowser(msg.branch, msg.remote === true).catch((e: unknown) =>
              vscode.window.showErrorMessage(vscode.l10n.t("Gitline: {0}", errorMessage(e))));
            return;
          }
          if (msg?.type === "copyText" && typeof msg.text === "string") {
            void copyToClipboard(msg.text);
            return;
          }
          if (msg?.type === "requestRebaseCommits" && typeof msg.base === "string") {
            void sendRebaseCommits(webview, msg.base);
            return;
          }
          if (
            msg?.type === "applyRebase" &&
            typeof msg.base === "string" &&
            Array.isArray(msg.items)
          ) {
            const items: RebaseTodoItem[] = [];
            for (const raw of msg.items) {
              if (
                raw &&
                typeof raw.sha === "string" &&
                /^[0-9a-f]{7,64}$/i.test(raw.sha) &&
                typeof raw.subject === "string" &&
                isRebaseAction(raw.action)
              ) {
                const message = raw.action === "reword" && typeof raw.message === "string" ? raw.message : undefined;
                items.push({ sha: raw.sha, subject: raw.subject, action: raw.action, message });
              }
            }
            void applyRebase(webview, msg.base, items);
            return;
          }
          if (msg?.type === "pausedStep" && isPausedKind(msg.kind) && isPausedStep(msg.step)) {
            void pausedStepAndReload(webview, msg.kind, msg.step);
            return;
          }
          if (msg?.type === "openConflict" && typeof msg.path === "string") {
            void openConflictFile(msg.path);
            return;
          }
        },
      );

      // Auto-reload when refs change on disk (commit/checkout/merge/reset/fetch).
      const refsWatcher = vscode.workspace.createFileSystemWatcher(
        "**/.git/{HEAD,refs/**,packed-refs,FETCH_HEAD,index}",
      );
      let reloadTimer: ReturnType<typeof setTimeout> | undefined;
      const scheduleReload = (): void => {
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          if (panel.view === webviewView) {
            post(webview, { type: "reloadNow" });
          }
        }, 250);
      };
      refsWatcher.onDidChange(scheduleReload);
      refsWatcher.onDidCreate(scheduleReload);
      refsWatcher.onDidDelete(scheduleReload);

      webviewView.onDidDispose(() => {
        refsWatcher.dispose();
        if (reloadTimer) clearTimeout(reloadTimer);
        if (panel.view === webviewView) {
          panel.view = undefined;
        }
      });
    },
  };
  rememberDefaultView();
  return vscode.Disposable.from(
    vscode.window.registerWebviewViewProvider("gitline.panel", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.onDidChangeConfiguration(applyGraphConfigChange),
    vscode.workspace.onDidChangeConfiguration(applyDisplayConfigChange),
    vscode.workspace.onDidChangeConfiguration((ev) => {
      if (ev.affectsConfiguration("gitline.repositories")) invalidateRepoScan();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => invalidateRepoScan()),
  );
}

