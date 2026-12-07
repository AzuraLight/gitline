// Issue #6: open a commit / branch on its hosting service. Each case is a row of the behaviour
// table; the git cases build remote-tracking refs and upstream config locally (no network).
import * as assert from "assert";
import { readUpstream, remotesContaining, splitRemoteBranch } from "../../src/core/gitPanelActions";
import { branchWebUrl, commitWebUrl, remoteWebBase } from "../../src/core/remoteWebUrl";
import { TempRepo } from "../helpers/tempRepo";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function urls(remote: string, hosts: string[] = [], branch = "feature/x"): [string, string] | null {
  const web = remoteWebBase(remote, hosts);
  return web ? [commitWebUrl(web, SHA), branchWebUrl(web, branch)] : null;
}

describe("open in browser: remote URL → web page", () => {
  const GH: [string, string] = [`https://github.com/owner/repo/commit/${SHA}`, "https://github.com/owner/repo/tree/feature/x"];
  for (const remote of [
    "https://github.com/owner/repo.git",
    "https://user@github.com/owner/repo",
    "git@github.com:owner/repo.git",
    "ssh://git@github.com:22/owner/repo.git",
  ]) {
    it(`GitHub: ${remote}`, () => assert.deepStrictEqual(urls(remote), GH));
  }

  const GL: [string, string] = [
    `https://gitlab.com/group/subgroup/repo/-/commit/${SHA}`,
    "https://gitlab.com/group/subgroup/repo/-/tree/feature/x",
  ];
  for (const remote of ["https://gitlab.com/group/subgroup/repo.git", "git@gitlab.com:group/subgroup/repo.git"]) {
    it(`GitLab, nested groups: ${remote}`, () => assert.deepStrictEqual(urls(remote), GL));
  }

  const AZ: [string, string] = [
    `https://dev.azure.com/org/project/_git/repo/commit/${SHA}`,
    "https://dev.azure.com/org/project/_git/repo?version=GBfeature/x",
  ];
  for (const remote of [
    "https://org@dev.azure.com/org/project/_git/repo",
    "https://dev.azure.com/org/project/_git/repo",
    "git@ssh.dev.azure.com:v3/org/project/repo",
    "ssh://git@ssh.dev.azure.com/v3/org/project/repo",
  ]) {
    it(`Azure DevOps: ${remote}`, () => assert.deepStrictEqual(urls(remote), AZ));
  }

  it("self-hosted GitLab from the setting, for scp, ssh:// with a port and https with a user", () => {
    const want: [string, string] = [
      `https://gitlab.example.com/group/subgroup/repo/-/commit/${SHA}`,
      "https://gitlab.example.com/group/subgroup/repo/-/tree/feature/x",
    ];
    for (const remote of [
      "git@gitlab.example.com:group/subgroup/repo.git",
      "ssh://git@gitlab.example.com:2222/group/subgroup/repo.git",
      "https://user@gitlab.example.com/group/subgroup/repo.git",
    ]) {
      assert.deepStrictEqual(urls(remote, ["gitlab.example.com"]), want, remote);
    }
  });

  it("an https port stays in the web URL and must be part of the setting entry", () => {
    const remote = "https://gitlab.example.com:8443/group/repo.git";
    assert.strictEqual(urls(remote, ["gitlab.example.com"]), null);
    assert.deepStrictEqual(urls(remote, ["gitlab.example.com:8443"]), [
      `https://gitlab.example.com:8443/group/repo/-/commit/${SHA}`,
      "https://gitlab.example.com:8443/group/repo/-/tree/feature/x",
    ]);
  });

  it("credentials in an https remote never reach the web URL", () => {
    assert.deepStrictEqual(urls("https://user:glpat-secret@gitlab.com/group/subgroup/repo.git"), GL);
    assert.deepStrictEqual(urls("https://pat@dev.azure.com/org/project/_git/repo"), AZ);
  });

  it("hosts compare without case", () => {
    assert.deepStrictEqual(urls("git@GitLab.Example.com:g/r.git", ["GITLAB.example.COM"])?.[0], `https://gitlab.example.com/g/r/-/commit/${SHA}`);
    assert.deepStrictEqual(urls("https://GitHub.com/o/r.git")?.[0], `https://github.com/o/r/commit/${SHA}`);
  });

  it("the setting wins over a built-in host", () => {
    assert.strictEqual(urls("git@github.com:o/r.git", ["github.com"])?.[0], `https://github.com/o/r/-/commit/${SHA}`);
  });

  it("an http remote opens over http; ssh remotes open over https", () => {
    assert.strictEqual(urls("http://gitlab.example.com/g/r.git", ["gitlab.example.com"])?.[0], `http://gitlab.example.com/g/r/-/commit/${SHA}`);
  });

  it("an SSH alias host listed in the setting opens as written", () => {
    assert.strictEqual(urls("git@mygl:g/r.git", ["mygl"])?.[0], `https://mygl/g/r/-/commit/${SHA}`);
  });

  it("cannot open: unknown hosts, GitHub Enterprise, Azure DevOps Server, visualstudio.com, local and git:// remotes", () => {
    for (const remote of [
      "git@gitlab.example.com:group/repo.git",
      "https://bitbucket.org/o/r.git",
      "https://github.example.com/o/r.git",
      "https://tfs.example.com/tfs/Collection/project/_git/repo",
      "https://org.visualstudio.com/project/_git/repo",
      "org@vs-ssh.visualstudio.com:v3/org/project/repo",
      "https://dev.azure.com/org/project",
      "git@ssh.dev.azure.com:v2/org/project/repo",
      "../origin.git",
      "/srv/git/repo.git",
      "C:\\repos\\repo.git",
      "file:///srv/git/repo.git",
      "git://github.com/o/r.git",
    ]) {
      assert.strictEqual(remoteWebBase(remote, []), null, remote);
    }
  });

  it("branch names: '/' stays a separator, other reserved characters are escaped", () => {
    const branch = "feat/a#1%b+c&d=한";
    assert.strictEqual(urls("git@gitlab.com:g/r.git", [], branch)?.[1], "https://gitlab.com/g/r/-/tree/feat/a%231%25b%2Bc%26d%3D%ED%95%9C");
    assert.strictEqual(urls("git@github.com:o/r.git", [], branch)?.[1], "https://github.com/o/r/tree/feat/a%231%25b%2Bc%26d%3D%ED%95%9C");
    assert.strictEqual(
      urls("git@ssh.dev.azure.com:v3/o/p/r", [], branch)?.[1],
      "https://dev.azure.com/o/p/_git/r?version=GBfeat/a%231%25b%2Bc%26d%3D%ED%95%9C",
    );
  });
});

