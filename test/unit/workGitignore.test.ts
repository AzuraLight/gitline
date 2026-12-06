import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { addToGitignore, gitignorePattern, readWorkingFiles } from "../../src/workTree";
import { TempRepo } from "../helpers/tempRepo";

/** "Add to .gitignore" from the working-changes menu, against real repositories. */

const ignore = (repo: TempRepo, rel: string) => fs.readFileSync(path.join(repo.root, rel), "utf8");
const exists = (repo: TempRepo, rel: string) => fs.existsSync(path.join(repo.root, rel));
/** The file a result names, relative to the repository, with forward slashes on every OS. */
const where = (repo: TempRepo, file: string) => path.relative(repo.root, file).split(path.sep).join("/");

describe("work tree: .gitignore patterns", () => {
  it("writes the plain name, and a folder with its trailing slash", () => {
    assert.strictEqual(gitignorePattern("debug.log", false), "debug.log");
    assert.strictEqual(gitignorePattern("src/api", true), "src/api/");
  });

  it("escapes what .gitignore would read as a pattern or a comment", () => {
    assert.strictEqual(gitignorePattern("*.log", false), "\\*.log");
    assert.strictEqual(gitignorePattern("what?.md", false), "what\\?.md");
    assert.strictEqual(gitignorePattern("a[0].txt", false), "a\\[0].txt");
    assert.strictEqual(gitignorePattern("!important.txt", false), "\\!important.txt");
    assert.strictEqual(gitignorePattern("#notes.txt", false), "\\#notes.txt");
    assert.strictEqual(gitignorePattern("back\\slash.txt", false), "back\\\\slash.txt");
  });
});

describe("work tree: add to .gitignore", function () {
  this.timeout(30_000);
  let repo: TempRepo;
  beforeEach(() => {
    repo = new TempRepo();
    repo.write("a.txt", "a\n");
    repo.commitAll("base");
  });
  afterEach(() => repo.dispose());

  it("creates the repository's .gitignore for a new root file, and the file stops being untracked", async () => {
    repo.write("debug.log", "x\n");
    const { file, pattern } = await addToGitignore(repo.root, "debug.log", false);
    assert.strictEqual(where(repo, file), ".gitignore");
    assert.strictEqual(pattern, "debug.log");
    assert.deepStrictEqual((await readWorkingFiles(repo.root)).untracked.map((f) => f.path), [".gitignore"]);
    assert.strictEqual(ignore(repo, ".gitignore"), "debug.log\n");
  });

  it("uses the nearest folder's .gitignore, with a path relative to it", async () => {
    repo.write(".gitignore", "*.log\n");
    repo.write("src/api/debug.log", "x\n");
    repo.commitAll("add root ignore");
    const { file, pattern } = await addToGitignore(repo.root, "src/api/debug.log", false);
    assert.strictEqual(where(repo, file), ".gitignore");
    assert.strictEqual(pattern, "src/api/debug.log");
    assert.strictEqual(ignore(repo, ".gitignore"), "*.log\nsrc/api/debug.log\n");
  });

  it("picks a .gitignore in a subfolder when there is one above the file", async () => {
    repo.write("src/.gitignore", "*.tmp\n");
    repo.commitAll("src ignore");
    repo.write("src/api/debug.log", "x\n");
    const { file, pattern } = await addToGitignore(repo.root, "src/api/debug.log", false);
    assert.strictEqual(where(repo, file), "src/.gitignore");
    assert.strictEqual(pattern, "api/debug.log");
  });

  it("a folder goes in with its trailing slash, from the folder above it", async () => {
    repo.write("src/.gitignore", "*.tmp\n");
    repo.commitAll("src ignore");
    repo.write("src/api/x.ts", "x\n");
    const { file, pattern } = await addToGitignore(repo.root, "src/api", true);
    assert.strictEqual(where(repo, file), "src/.gitignore");
    assert.strictEqual(pattern, "api/");
    assert.strictEqual(ignore(repo, "src/.gitignore"), "*.tmp\napi/\n");
    const f = await readWorkingFiles(repo.root);
    assert.deepStrictEqual(f.unstaged.map((x) => x.path), ["src/.gitignore"], "the line is the change");
    assert.deepStrictEqual(f.untracked.map((x) => x.path), [], "the folder is ignored now");
  });

  it("keeps a file without a trailing newline readable, and adds the line once", async () => {
    fs.writeFileSync(path.join(repo.root, ".gitignore"), "*.log");
    repo.write("debug.log", "x\n");
    await addToGitignore(repo.root, "debug.log", false);
    assert.strictEqual(ignore(repo, ".gitignore"), "*.log\ndebug.log\n");
    await addToGitignore(repo.root, "debug.log", false);
    assert.strictEqual(ignore(repo, ".gitignore"), "*.log\ndebug.log\n", "no second line");
  });

  it("refuses a path outside the repository", async () => {
    await assert.rejects(addToGitignore(repo.root, "../outside.txt", false), /not inside the repository/);
    await assert.rejects(addToGitignore(repo.root, "", false), /not inside the repository/);
    assert.ok(!exists(repo, ".gitignore"));
  });
});
