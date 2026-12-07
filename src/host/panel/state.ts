import type * as vscode from "vscode";

/** What the panel's modules share: one object, so they all read and write the same fields. */
export const panel: {
  view: vscode.WebviewView | undefined;
  context: vscode.ExtensionContext | undefined;
  /**
   * The selection the latest graph reply showed — what "Save Current View as Default" stores. Null
   * until the panel has loaded once. A branch that no longer exists is not in it (the view fell back).
   */
  shownRevs: string[] | null;
  /** The repository of the graph currently on screen (set with each graph reply). */
  shownRoot: string | null;
} = { view: undefined, context: undefined, shownRevs: null, shownRoot: null };

export const SELECTED_REPO_KEY = "gitline.selectedRepo";
export const FILE_VIEW_KEY = "gitline.fileView";
