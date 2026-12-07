import * as path from "path";
import * as vscode from "vscode";
import { post } from "../protocol";
import { errorMessage } from "../../core/errors";
import { shouldSuggest, writeCommitGraph, type HintStore } from "../../core/commitGraphHint";
import {
  readBranchTreePayload,
  readCurrentBranchName,
  readRecentCommits,
  readOffHeadHashes,
  resolveRefSelection,
  ALL_REFS,
  type ViewRev,
  readStashes,
  readSyncState,
  readWorkingState,
  revExists,
  type MergesMode,
} from "../../core/gitExec";
import { readPausedOp } from "../../core/pausedOp";
import { repoLabel } from "../../core/repoScan";
import { classifyRevs } from "../../core/viewSelection";
import { getActiveRepoRoot, repoItems, type RepoItem } from "./repos";
import { panel } from "./state";

/** Upper bound for one graph request — the webview pages up to this in steps as you scroll. */
const MAX_GRAPH_COMMITS = 50000;
/** Most commits looked up as "not on HEAD"; beyond that, older off-HEAD commits are just not dimmed. */
// 1.10.0: was 20,000 — the VS Code repository alone has 27,000 commits off its main branch, so the
// oldest went undimmed and the current-branch tint switched off. 100,000 cost no more (0.13 s).
const OFF_HEAD_CAP = 100000;

/** Whether the panel has shown a graph yet (integration tests wait on this instead of retrying a save). */
export function hasShownGraph(): boolean {
  return panel.shownRevs !== null;
}
/** Numbers graph requests so only the newest reply updates panel.shownRevs (replies can finish out of order). */
let graphRequestSeq = 0;

async function timedLog<T>(run: () => Promise<T>, done: (ms: number) => void): Promise<T> {
  const t0 = performance.now();
  const out = await run();
  done(performance.now() - t0);
  return out;
}

const COMMIT_GRAPH_DISMISSED_KEY = "gitline.commitGraphHint.dismissed";

/**
 * After a slow first load in a repository without git's commit-graph file: offer to write it, as
 * Visual Studio does. "Don't ask again" is per repository; the setting turns it off everywhere.
 */
export async function maybeSuggestCommitGraph(webview: Pick<vscode.Webview, "postMessage">, root: string, loadMs: number): Promise<void> {
  const ctx = panel.context;
  if (!ctx) return;
  const store: HintStore = {
    dismissed: () => ctx.globalState.get<string[]>(COMMIT_GRAPH_DISMISSED_KEY) ?? [],
    dismiss: (r) => ctx.globalState.update(COMMIT_GRAPH_DISMISSED_KEY, [...new Set([...store.dismissed(), r])]),
  };
  const enabled = vscode.workspace.getConfiguration("gitline.performance").get<boolean>("suggestCommitGraph", true);
  if (!(await shouldSuggest(root, loadMs, enabled, store))) return;
  const create = vscode.l10n.t("Create Index");
  const never = vscode.l10n.t("Don't Ask Again for This Repository");
  const pick = await vscode.window.showInformationMessage(
    vscode.l10n.t(
      "Gitline: Loading the history of {0} took {1}s. Git can build its commit-graph index to make it about 10 times faster. It only adds an index file; your history is not changed.",
      path.basename(root),
      (loadMs / 1000).toFixed(1),
    ),
    create,
    never,
  );
  if (pick === never) {
    await store.dismiss(root);
    return;
  }
  if (pick !== create) return;
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Gitline: Building the commit-graph index…"), cancellable: true },
      (_p, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort());
        return writeCommitGraph(root, abort.signal);
      },
    );
  } catch (e: unknown) {
    if ((e as { name?: string })?.name === "AbortError" || /aborted/i.test(errorMessage(e))) return;
    void vscode.window.showErrorMessage(vscode.l10n.t("Gitline: Could not build the commit-graph index: {0}", errorMessage(e)));
    return;
  }
  void vscode.window.setStatusBarMessage(vscode.l10n.t("Gitline: Commit-graph index built."), 3000);
  // The panel may have been closed or reopened during the build: reload the one shown now, if any.
  if (panel.shownRoot !== root) return;
  const target = panel.view?.webview ?? webview;
  try {
    await post(target, { type: "reloadNow" });
  } catch {
    // panel gone
  }
}