describe("open in browser: what git says about remotes", function () {
  this.timeout(30_000);
  let repo: TempRepo;
  let c1: string;
  let c2: string;
  let c3: string;

  before(() => {
    repo = new TempRepo();
    c1 = repo.commitEmpty("c1");
    c2 = repo.commitEmpty("c2");
    c3 = repo.commitEmpty("c3");
    repo.git("remote", "add", "origin", "git@github.com:o/r.git");
    repo.git("remote", "add", "fork", "git@github.com:me/r.git");
    // git refuses a remote "up" next to "up/stream", so a split is never ambiguous. "o" is listed
    // before "origin" and must not claim "origin/…".
    repo.git("remote", "add", "up/stream", "git@gitlab.com:g/r.git");
    repo.git("remote", "add", "o", "git@gitlab.com:g/o.git");
    // c1 is on origin (twice), fork and up/stream; c2 on origin only; c3 nowhere.
    repo.git("update-ref", "refs/remotes/origin/main", c2);
    repo.git("update-ref", "refs/remotes/origin/feature/x", c1);
    repo.git("update-ref", "refs/remotes/fork/main", c1);
    repo.git("update-ref", "refs/remotes/up/stream/main", c1);
    repo.git("branch", "same", c1);
    repo.git("config", "branch.same.remote", "origin");
    repo.git("config", "branch.same.merge", "refs/heads/main");
    repo.git("branch", "mine", c1);
    repo.git("config", "branch.mine.remote", "origin");
    repo.git("config", "branch.mine.merge", "refs/heads/feature/x");
    repo.git("branch", "gone", c1);
    repo.git("config", "branch.gone.remote", "origin");
    repo.git("config", "branch.gone.merge", "refs/heads/gone");
    repo.git("branch", "localtrack", c1);
    repo.git("config", "branch.localtrack.remote", ".");
    repo.git("config", "branch.localtrack.merge", "refs/heads/main");
    repo.git("branch", "nouptrack", c3);
  });

  after(() => repo.dispose());

  it("a commit on no remote branch has no remote", async () => {
    assert.deepStrictEqual(await remotesContaining(repo.root, c3), []);
  });

  it("a commit on one remote (in one or more of its branches) has that remote once", async () => {
    assert.deepStrictEqual(await remotesContaining(repo.root, c2), ["origin"]);
  });

  it("a commit on several remotes lists each, with '/' in a remote name kept whole", async () => {
    assert.deepStrictEqual((await remotesContaining(repo.root, c1)).sort(), ["fork", "origin", "up/stream"]);
  });

  it("upstream: same name, other name on the remote, none, local, gone", async () => {
    assert.deepStrictEqual(await readUpstream(repo.root, "same"), { state: "ok", remote: "origin", branch: "main" });
    assert.deepStrictEqual(await readUpstream(repo.root, "mine"), { state: "ok", remote: "origin", branch: "feature/x" });
    assert.deepStrictEqual(await readUpstream(repo.root, "nouptrack"), { state: "none" });
    assert.deepStrictEqual(await readUpstream(repo.root, "localtrack"), { state: "none" });
    assert.deepStrictEqual(await readUpstream(repo.root, "gone"), { state: "gone", remote: "origin", branch: "gone" });
  });

  it("a remote branch splits at its remote's name, which may contain '/'", async () => {
    assert.deepStrictEqual(await splitRemoteBranch(repo.root, "origin/feature/x"), { remote: "origin", branch: "feature/x" });
    assert.deepStrictEqual(await splitRemoteBranch(repo.root, "up/stream/main"), { remote: "up/stream", branch: "main" });
    assert.strictEqual(await splitRemoteBranch(repo.root, "nosuch/main"), null);
  });
});
