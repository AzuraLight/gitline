import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import {
  DEFAULT_MODEL,
  DEFAULT_PROMPT,
  DEFAULT_PROVIDER,
  MAX_DIFF_CHARS,
  buildCommitPrompt,
  cleanGeneratedCommitMessage,
  instructionsOf,
  readChangeSummary,
  readRecentSubjects,
} from "../../src/commitMessage";
import { TempRepo } from "../helpers/tempRepo";

/** 1.15.0 AI commit message: the prompt, the answer as a message, and what the model reads. */

describe("commit message: cleaning the model's answer", () => {
  it("keeps a plain Conventional Commits message as written", () => {
    const m = "feat(graph): add lane colour to the commit rows";
    assert.strictEqual(cleanGeneratedCommitMessage(m), m);
  });

  it("takes off a code fence around the whole answer", () => {
    assert.strictEqual(
      cleanGeneratedCommitMessage("```\nfix(panel): keep the scroll position\n```"),
      "fix(panel): keep the scroll position",
    );
    assert.strictEqual(
      cleanGeneratedCommitMessage("```text\nfix(panel): keep the scroll position\n\nIt jumped on reload.\n```"),
      "fix(panel): keep the scroll position\n\nIt jumped on reload.",
    );
  });

  it("drops a label and one pair of quotes", () => {
    for (const raw of [
      "Commit message: feat(a): b",
      "commit msg: feat(a): b",
      "Message: feat(a): b",
      "커밋 메시지: feat(a): b",
      "提交信息：feat(a): b",
      'feat(a): b\n',
      "`feat(a): b`",
    ]) {
      assert.strictEqual(cleanGeneratedCommitMessage(raw), "feat(a): b", JSON.stringify(raw));
    }
    // Two quoted lines: one pair around both comes off, quotes inside stay.
    assert.strictEqual(cleanGeneratedCommitMessage('"feat(a): b\n\nbody"'), "feat(a): b\n\nbody");
  });

  it("unwraps a subject the model bolded or ticked", () => {
    assert.strictEqual(cleanGeneratedCommitMessage("**feat(a): b**"), "feat(a): b");
    assert.strictEqual(cleanGeneratedCommitMessage("`feat(a): b`"), "feat(a): b");
    // Only a whole line: a backtick inside a subject stays.
    assert.strictEqual(cleanGeneratedCommitMessage("docs: mention `git add -A`"), "docs: mention `git add -A`");
  });

  it("turns CRLF into LF and collapses runs of blank lines", () => {
    assert.strictEqual(
      cleanGeneratedCommitMessage("feat(a): b\r\n\r\n\r\n\r\nbody\r\n"),
      "feat(a): b\n\nbody",
    );
  });

  it("returns nothing usable as an empty message", () => {
    assert.strictEqual(cleanGeneratedCommitMessage(""), "");
    assert.strictEqual(cleanGeneratedCommitMessage("   \n\t\n"), "");
    assert.strictEqual(cleanGeneratedCommitMessage("```\n\n```"), "");
  });

  it("cuts an answer that rambles on into a message-sized shape", () => {
    const long = "feat(a): b\n\n" + Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const cleaned = cleanGeneratedCommitMessage(long);
    assert.ok(cleaned.split("\n").length <= 20, "20 lines at most");
    assert.ok(cleaned.length <= 1000, "1000 characters at most");
    assert.ok(cleaned.startsWith("feat(a): b"), "the subject survives the cut");
  });
});

describe("commit message: the prompt", () => {
  it("defaults are Copilot and gpt-4o", () => {
    assert.strictEqual(DEFAULT_PROVIDER, "copilot");
    assert.strictEqual(DEFAULT_MODEL, "gpt-4o");
  });

  it("package.json declares the same defaults the code falls back to", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8")) as {
      contributes: { configuration: { properties: Record<string, { default?: unknown }> } };
    };
    const props = pkg.contributes.configuration.properties;
    assert.strictEqual(props["gitline.commitMessage.provider"].default, DEFAULT_PROVIDER);
    assert.strictEqual(props["gitline.commitMessage.model"].default, DEFAULT_MODEL);
    // The setting's default text is the fallback: an emptied prompt must not change the format.
    assert.strictEqual(props["gitline.commitMessage.prompt"].default, DEFAULT_PROMPT);
  });

  it("an empty prompt falls back to the Conventional Commits one", () => {
    const fallback = instructionsOf("   ");
    assert.ok(fallback.includes("Conventional Commits"));
    assert.ok(fallback.includes("<type>(<scope>): <subject>"));
    assert.strictEqual(instructionsOf(""), fallback);
    assert.strictEqual(instructionsOf("Only one line."), "Only one line.");
  });

  it("puts the instructions first, the style, then the change", () => {
    const prompt = buildCommitPrompt("Instructions.", ["feat(a): one", "  ", "fix(b): two"], "Staged:\n  M src/a.ts");
    const sections = prompt.split("\n\n");
    assert.strictEqual(sections[0], "Instructions.");
    assert.ok(prompt.includes("- feat(a): one\n- fix(b): two"), "blank subjects are dropped");
    assert.ok(prompt.endsWith("The change to describe:\n\nStaged:\n  M src/a.ts"));
  });

  it("leaves the repository part out when there is no history", () => {
    const prompt = buildCommitPrompt("Instructions.", [], "Staged:\n  M src/a.ts");
    assert.ok(!prompt.includes("Recent commit subjects"));
    assert.ok(prompt.startsWith("Instructions."));
  });
});