export async function sendGraphPayload(
  webview: Pick<vscode.Webview, "postMessage">,
  limit: number,
  revs: string[],
  pathFilter?: string,
  query?: string,
  mergesMode?: MergesMode,
  requestId?: number,
  session?: string,
): Promise<void> {
  const seq = ++graphRequestSeq;
  const root = await getActiveRepoRoot();
  if (!root) {
    post(webview, {
      type: "graphError",
      code: "no-repo",
      message: vscode.l10n.t("Gitline: Could not find a Git repository."),
      requestId,
      session,
    });
    return;
  }
  try {
    const capped = Math.min(MAX_GRAPH_COMMITS, Math.max(1, limit));
    // If the selection no longer resolves, fall back to the default log and tell the webview so it
    // can surface a notice — rather than failing the whole view with git's "unknown revision".
    // - one clicked branch that was deleted/renamed: the stale selection is dropped (dropSelection);
    // - a list / pattern that matches nothing in *this* repo (e.g. after switching repos): the
    //   selection is kept, so switching back shows it again. In a list, entries that match nothing
    //   are skipped quietly.
    const sel = classifyRevs(revs);
    let logRev: ViewRev | undefined;
    let viewRefs: string[] = [];
    let revMissing: string | undefined;
    let dropSelection = false;
    if (sel.kind === "all") {
      logRev = ALL_REFS;
    } else if (sel.kind === "single") {
      if (await revExists(root, sel.rev)) logRev = sel.rev;
      else {
        revMissing = sel.rev;
        dropSelection = true;
      }
    } else if (sel.kind === "list") {
      const { refs, missing } = await resolveRefSelection(root, sel.revs);
      if (refs.length > 0) {
        logRev = refs;
        viewRefs = refs; // full names: the sidebar must tell branch "x" from tag "x"
      } else {
        revMissing = missing.join(", ");
      }
    }
    const pf = typeof pathFilter === "string" && pathFilter.trim().length > 0 ? pathFilter.trim() : undefined;
    const q = typeof query === "string" && query.trim().length > 0 ? query.trim() : undefined;
    const branch = await readCurrentBranchName(root);
    const [commits, offHead, branchTree, working, stashes, paused, sync, items] = await Promise.all([
      timedLog(() => readRecentCommits(root, capped, logRev, pf, q, mergesMode), (ms) => {
        // Only a plain first page tells how long the history walk takes: a search reads every
        // message whatever the index, and later pages come from the read-ahead. The time is taken
        // while the other reads run too, so a cold disk can push it over the line; then the user is
        // asked once about an index that only helps, and never where one exists.
        if (capped <= 200 && !pf && !q && seq === graphRequestSeq) void maybeSuggestCommitGraph(webview, root, ms);
      }),
      readOffHeadHashes(root, logRev, OFF_HEAD_CAP),
      readBranchTreePayload(root),
      readWorkingState(root).catch(() => ({ staged: 0, modified: 0, untracked: 0, conflicted: 0 })),
      readStashes(root).catch(() => []),
      readPausedOp(root).catch(() => null),
      readSyncState(root).catch(() => ({ upstream: null, ahead: 0, behind: 0 })),
      repoItems().catch((): RepoItem[] => [{ path: root, group: "workspace", ...repoLabel(root, []) }]),
    ]);
    if (offHead) for (const c of commits) if (offHead.has(c.hash)) c.offHead = true;
    if (seq === graphRequestSeq) {
      panel.shownRevs = dropSelection ? [] : revs;
      panel.shownRoot = root;
    }
    post(webview, {
      type: "graphPayload",
      payload: {
        // The webview's number for the request this answers: it drops a reply older than its
        // latest request (a slow page landing after a quick search would replace the results).
        requestId,
        session,
        repoRoot: root,
        repos: items.map((i) => i.path),
        repoItems: items,
        selectedRepo: root,
        branch,
        // viewRev: "", ALL_REFS or the one clicked branch; a list is described by viewRefs instead.
        viewRev: typeof logRev === "string" ? logRev : "",
        viewRefs,
        // The selection this reply answers: the webview ignores a stale reply's dropSelection.
        requestedRevs: revs,
        revMissing: revMissing ?? "",
        dropSelection,
        revMissingIsList: revMissing !== undefined && sel.kind === "list",
        // A merge / rebase / cherry-pick / revert stopped half-way: the banner and its buttons.
        paused,
        // The view shows more than HEAD's history, so "on the current branch" means something.
        // At the cap the list is cut short, so older rows missing from it may not be on HEAD: no tint.
        onHeadKnown: offHead !== undefined && offHead.size < OFF_HEAD_CAP,
        sync,
        pathFilter: pf ?? "",
        query: q ?? "",
        branchTree,
        commits,
        working,
        stashes,
      },
    });
  } catch (e: unknown) {
    const msg = errorMessage(e);
    post(webview, { type: "graphError", code: "git", message: msg, requestId, session });
  }
}

