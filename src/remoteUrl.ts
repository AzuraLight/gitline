/**
 * Turns a Git remote URL into the web URL of a commit or branch on the hosting service.
 *
 * Pure and free of VS Code imports so the URL rules can be unit tested: HTTPS, SSH (`ssh://`) and
 * SCP-style remotes (`git@host:group/repo.git`) all map to the same web address. GitHub, GitLab
 * (including self-hosted and nested groups), Bitbucket, Azure DevOps (cloud and Server) and Gitea
 * have their own routes; any other host can be described with the settings in `gitline.remote`.
 */

export type RemoteProvider = "github" | "gitlab" | "bitbucket" | "azure" | "gitea" | "generic";

export type ParsedRemote = {
  provider: RemoteProvider;
  /** Host name only, lower case (no user, port or scheme). */
  host: string;
  /** Repository path on the host, e.g. `group/sub/repo` or `org/project/_git/repo`. */
  path: string;
  /** Web base URL without a trailing slash, e.g. `https://github.com/owner/repo`. */
  baseUrl: string;
};

export type RemoteUrlOptions = {
  /** host name → provider, for custom hosts that cannot be detected from the name. */
  hostProviders?: Record<string, string>;
  /** host name → URL template with `{base}`, `{host}`, `{path}` and `{commit}`. */
  commitUrlTemplates?: Record<string, string>;
  /** host name → URL template with `{base}`, `{host}`, `{path}` and `{branch}`. */
  branchUrlTemplates?: Record<string, string>;
};

const PROVIDERS: readonly RemoteProvider[] = ["github", "gitlab", "bitbucket", "azure", "gitea", "generic"];

type RawRemote = {
  scheme: string;
  host: string;
  port: string;
  path: string;
};

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Encodes a repository path or branch name, keeping the `/` separators. */
function encodePath(value: string): string {
  return value.split("/").map((part) => encodeURIComponent(part)).join("/");
}

function parseRaw(url: string): RawRemote | null {
  const text = url.trim().replace(/\/+$/, "");
  if (!text) return null;
  // A local path, not a remote (C:\repos\repo, /srv/git/repo).
  if (/^[a-zA-Z]:[\\/]/.test(text) || text.startsWith("/") || text.startsWith(".")) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    let parsed: URL;
    try {
      parsed = new URL(text);
    } catch {
      return null;
    }
    const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
    if (!["http", "https", "ssh", "git", "git+ssh", "ssh+git"].includes(scheme)) return null;
    return {
      scheme,
      host: parsed.hostname.toLowerCase(),
      port: parsed.port,
      path: safeDecode(parsed.pathname || ""),
    };
  }
  // SCP-style: [user@]host:path (git@gitlab.example.com:group/sub/repo.git)
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(text);
  if (!scp) return null;
  return { scheme: "ssh", host: scp[1].toLowerCase(), port: "", path: safeDecode(scp[2]) };
}

function cleanPath(value: string): string {
  let out = value.replace(/^\/+/, "").replace(/\/+$/, "");
  if (out.toLowerCase().endsWith(".git")) out = out.slice(0, -4);
  return out.replace(/\/+$/, "");
}

function webScheme(raw: RawRemote): "http" | "https" {
  return raw.scheme === "http" ? "http" : "https";
}

/** The host to use in a web URL: keep an HTTP(S) port, drop an SSH port. */
function webHost(raw: RawRemote): string {
  return (raw.scheme === "http" || raw.scheme === "https") && raw.port ? `${raw.host}:${raw.port}` : raw.host;
}

function lookup(map: Record<string, string> | undefined, host: string): string | null {
  if (!map) return null;
  const key = Object.keys(map).find((k) => k.toLowerCase() === host);
  return key === undefined ? null : map[key];
}

function overrideProvider(host: string, options: RemoteUrlOptions): RemoteProvider | null {
  const value = lookup(options.hostProviders, host)?.toLowerCase() ?? "";
  return (PROVIDERS as readonly string[]).includes(value) ? (value as RemoteProvider) : null;
}

