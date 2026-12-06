import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  addWorktree,
  lockWorktree,
  parseWorktreeListPorcelain,
  pruneWorktrees,
  readWorktrees,
  removeWorktree,
  suggestedWorktreePath,
  unlockWorktree,
} from "../../src/gitWorktrees";
import { TempRepo } from "../helpers/tempRepo";

describe("gitWorktrees: porcelain 解析与路径建议", () => {
  it("能够解析主 worktree、分支、detached、bare、locked 和 prunable 状态", () => {
    const raw = [
      "worktree /repos/app",
      "HEAD 1111111111111111111111111111111111111111",
      "branch refs/heads/main",
      "",
      "worktree /repos/app-feat",
      "HEAD 2222222222222222222222222222222222222222",
      "branch refs/heads/feat/ui",
      "locked on external disk",
      "",
      "worktree /repos/app-detached",
      "HEAD 3333333333333333333333333333333333333333",
      "detached",
      "prunable gitdir file points to non-existent location",
      "",
      "worktree /repos/app.bare",
      "bare",
      "locked",
      "prunable",
      "",
    ].join("\r\n");

    const list = parseWorktreeListPorcelain(raw);
    assert.strictEqual(list.length, 4);

    assert.deepStrictEqual(list[0], {
      path: "/repos/app",
      head: "1111111111111111111111111111111111111111",
      branch: "main",
      detached: false,
      bare: false,
      locked: false,
      lockReason: undefined,
      prunable: false,
      prunableReason: undefined,
      isMain: true,
      isCurrent: false,
    });

    assert.strictEqual(list[1].branch, "feat/ui");
    assert.strictEqual(list[1].isMain, false);
    assert.strictEqual(list[1].locked, true);
    assert.strictEqual(list[1].lockReason, "on external disk");

    assert.strictEqual(list[2].branch, null);
    assert.strictEqual(list[2].detached, true);
    assert.strictEqual(list[2].prunable, true);
    assert.strictEqual(list[2].prunableReason, "gitdir file points to non-existent location");

    assert.strictEqual(list[3].bare, true);
    assert.strictEqual(list[3].locked, true);
    assert.strictEqual(list[3].lockReason, undefined);
    assert.strictEqual(list[3].prunable, true);
    assert.strictEqual(list[3].prunableReason, undefined);
  });

  it("空输出返回空列表", () => {
    assert.deepStrictEqual(parseWorktreeListPorcelain("   \n\n "), []);
  });

  it("suggestedWorktreePath 会清理分支名中的非法路径字符", () => {
    const repo = path.join(os.tmpdir(), "gitline-demo");
    const p = suggestedWorktreePath(repo, "feat/worktree ui");
    assert.strictEqual(path.dirname(p), path.dirname(path.resolve(repo)));
    assert.strictEqual(path.basename(p), "gitline-demo-feat-worktree-ui");
  });
});

describe("gitWorktrees: 真实仓库操作", function () {
  this.timeout(15_000);

  it("支持创建、列出、锁定/解锁、强制删除与清理 worktree", async () => {
    const repo = new TempRepo();
    const extraDirs: string[] = [];
    const mkTarget = (name: string): string => {
      const dir = path.join(os.tmpdir(), `gitline-wt-${Date.now()}-${Math.random().toString(36).slice(2)}-${name}`);
      extraDirs.push(dir);
      return dir;
    };

    try {
      repo.write("README.md", "hello\n");
      repo.commitAll("initial");
      repo.git("branch", "existing-branch");

      // 1. 新建分支 worktree
      const wtNew = mkTarget("new");
      await addWorktree(repo.root, { targetPath: wtNew, newBranch: "feat/wt-中文" });

      // 2. 检出已有分支 worktree
      const wtExisting = mkTarget("existing");
      await addWorktree(repo.root, { targetPath: wtExisting, branch: "existing-branch" });

      // 3. detached HEAD worktree
      const wtDetached = mkTarget("detached");
      await addWorktree(repo.root, { targetPath: wtDetached, detach: true });

      const fromMain = await readWorktrees(repo.root);
      assert.strictEqual(fromMain.length, 4);
      assert.strictEqual(fromMain[0].isMain, true);
      assert.strictEqual(fromMain[0].isCurrent, true);

      // 从联动 worktree 目录读取时，isCurrent 应指向该联动 worktree，而 isMain 仍为主 worktree
      const fromLinked = await readWorktrees(wtNew);
      const mainFromLinked = fromLinked.find((w) => w.isMain)!;
      const currentFromLinked = fromLinked.find((w) => w.isCurrent)!;
      assert.strictEqual(mainFromLinked.isCurrent, false);
      assert.strictEqual(currentFromLinked.isMain, false);
      assert.strictEqual(currentFromLinked.branch, "feat/wt-中文");

      // 锁定与解锁
      await lockWorktree(repo.root, wtNew, "keep for review");
      let afterLock = await readWorktrees(repo.root);
      const lockedWt = afterLock.find((w) => w.branch === "feat/wt-中文")!;
      assert.strictEqual(lockedWt.locked, true);
      assert.strictEqual(lockedWt.lockReason, "keep for review");

      // 未双重强制时删除已锁定 worktree 应当失败；传入 forceLocked=true 可删除
      await assert.rejects(() => removeWorktree(repo.root, wtNew, true, false));
      await unlockWorktree(repo.root, wtNew);
      afterLock = await readWorktrees(repo.root);
      assert.strictEqual(afterLock.find((w) => w.branch === "feat/wt-中文")!.locked, false);

      // 脏工作区：非强制失败，force=true 成功
      fs.writeFileSync(path.join(wtNew, "dirty.txt"), "dirty\n", "utf8");
      await assert.rejects(() => removeWorktree(repo.root, wtNew, false, false));
      await removeWorktree(repo.root, wtNew, true, false);

      // 锁定状态直接 forceLocked=true 删除
      await lockWorktree(repo.root, wtExisting);
      await removeWorktree(repo.root, wtExisting, true, true);

      // 目录被外部删除后，列表标记为 prunable，调用 pruneWorktrees 后清除
      fs.rmSync(wtDetached, { recursive: true, force: true });
      const withPrunable = await readWorktrees(repo.root);
      assert.strictEqual(withPrunable.length, 2);
      assert.strictEqual(withPrunable[1].detached, true);
      assert.strictEqual(withPrunable[1].prunable, true);

      await pruneWorktrees(repo.root);
      const finalList = await readWorktrees(repo.root);
      assert.strictEqual(finalList.length, 1);
      assert.strictEqual(finalList[0].isMain, true);
    } finally {
      for (const d of extraDirs) {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
      repo.dispose();
    }
  });
});
