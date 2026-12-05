import * as assert from "assert";
import { buildRemoteBranchUrl, buildRemoteCommitUrl, parseRemoteUrl } from "../../src/remoteUrl";

describe("remote URL parsing", () => {
  it("parses GitHub HTTPS and SSH remotes the same way", () => {
    const expected = {
      provider: "github",
      host: "github.com",
      path: "AzuraLight/gitline",
      baseUrl: "https://github.com/AzuraLight/gitline",
    };
    assert.deepStrictEqual(parseRemoteUrl("https://github.com/AzuraLight/gitline.git"), expected);
    assert.deepStrictEqual(parseRemoteUrl("git@github.com:AzuraLight/gitline.git"), expected);
    assert.deepStrictEqual(parseRemoteUrl("https://github.com/AzuraLight/gitline.git/"), expected);
  });

  it("keeps nested GitLab groups and handles ssh:// with a port", () => {
    const expected = {
      provider: "gitlab",
      host: "gitlab.example.com",
      path: "group/subgroup/repo",
      baseUrl: "https://gitlab.example.com/group/subgroup/repo",
    };
    assert.deepStrictEqual(parseRemoteUrl("git@gitlab.example.com:group/subgroup/repo.git"), expected);
    assert.deepStrictEqual(parseRemoteUrl("ssh://git@gitlab.example.com:2222/group/subgroup/repo.git"), expected);
  });

  it("uses a host provider override for a custom domain", () => {
    const parsed = parseRemoteUrl("git@git.company.test:team/repo.git", {
      hostProviders: { "git.company.test": "gitlab" },
    });
    assert.strictEqual(parsed?.provider, "gitlab");
    assert.strictEqual(
      buildRemoteCommitUrl(parsed!, "abc1234"),
      "https://git.company.test/team/repo/-/commit/abc1234",
    );
  });

  it("handles Azure DevOps SSH and HTTPS remotes", () => {
    assert.deepStrictEqual(parseRemoteUrl("git@ssh.dev.azure.com:v3/myorg/myproject/myrepo"), {
      provider: "azure",
      host: "ssh.dev.azure.com",
      path: "myorg/myproject/_git/myrepo",
      baseUrl: "https://dev.azure.com/myorg/myproject/_git/myrepo",
    });
    assert.deepStrictEqual(parseRemoteUrl("https://myorg@dev.azure.com/myorg/myproject/_git/myrepo"), {
      provider: "azure",
      host: "dev.azure.com",
      path: "myorg/myproject/_git/myrepo",
      baseUrl: "https://dev.azure.com/myorg/myproject/_git/myrepo",
    });
    assert.strictEqual(
      parseRemoteUrl("myorg@vs-ssh.visualstudio.com:v3/myorg/myproject/myrepo")?.baseUrl,
      "https://myorg.visualstudio.com/myproject/_git/myrepo",
    );
  });

  it("handles a self-hosted Azure DevOps Server path", () => {
    assert.strictEqual(
      parseRemoteUrl("https://tfs.example.com/tfs/Collection/Project/_git/repo")?.baseUrl,
      "https://tfs.example.com/tfs/Collection/Project/_git/repo",
    );
  });

  it("builds commit and branch URLs per provider", () => {
    const github = parseRemoteUrl("https://github.com/o/r")!;
    assert.strictEqual(buildRemoteCommitUrl(github, "abcdef1234"), "https://github.com/o/r/commit/abcdef1234");
    assert.strictEqual(buildRemoteBranchUrl(github, "feature/login"), "https://github.com/o/r/tree/feature/login");

    const gitlab = parseRemoteUrl("https://gitlab.com/g/s/r")!;
    assert.strictEqual(buildRemoteCommitUrl(gitlab, "abcdef1"), "https://gitlab.com/g/s/r/-/commit/abcdef1");
    assert.strictEqual(buildRemoteBranchUrl(gitlab, "release/1.2"), "https://gitlab.com/g/s/r/-/tree/release/1.2");

    const azure = parseRemoteUrl("https://dev.azure.com/o/p/_git/r")!;
    assert.strictEqual(
      buildRemoteBranchUrl(azure, "feature/x"),
      "https://dev.azure.com/o/p/_git/r?version=GBfeature%2Fx",
    );
  });

  it("supports custom commit and branch URL templates", () => {
    const parsed = parseRemoteUrl("git@git.example.com:team/repo.git")!;
    const options = {
      commitUrlTemplates: { "git.example.com": "{base}/commits/{commit}" },
      branchUrlTemplates: { "git.example.com": "{base}/branches/{branch}" },
    };
    assert.strictEqual(
      buildRemoteCommitUrl(parsed, "abc1234", options),
      "https://git.example.com/team/repo/commits/abc1234",
    );
    assert.strictEqual(
      buildRemoteBranchUrl(parsed, "feature/x", options),
      "https://git.example.com/team/repo/branches/feature/x",
    );
  });

  it("rejects local paths and invalid refs", () => {
    assert.strictEqual(parseRemoteUrl(""), null);
    assert.strictEqual(parseRemoteUrl("C:\\repos\\local"), null);
    assert.strictEqual(parseRemoteUrl("/srv/git/repo"), null);
    assert.strictEqual(parseRemoteUrl("file:///tmp/repo"), null);
    assert.strictEqual(parseRemoteUrl("https://github.com/"), null);
    assert.strictEqual(buildRemoteCommitUrl(parseRemoteUrl("https://github.com/o/r")!, "--bad"), null);
    assert.strictEqual(buildRemoteBranchUrl(parseRemoteUrl("https://github.com/o/r")!, "   "), null);
  });
});
