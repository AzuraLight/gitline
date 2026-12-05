import * as vscode from "vscode";
import { errorMessage } from "./errors";
import { runGitCommand } from "./gitExec";
import {
  buildRemoteBranchUrl,
  buildRemoteCommitUrl,
  parseRemoteUrl,
  type ParsedRemote,
  type RemoteUrlOptions,
} from "./remoteUrl";

/** What "Open in browser" was asked for: a commit or a branch (local or `remote/branch`). */
export type RemoteTarget = { kind: "commit"; hash: string } | { kind: "branch"; branch: string };

type Remote = { name: string; url: string; parsed: ParsedRemote };

function asStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === "string") out[key] = val;
  }
  return out;
}

/** `gitline.remote` settings as the URL builder reads them. */
export function readRemoteUrlOptions(): RemoteUrlOptions {
  const config = vscode.workspace.getConfiguration("gitline.remote");
  return {
    hostProviders: asStringRecord(config.get("hostProviders")),
    commitUrlTemplates: asStringRecord(config.get("commitUrlTemplates")),
    branchUrlTemplates: asStringRecord(config.get("branchUrlTemplates")),
  };
}

/** Every configured remote, in `git remote` order. */
export async function readGitRemotes(cwd: string): Promise<{ name: string; url: string }[]> {
  let config = "";
  try {
    config = await runGitCommand(cwd, ["config", "--get-regexp", "^remote\\..*\\.url$"]);
  } catch {
    return [];
  }
  const urls = new Map<string, string>();
  for (const line of config.split(/\r?\n/)) {
    const match = /^remote\.(.+)\.url\s+(.+)$/.exec(line.trim());
    if (match) urls.set(match[1], match[2].trim());
  }
  if (!urls.size) return [];
  let order: string[] = [];
  try {
    order = (await runGitCommand(cwd, ["remote"])).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch {
    order = [...urls.keys()];
  }
  return order.filter((name) => urls.has(name)).map((name) => ({ name, url: urls.get(name)! }));
}

/** Remote of a local branch's configured upstream, or null when unset (or a local-only upstream). */
async function upstreamRemote(cwd: string, branch: string): Promise<string | null> {
  try {
    const remote = (await runGitCommand(cwd, ["config", "--get", `branch.${branch}.remote`])).trim();
    return remote && remote !== "." ? remote : null;
  } catch {
    return null;
  }
}

async function hasRemoteBranch(cwd: string, remote: string, branch: string): Promise<boolean> {
  try {
    await runGitCommand(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

async function commitIsOnRemote(cwd: string, hash: string): Promise<boolean> {
  try {
    const out = await runGitCommand(cwd, ["branch", "-r", "--contains", hash]);
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

async function chooseRemote(remotes: Remote[], preferred?: string | null): Promise<Remote | null> {
  if (preferred) {
    const hit = remotes.find((r) => r.name === preferred);
    if (hit) return hit;
  }
  if (remotes.length === 1) return remotes[0];
  const picked = await vscode.window.showQuickPick(
    remotes.map((remote) => ({ label: remote.name, description: remote.parsed.baseUrl, remote })),
    { placeHolder: vscode.l10n.t("Open in which remote?") },
  );
  return picked ? (picked as { remote: Remote }).remote : null;
}

async function confirmRemote(message: string): Promise<boolean> {
  const open = vscode.l10n.t("Open Anyway");
  const cancel = vscode.l10n.t("Cancel");
  return (await vscode.window.showWarningMessage(message, { modal: true }, open, cancel)) === open;
}

async function openUrl(url: string): Promise<void> {
  await vscode.env.openExternal(vscode.Uri.parse(url, true));
}

/**
 * Opens the commit or branch on the hosting service of the repository's remote. Asks which remote
 * when there are several, prefers the branch's upstream, and explains when the ref is not pushed.
 */
export async function openRemoteInBrowser(root: string, target: RemoteTarget): Promise<void> {
  try {
    const options = readRemoteUrlOptions();
    const configured = await readGitRemotes(root);
    if (!configured.length) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("No Git remotes are configured for this repository."),
      );
      return;
    }
    const remotes: Remote[] = [];
    for (const remote of configured) {
      const parsed = parseRemoteUrl(remote.url, options);
      if (parsed) remotes.push({ ...remote, parsed });
    }
    if (!remotes.length) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("None of this repository's remotes has a web address that can be opened in a browser."),
      );
      return;
    }

    if (target.kind === "commit") {
      const hash = target.hash.trim();
      if (!/^[0-9a-f]{7,40}$/i.test(hash)) return;
      const remote = await chooseRemote(remotes);
      if (!remote) return;
      if (!(await commitIsOnRemote(root, hash))) {
        const go = await confirmRemote(
          vscode.l10n.t(
            "This commit is not on any remote-tracking branch yet. It may not be pushed — open it in the browser anyway?",
          ),
        );
        if (!go) return;
      }
      const url = buildRemoteCommitUrl(remote.parsed, hash, options);
      if (url) await openUrl(url);
      return;
    }

    const name = target.branch.trim();
    if (!name) return;
    let branch = name;
    let preferred: string | null = null;
    const slash = name.indexOf("/");
    if (slash > 0) {
      const prefix = name.slice(0, slash);
      if (remotes.some((r) => r.name === prefix)) {
        preferred = prefix;
        branch = name.slice(slash + 1);
      }
    }
    if (!preferred) preferred = await upstreamRemote(root, name);
    const remote = await chooseRemote(remotes, preferred);
    if (!remote) return;
    // `origin/foo` comes from the sidebar: that remote branch exists locally by definition.
    const isRemoteTracking = name.slice(0, name.indexOf("/")) === remote.name && slash > 0;
    if (!isRemoteTracking && !(await hasRemoteBranch(root, remote.name, branch))) {
      const go = await confirmRemote(
        vscode.l10n.t(
          "Branch {0} has no matching branch on {1} yet. It may not be pushed — open it in the browser anyway?",
          branch,
          remote.name,
        ),
      );
      if (!go) return;
    }
    const url = buildRemoteBranchUrl(remote.parsed, branch, options);
    if (url) await openUrl(url);
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(
      vscode.l10n.t("Gitline: Could not open the browser: {0}", errorMessage(e)),
    );
  }
}