describe("commit message: what the model reads", () => {
  it("describes staged changes first, with the status letter and the diff", async function () {
    this.timeout(30_000);
    const repo = new TempRepo();
    try {
      repo.write("src/a.ts", "export const a = 1;\n");
      repo.commitAll("feat: start");
      repo.write("src/a.ts", "export const a = 2;\n");
      repo.git("add", "src/a.ts");
      const summary = await readChangeSummary(repo.root);
      assert.ok(summary.includes("Staged:"), summary);
      assert.ok(summary.includes("  M src/a.ts"), summary);
      assert.ok(summary.includes("Diff:"), summary);
      assert.ok(summary.includes("+export const a = 2;"), summary);
    } finally {
      repo.dispose();
    }
  });

  it("falls back to the unstaged diff when nothing is staged", async function () {
    this.timeout(30_000);
    const repo = new TempRepo();
    try {
      repo.write("a.txt", "one\n");
      repo.commitAll("init");
      repo.write("a.txt", "two\n");
      const summary = await readChangeSummary(repo.root);
      assert.ok(summary.includes("Changed (not staged):"), summary);
      assert.ok(summary.includes("+two"), summary);
    } finally {
      repo.dispose();
    }
  });

  it("shows the beginning of a new untracked file, and skips a binary one", async function () {
    this.timeout(30_000);
    const repo = new TempRepo();
    try {
      repo.write("README.md", "# Title\n");
      repo.write("logo.bin", "a\0b");
      const summary = await readChangeSummary(repo.root);
      assert.ok(summary.includes("Untracked:"), summary);
      assert.ok(summary.includes("  ? README.md"), summary);
      assert.ok(summary.includes("New file README.md:\n# Title"), summary);
      assert.ok(!summary.includes("logo.bin:\n"), "binary content is not sent");
    } finally {
      repo.dispose();
    }
  });

  it("is empty for a clean tree", async function () {
    this.timeout(30_000);
    const repo = new TempRepo();
    try {
      repo.write("a.txt", "one\n");
      repo.commitAll("init");
      assert.strictEqual(await readChangeSummary(repo.root), "");
    } finally {
      repo.dispose();
    }
  });

  it("keeps a huge diff within the limit", async function () {
    this.timeout(60_000);
    const repo = new TempRepo();
    try {
      repo.write("big.txt", "seed\n");
      repo.commitAll("init");
      repo.write("big.txt", Array.from({ length: 4000 }, (_, i) => `line ${i} changed`).join("\n"));
      repo.git("add", "big.txt");
      const summary = await readChangeSummary(repo.root);
      assert.ok(summary.includes("truncated"), "the cut is announced");
      assert.ok(summary.length < MAX_DIFF_CHARS + 1_000, `stays near the limit: ${summary.length}`);
    } finally {
      repo.dispose();
    }
  });

  it("reads the recent subjects, newest first, and nothing without a commit", async function () {
    this.timeout(30_000);
    const repo = new TempRepo();
    try {
      assert.deepStrictEqual(await readRecentSubjects(repo.root), []);
      repo.write("a.txt", "1\n");
      repo.commitAll("feat(one): first");
      repo.write("a.txt", "2\n");
      repo.commitAll("fix(two): second");
      assert.deepStrictEqual(await readRecentSubjects(repo.root, 5), ["fix(two): second", "feat(one): first"]);
      assert.deepStrictEqual(await readRecentSubjects(repo.root, 1), ["fix(two): second"]);
    } finally {
      repo.dispose();
    }
  });
});