function detectProvider(host: string, path: string, options: RemoteUrlOptions): RemoteProvider {
  const override = overrideProvider(host, options);
  if (override) return override;
  if (
    host === "ssh.dev.azure.com" ||
    host === "vs-ssh.visualstudio.com" ||
    host.endsWith(".vs-ssh.visualstudio.com") ||
    host === "dev.azure.com" ||
    host.endsWith(".visualstudio.com") ||
    path.includes("/_git/")
  ) {
    return "azure";
  }
  if (host === "github.com" || host.endsWith(".github.com")) return "github";
  if (host === "gitlab.com" || host.includes("gitlab")) return "gitlab";
  if (host === "bitbucket.org" || host.includes("bitbucket")) return "bitbucket";
  if (host === "codeberg.org" || host.includes("gitea")) return "gitea";
  return "generic";
}

/** Azure's SSH and HTTPS URLs carry `org/project/repo`; rewrite them to the web repository URL. */
function azureRemote(raw: RawRemote, path: string): { path: string; baseUrl: string } | null {
  if (raw.host === "ssh.dev.azure.com" && path.startsWith("v3/")) {
    const [org, project, repo] = path.slice(3).split("/");
    if (org && project && repo) {
      const repoPath = `${org}/${project}/_git/${repo}`;
      return { path: repoPath, baseUrl: `https://dev.azure.com/${encodePath(repoPath)}` };
    }
  }
  if (
    (raw.host === "vs-ssh.visualstudio.com" || raw.host.endsWith(".vs-ssh.visualstudio.com")) &&
    path.startsWith("v3/")
  ) {
    const [org, project, repo] = path.slice(3).split("/");
    if (org && project && repo) {
      const repoPath = `${org}/${project}/_git/${repo}`;
      return { path: repoPath, baseUrl: `https://${org}.visualstudio.com/${encodePath(`${project}/_git/${repo}`)}` };
    }
  }
  if (raw.host === "dev.azure.com") {
    return { path, baseUrl: `https://dev.azure.com/${encodePath(path)}` };
  }
  if (raw.host.endsWith(".visualstudio.com") || path.includes("/_git/")) {
    return { path, baseUrl: `${webScheme(raw)}://${webHost(raw)}/${encodePath(path)}` };
  }
  return null;
}

export function parseRemoteUrl(url: string, options: RemoteUrlOptions = {}): ParsedRemote | null {
  const raw = parseRaw(url);
  if (!raw) return null;
  const path = cleanPath(raw.path);
  if (!path) return null;
  const provider = detectProvider(raw.host, path, options);
  if (provider === "azure") {
    const azure = azureRemote(raw, path);
    if (azure) return { provider, host: raw.host, path: azure.path, baseUrl: azure.baseUrl };
  }
  return {
    provider,
    host: raw.host,
    path,
    baseUrl: `${webScheme(raw)}://${webHost(raw)}/${encodePath(path)}`,
  };
}

function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(base|host|path|commit|branch)\}/g, (_match, key: string) => vars[key] ?? "");
}

export function buildRemoteCommitUrl(
  remote: ParsedRemote,
  hash: string,
  options: RemoteUrlOptions = {},
): string | null {
  if (!/^[0-9a-f]{7,40}$/i.test(hash)) return null;
  const vars = { base: remote.baseUrl, host: remote.host, path: remote.path, commit: hash, branch: "" };
  const template = lookup(options.commitUrlTemplates, remote.host);
  if (template) return fillTemplate(template, vars);
  switch (remote.provider) {
    case "gitlab":
      return `${remote.baseUrl}/-/commit/${hash}`;
    case "bitbucket":
      return `${remote.baseUrl}/commits/${hash}`;
    default:
      return `${remote.baseUrl}/commit/${hash}`;
  }
}

export function buildRemoteBranchUrl(
  remote: ParsedRemote,
  branch: string,
  options: RemoteUrlOptions = {},
): string | null {
  const name = branch.trim();
  if (!name) return null;
  const encoded = encodePath(name);
  const vars = { base: remote.baseUrl, host: remote.host, path: remote.path, commit: "", branch: encoded };
  const template = lookup(options.branchUrlTemplates, remote.host);
  if (template) return fillTemplate(template, vars);
  switch (remote.provider) {
    case "gitlab":
      return `${remote.baseUrl}/-/tree/${encoded}`;
    case "bitbucket":
      return `${remote.baseUrl}/src/${encoded}`;
    case "azure":
      return `${remote.baseUrl}?version=GB${encodeURIComponent(name)}`;
    case "gitea":
      return `${remote.baseUrl}/src/branch/${encoded}`;
    default:
      return `${remote.baseUrl}/tree/${encoded}`;
  }
}
