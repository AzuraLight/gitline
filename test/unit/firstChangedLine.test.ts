import * as assert from "assert";
import { firstChangedLineInWorkTree, parseFirstChangedLine } from "../../src/gitExec";
import { TempRepo } from "../helpers/tempRepo";

/** "Open file" in the working-changes pane scrolls to the first line git changed. */

describe("parseFirstChangedLine", () => {
  it("reads the new side of the first hunk", () => {
    const diff = "@@ -1,3 +1,4 @@\n a\n+b\n c\n@@ -40,2 +41,2 @@\n-x\n+y\n";
    assert.strictEqual(parseFirstChangedLine(diff), 1);
  });

  it("takes the earliest hunk, not the first line of the output", () => {
    const diff = "@@ -30,2 +30,3 @@\n@@ -5,1 +6,2 @@\n";
    assert.strictEqual(parseFirstChangedLine(diff), 6);
  });

  it("is 1 without a hunk, or when the hunk starts at line 0", () => {
    assert.strictEqual(parseFirstChangedLine(""), 1);
    assert.strictEqual(parseFirstChangedLine("@@ -0,0 +1,3 @@\n+a\n"), 1);
    assert.strictEqual(parseFirstChangedLine("@@ -3,2 +0,0 @@\n-a\n"), 1);
  });
});

describe("first changed line in the working tree", function () {
  this.timeout(30_000);
  let repo: TempRepo;
  const body = () => Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);

  beforeEach(() => {
    repo = new TempRepo();
    repo.write("app.txt", body().join("\n") + "\n");
    repo.commitAll("base");
  });

  afterEach(() => repo.dispose());

  it("finds the line a modification starts at", async () => {
    const lines = body();
    lines[24] = "line 25 changed";
    repo.write("app.txt", lines.join("\n") + "\n");
    assert.strictEqual(await firstChangedLineInWorkTree(repo.root, "app.txt"), 25);
  });

  it("counts a staged change too, not only the unstaged part", async () => {
    const lines = body();
    lines[9] = "line 10 changed";
    lines[29] = "line 30 changed";
    repo.write("app.txt", lines.join("\n") + "\n");
    repo.git("add", "app.txt");
    assert.strictEqual(await firstChangedLineInWorkTree(repo.root, "app.txt"), 10);
  });

  it("does not read the path as a pattern ([a].txt must not match a.txt)", async () => {
    repo.write("a.txt", "other\n");
    repo.write("[a].txt", "literal\n");
    repo.commitAll("both files");
    repo.append("[a].txt", "more\n");
    assert.strictEqual(await firstChangedLineInWorkTree(repo.root, "[a].txt"), 2);
    assert.strictEqual(await firstChangedLineInWorkTree(repo.root, "a.txt"), 1, "the other file stays at 1");
  });

  it("is 1 for a clean file or one it cannot diff", async () => {
    assert.strictEqual(await firstChangedLineInWorkTree(repo.root, "app.txt"), 1);
    assert.strictEqual(await firstChangedLineInWorkTree(repo.root, "no-such-file.txt"), 1);
  });
});
