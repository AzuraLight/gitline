// Git remote URL → web page of the commit / branch on GitHub, GitLab or Azure DevOps Services.
// No VS Code dependency: the unit tests load it under Node.
//
// Routes (from each service's own documentation examples):
//   GitHub  <base>/commit/<sha>      <base>/tree/<branch>
//   GitLab  <base>/-/commit/<sha>    <base>/-/tree/<branch>
//   Azure   <base>/commit/<sha>      <base>?version=GB<branch>     (<base> = https://dev.azure.com/org/project/_git/repo)

export type RemoteHostKind = "github" | "gitlab" | "azure";

export type RemoteWeb = { kind: RemoteHostKind; base: string };

const BUILT_IN: Record<string, RemoteHostKind> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
  "dev.azure.com": "azure",
  "ssh.dev.azure.com": "azure",
};

// https://[user@]host[:port]/path — the port stays: it is where the web server listens.
const HTTP_RE = /^(https?):\/\/(?:[^/@]*@)?([^/]+)\/(.+)$/i;
// ssh://[user@]host[:port]/path — the port is the SSH port, not the web one, so it is dropped.
const SSH_RE = /^ssh:\/\/(?:[^/@]*@)?([^/:]+)(?::\d*)?\/(.+)$/i;
// [user@]host:path (scp-like).
const SCP_RE = /^(?:[^/@]*@)?([^/:]+):(.+)$/;
// Azure SSH path: v3/org/project/repo
const AZURE_SSH_PATH_RE = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/;

/**
 * Web base of a remote, or null when it cannot be opened: an unknown host, a local path, or an
 * address form the service does not document. `gitlabHosts` lists self-hosted GitLab hosts
 * (`host` or `host:port` as written in an https remote); it is checked before the built-in hosts.
 */
export function remoteWebBase(url: string, gitlabHosts: readonly string[]): RemoteWeb | null {
  const parsed = parseRemote(url);
  if (!parsed) return null;
  const { scheme, host } = parsed;
  const path = parsed.path.replace(/\.git$/, "");
  const custom = gitlabHosts.some((h) => h.toLowerCase() === host);
  const kind: RemoteHostKind | undefined = custom ? "gitlab" : BUILT_IN[host];
  if (!kind) return null;
  if (kind !== "azure") return { kind, base: `${scheme}://${host}/${path}` };
  if (host === "ssh.dev.azure.com") {
    const ssh = AZURE_SSH_PATH_RE.exec(path);
    return ssh ? { kind, base: `https://dev.azure.com/${ssh[1]}/${ssh[2]}/_git/${ssh[3]}` } : null;
  }
  return path.includes("/_git/") ? { kind, base: `https://${host}/${path}` } : null;
}

/** Scheme of the web page (http only for an http remote), lowercased host, repository path. */
function parseRemote(url: string): { scheme: "http" | "https"; host: string; path: string } | null {
  const http = HTTP_RE.exec(url);
  if (http) {
    return { scheme: http[1].toLowerCase() === "http" ? "http" : "https", host: http[2].toLowerCase(), path: http[3] };
  }
  const ssh = SSH_RE.exec(url);
  if (ssh) return { scheme: "https", host: ssh[1].toLowerCase(), path: ssh[2] };
  // Anything else with a colon reads as scp-like; "file:///…" or "git://…" then has host "file" /
  // "git", which no setting names, so it cannot be opened.
  const scp = SCP_RE.exec(url);
  return scp ? { scheme: "https", host: scp[1].toLowerCase(), path: scp[2] } : null;
}

export function commitWebUrl(remote: RemoteWeb, sha: string): string {
  return remote.kind === "gitlab" ? `${remote.base}/-/commit/${sha}` : `${remote.base}/commit/${sha}`;
}

export function branchWebUrl(remote: RemoteWeb, branch: string): string {
  // Each path segment on its own: "/" stays a separator, "#", "%", "&", "+" … are escaped.
  const encoded = branch.split("/").map(encodeURIComponent).join("/");
  if (remote.kind === "azure") return `${remote.base}?version=GB${encoded}`;
  return remote.kind === "gitlab" ? `${remote.base}/-/tree/${encoded}` : `${remote.base}/tree/${encoded}`;
}
