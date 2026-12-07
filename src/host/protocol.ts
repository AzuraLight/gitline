import type * as vscode from "vscode";
import type {
  GitBranchTreePayload,
  GitCommitFile,
  GitCommitRow,
  GitStashEntry,
  GitSyncState,
  GitWorkingState,
} from "../core/types";
import type { PausedOp, PausedStepMessage } from "../core/pausedOp";
import type { RebaseRowPreview } from "../core/rebaseRun";
import type { WorkFiles } from "../core/workTree";
import type { DisplayPrefs } from "./commitGraphView";
import type { RepoItem } from "./panel/repos";

/** One graph reply: what sendGraphPayload (panel/graph.ts) sends. */
export type GraphPayload = {
  requestId?: number;
  session?: string;
  repoRoot: string;
  repos: string[];
  repoItems: RepoItem[];
  selectedRepo: string;
  branch: string;
  viewRev: string;
  viewRefs: string[];
  requestedRevs: string[];
  revMissing: string;
  dropSelection: boolean;
  revMissingIsList: boolean;
  paused: PausedOp | null;
  onHeadKnown: boolean;
  sync: GitSyncState;
  pathFilter: string;
  query: string;
  branchTree: GitBranchTreePayload;
  commits: GitCommitRow[];
  working: GitWorkingState;
  stashes: GitStashEntry[];
};

/** Every message the extension sends to the panel webview (media/webview reads them by `type`). */
export type HostMessage =
  | PausedStepMessage
  | { type: "workSettled" }
  | { type: "displayPrefs"; display: DisplayPrefs }
  | { type: "applyView"; revs: string[] }
  | { type: "setPathFilter"; path: string }
  | { type: "revealCommit"; hash: string }
  | { type: "repoList"; items: RepoItem[]; selectedRepo: string }
  | { type: "graphPayload"; payload: GraphPayload }
  | { type: "graphError"; code: "no-repo" | "git"; message: string; requestId?: number; session?: string }
  | { type: "commitFiles"; hash: string; files: GitCommitFile[] }
  | { type: "commitFilesError"; hash: string; message: string }
  | { type: "compareFiles"; a: string; b: string; files: GitCommitFile[] }
  | { type: "compareFilesError"; a: string; b: string; message: string }
  | { type: "stashFiles"; ref: string; files: GitCommitFile[] }
  | { type: "stashFilesError"; ref: string; message: string }
  | { type: "rebaseCommits"; base: string; commits: RebaseRowPreview[] }
  | { type: "rebaseError"; message: string }
  | { type: "rebaseDone" }
  | { type: "workFiles"; root: string; files: WorkFiles; canStashStagedOnly: boolean }
  | { type: "workError"; message: string }
  | { type: "amendMessage"; message: string; pushed: boolean }
  | { type: "workCommitted" };

/** Sends one message to the webview; the compiler checks it against HostMessage. */
export function post(webview: Pick<vscode.Webview, "postMessage">, m: HostMessage): Thenable<boolean> {
  return webview.postMessage(m);
}
