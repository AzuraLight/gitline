import * as vscode from "vscode";
import { post } from "../protocol";
import type { DisplayPrefs } from "../commitGraphView";
import { defaultViewForRevs, revsForDefaultView } from "../../core/viewSelection";
import { FILE_VIEW_KEY, panel } from "./state";

export function readFileViewPref(): "list" | "tree" {
  return panel.context?.workspaceState.get<string>(FILE_VIEW_KEY) === "tree" ? "tree" : "list";
}

const GRAPH_CONFIG = "gitline.graph";

function configuredDefaultRevs(): string[] {
  const config = vscode.workspace.getConfiguration(GRAPH_CONFIG);
  return revsForDefaultView(config.get("defaultView"), config.get("defaultBranches"));
}

/** Display settings (columns, dates, details location, tint) as the webview reads them. */
export function readDisplayPrefs(): DisplayPrefs {
  const c = vscode.workspace.getConfiguration(GRAPH_CONFIG);
  return {
    columns: c.get("columns"),
    dateFormat: c.get("dateFormat"),
    detailsLocation: c.get("detailsLocation"),
    highlightCurrentBranch: c.get("highlightCurrentBranch"),
    messageAlignment: c.get("messageAlignment"),
  };
}

const DISPLAY_KEYS = ["columns", "dateFormat", "detailsLocation", "highlightCurrentBranch", "messageAlignment"];

/** Display settings changed: the open panel restyles at once, without reading git again. */
export function applyDisplayConfigChange(ev: vscode.ConfigurationChangeEvent): void {
  if (!panel.view || !DISPLAY_KEYS.some((k) => ev.affectsConfiguration(`${GRAPH_CONFIG}.${k}`))) return;
  void post(panel.view.webview, { type: "displayPrefs", display: readDisplayPrefs() });
}

/**
 * The column menu in the graph header writes `gitline.graph.columns` where it is set now (workspace
 * when the workspace has a value, otherwise user settings), so the change is not shadowed.
 */
export async function writeColumns(value: unknown): Promise<void> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const v = value as Record<string, unknown>;
  const columns = { author: v.author !== false, date: v.date !== false, sha: v.sha !== false };
  const allShown = columns.author && columns.date && columns.sha;
  const config = vscode.workspace.getConfiguration(GRAPH_CONFIG);
  const inspected = config.inspect("columns");
  const target = inspected?.workspaceValue !== undefined
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
  // Everything shown again is the default: remove the entry instead of writing it out.
  await config.update("columns", allShown && target === vscode.ConfigurationTarget.Global ? undefined : columns, target);
}

/** The default view in effect when the settings were last looked at; a change must differ from it. */
let lastDefaultKey = "";
/** True while our own save writes the settings, so its intermediate states are not applied. */
let savingDefault = false;

/**
 * The selection a newly created panel opens with, or null to keep what the webview restored from
 * its own state. Only a `defaultView` the user actually set (at any level) overrides it, so people
 * who never touch the setting keep the old behaviour: the last view comes back after a restart.
 */
export function readConfiguredOpeningRevs(): string[] | null {
  const config = vscode.workspace.getConfiguration(GRAPH_CONFIG);
  const inspected = config.inspect<string>("defaultView");
  const set =
    inspected?.globalValue !== undefined ||
    inspected?.workspaceValue !== undefined ||
    inspected?.workspaceFolderValue !== undefined;
  if (!set) return null;
  return configuredDefaultRevs();
}

/** Writes the panel's current view as the default: workspace settings when a folder is open. */
export async function saveCurrentViewAsDefault(): Promise<void> {
  if (panel.shownRevs === null) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t("Open the Gitline panel and pick a view first, then save it as the default."),
    );
    return;
  }
  const saved = panel.shownRevs;
  const { view, branches } = defaultViewForRevs(saved);
  const config = vscode.workspace.getConfiguration(GRAPH_CONFIG);
  const target = vscode.workspace.workspaceFolders?.length
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
  // Two writes: the change listener must not apply the half-written state in between. The branch
  // list goes first and is left in place for "current" / "all", so switching back to "selected"
  // later still has the user's list.
  savingDefault = true;
  try {
    if (branches) await config.update("defaultBranches", branches, target);
    await config.update("defaultView", view, target);
  } finally {
    savingDefault = false;
    lastDefaultKey = JSON.stringify(configuredDefaultRevs());
  }
  // A higher-precedence value (e.g. workspace settings when saving to user settings) wins over
  // what was written; say so instead of claiming success.
  if (JSON.stringify(configuredDefaultRevs()) !== JSON.stringify(saved)) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t("Saved, but another gitline.graph setting overrides it. Check your workspace settings."),
    );
    return;
  }
  const where =
    target === vscode.ConfigurationTarget.Workspace
      ? vscode.l10n.t("workspace settings")
      : vscode.l10n.t("user settings");
  const what =
    view === "current"
      ? vscode.l10n.t("the current branch")
      : view === "all"
        ? vscode.l10n.t("all branches")
        : branches!.join(", ");
  void vscode.window.showInformationMessage(
    vscode.l10n.t("Gitline will open with {0} ({1}).", what, where),
  );
}

/**
 * Settings changed while the panel is open: switch to the new default view — but only when the
 * default in effect really changed (an edit hidden by a higher-precedence value changes nothing),
 * not while our own save is half-written, and not when it is already on screen.
 */
export function applyGraphConfigChange(ev: vscode.ConfigurationChangeEvent): void {
  if (!ev.affectsConfiguration(GRAPH_CONFIG) || savingDefault) return;
  const revs = configuredDefaultRevs();
  const key = JSON.stringify(revs);
  if (key === lastDefaultKey) return;
  lastDefaultKey = key;
  if (!panel.view || key === JSON.stringify(panel.shownRevs)) return;
  void post(panel.view.webview, { type: "applyView", revs });
}

/** The panel registers: the default view in effect now is the one a settings change must differ from. */
export function rememberDefaultView(): void {
  lastDefaultKey = JSON.stringify(configuredDefaultRevs());
}
