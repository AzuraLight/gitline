// Context-menu item lists for commits, branches and stashes. Each entry only posts a message
// or calls an app action — the extension host does the actual git work.
(function (GV) {
  "use strict";

  GV.createMenus = function (app) {
    var UI = app.UI;
    var S = app.state;
    var post = app.post;
    var show = GV.contextMenu.show;

    /** The "Working changes" row: stash, the two discards (both confirmed by the host), Source Control. */
    function forWorking(x, y) {
      show(x, y, [
        { label: UI.workStash || "Stash…", run: function () { post("workStash", {}); } },
        "-",
        { label: UI.workDiscardAll || "Discard all changes to tracked files…", danger: true, run: function () { post("workDiscardAll", {}); } },
        { label: UI.workCleanUntracked || "Delete untracked files…", danger: true, run: function () { post("workClean", {}); } },
        "-",
        { label: UI.workOpenScm || "Source Control", run: function () { post("focusScm", {}); } },
      ]);
    }

    /**
     * A file in the working-changes pane, as VS Code's Source Control menu for one: open its diff,
     * the file, its committed version; stage or unstage it; discard (confirmed by the host);
     * .gitignore; then where the file lives and its paths. `f` is a row:
     * { path, status, orig, group } — `group` is the list git shows it in, which decides the actions.
     */
    function forWorkFile(f, x, y) {
      var group = f.group;
      var untracked = group === "untracked";
      var conflicted = group === "conflicted";
      // A file that is only new has no committed side, so no diff and no HEAD version.
      var items = [{ label: UI.openFileTitle || "Open file", run: function () { post("openWorkFile", { path: f.path }); } }];
      if (!untracked) {
        items.unshift({ label: UI.ctxOpenChanges || "Open Changes", run: function () { post("openWorkDiff", { path: f.path, group: group }); } });
        items.push({ label: UI.ctxOpenFileHead || "Open File (HEAD)", run: function () { post("openWorkFileHead", { path: f.path, oldPath: f.orig || "" }); } });
      }
      items.push("-");
      if (group === "staged") {
        items.push({ label: UI.ctxUnstageChanges || "Unstage Changes", run: function () { post("workUnstage", { paths: [f.path] }); } });
        items.push({ label: UI.workDiscardFile || "Discard changes", danger: true, run: function () { post("workDiscardFile", { path: f.path, group: group }); } });
      } else {
        // Staging a conflicted file is how git marks it resolved, as in Source Control.
        items.push({ label: UI.ctxStageChanges || "Stage Changes", run: function () { post("workStage", { paths: [f.path] }); } });
        if (!conflicted) {
          items.push({
            label: untracked ? (UI.workDeleteFile || "Delete file") : (UI.workDiscardFile || "Discard changes"),
            danger: true,
            run: function () { post("workDiscardFile", { path: f.path, group: group }); },
          });
        }
      }
      // Only a file git does not track can be ignored; for the others the line would do nothing.
      if (untracked || f.status === "A") {
        items.push("-", { label: UI.ctxAddToGitignore || "Add to .gitignore", run: function () { post("workAddToGitignore", { path: f.path, folder: false }); } });
      }
      items.push(
        "-",
        { label: UI.ctxRevealInOs || "Reveal in File Explorer", run: function () { post("revealWorkFileInExplorer", { path: f.path }); } },
        { label: UI.ctxRevealInExplorer || "Reveal in Explorer View", run: function () { post("revealWorkFile", { path: f.path }); } },
        "-",
        { label: UI.ctxCopyPath || "Copy Path", run: function () { post("copyWorkPath", { path: f.path, folder: false }); } },
        { label: UI.ctxCopyRelativePath || "Copy Relative Path", run: copy(f.path) }
      );
      show(x, y, items);
    }

    /**
     * A folder row: the same actions over every file under it. Stage / unstage send the paths in one
     * call; discard goes through the host's one confirmation for the lot (workDiscardFiles). The
     * folder itself is what .gitignore and the two reveals act on. `entries` are the files under it.
     */
    function forWorkFolder(folderPath, group, entries, x, y) {
      var paths = entries.map(function (f) { return f.path; });
      var conflicted = group === "conflicted";
      var items = group === "staged"
        ? [{ label: UI.ctxUnstageFolder || "Unstage Folder", run: function () { post("workUnstage", { paths: paths }); } }]
        : [{ label: UI.ctxStageFolder || "Stage Folder", run: function () { post("workStage", { paths: paths }); } }];
      if (!conflicted) {
        items.push({
          label: UI.ctxDiscardFolder || "Discard Changes in Folder",
          danger: true,
          run: function () {
            post("workDiscardFiles", { items: entries.map(function (f) { return { path: f.path, group: f.group }; }) });
          },
        });
      }
      // A folder's line ends with a slash, so the whole folder is ignored, not a file of that name.
      if (group === "unstaged" && entries.every(function (f) { return f.group === "untracked"; })) {
        items.push("-", { label: UI.ctxAddToGitignore || "Add to .gitignore", run: function () { post("workAddToGitignore", { path: folderPath, folder: true }); } });
      }
      items.push(
        "-",
        { label: UI.ctxRevealInOs || "Reveal in File Explorer", run: function () { post("revealWorkFileInExplorer", { path: folderPath, folder: true }); } },
        { label: UI.ctxRevealInExplorer || "Reveal in Explorer View", run: function () { post("revealWorkFile", { path: folderPath, folder: true }); } },
        "-",
        { label: UI.ctxCopyPath || "Copy Path", run: function () { post("copyWorkPath", { path: folderPath, folder: true }); } },
        { label: UI.ctxCopyRelativePath || "Copy Relative Path", run: copy(folderPath) }
      );
      show(x, y, items);
    }

    /**
     * 提交/对比/贮藏详情面板中的单个变更文件右键菜单：
     * 打开差异、打开对应版本/工作区文件、按文件筛选提交图、从提交恢复、在资源管理器中显示、复制路径。
     */
    function forDetailFile(f, ctx, x, y) {
      var mode = (ctx && ctx.mode) || "commit";
      var deleted = f.status === "D";
      var diffMsg = mode === "stash"
        ? { type: "openStashFileDiff", data: { hash: ctx.hash, path: f.path, oldPath: f.oldPath || "" } }
        : mode === "compare"
          ? { type: "openCompareFileDiff", data: { a: ctx.a, b: ctx.b, path: f.path, status: f.status || "M", oldPath: f.oldPath || "" } }
          : { type: "openFileDiff", data: { hash: ctx.hash, path: f.path, status: f.status || "M", oldPath: f.oldPath || "" } };

      var revArgs = deleted
        ? (mode === "compare"
            ? { rev: ctx.a, path: f.path, parent: false }
            : mode === "stash"
              ? { rev: ctx.hash + "^1", path: f.path, parent: false }
              : { rev: ctx.hash, path: f.path, parent: true })
        : { rev: mode === "compare" ? ctx.b : ctx.hash, path: f.path, parent: false };

      var items = [
        { label: UI.ctxOpenChanges || "Open Changes", run: function () { post(diffMsg.type, diffMsg.data); } },
        {
          label: deleted ? (UI.ctxOpenFilePrevious || "Open File (Previous Revision)") : (UI.ctxOpenFileAtCommit || "Open File (Revision)"),
          run: function () { post("openDetailFileAtRev", revArgs); },
        },
        { label: UI.openFileTitle || "Open file", run: function () { post("openDetailWorkFile", { path: f.path }); } },
        "-",
        S.pathFilter === f.path
          ? { label: UI.clearFilterTitle || "Clear file filter", run: function () { if (app.actions && app.actions.filterByPath) app.actions.filterByPath(""); } }
          : { label: UI.ctxFileHistory || "Filter Graph by File", run: function () { if (app.actions && app.actions.filterByPath) app.actions.filterByPath(f.path); } },
      ];

      if (mode === "commit") {
        items.push(
          "-",
          deleted
            ? { label: UI.ctxRestoreDeletedFile || "Restore Deleted File…", run: function () { post("restoreCommitFile", { hash: ctx.hash, path: f.path, parent: true }); } }
            : { label: UI.ctxRestoreFile || "Checkout File from This Commit…", run: function () { post("restoreCommitFile", { hash: ctx.hash, path: f.path, parent: false }); } }
        );
      }

      items.push(
        "-",
        { label: UI.ctxRevealInOs || "Reveal in File Explorer", run: function () { post("revealDetailFileInOs", { path: f.path, folder: false }); } },
        { label: UI.ctxRevealInExplorer || "Reveal in Explorer View", run: function () { post("revealDetailFileInExplorer", { path: f.path, folder: false }); } },
        "-",
        { label: UI.ctxCopyPath || "Copy Path", run: function () { post("copyDetailPath", { path: f.path }); } },
        { label: UI.ctxCopyRelativePath || "Copy Relative Path", run: copy(f.path) }
      );
      show(x, y, items);
    }

    /** 详情面板树形视图中文件夹行的右键菜单：按目录筛选、展开/折叠全部、定位与复制路径。 */
    function forDetailFolder(folderPath, ctx, x, y) {
      var items = [
        S.pathFilter === folderPath
          ? { label: UI.clearFilterTitle || "Clear file filter", run: function () { if (app.actions && app.actions.filterByPath) app.actions.filterByPath(""); } }
          : { label: UI.ctxFilterByFolder || "Filter Graph by Folder", run: function () { if (app.actions && app.actions.filterByPath) app.actions.filterByPath(folderPath); } },
        "-",
        { label: UI.ctxExpandAll || "Expand All", run: function () { if (ctx && ctx.expandAll) ctx.expandAll(); } },
        { label: UI.ctxCollapseAll || "Collapse All", run: function () { if (ctx && ctx.collapseAll) ctx.collapseAll(); } },
        "-",
        { label: UI.ctxRevealInOs || "Reveal in File Explorer", run: function () { post("revealDetailFileInOs", { path: folderPath, folder: true }); } },
        { label: UI.ctxRevealInExplorer || "Reveal in Explorer View", run: function () { post("revealDetailFileInExplorer", { path: folderPath, folder: true }); } },
        "-",
        { label: UI.ctxCopyPath || "Copy Path", run: function () { post("copyDetailPath", { path: folderPath }); } },
        { label: UI.ctxCopyRelativePath || "Copy Relative Path", run: copy(folderPath) },
      ];
      show(x, y, items);
    }

    /** 详情面板变更区域空白处的右键菜单：切换列表/树视图、展开/折叠、打开 Patch 视图与复制 SHA。 */
    function forDetailArea(ctx, x, y) {
      var mode = (ctx && ctx.mode) || "commit";
      var isTree = ctx && ctx.fileView === "tree";
      var items = [
        {
          label: isTree ? (UI.fileViewAsList || "View as list") : (UI.fileViewAsTree || "View as tree"),
          run: function () { if (ctx && ctx.toggleFileView) ctx.toggleFileView(); },
        },
      ];
      if (isTree && ctx && ctx.hasFolders) {
        items.push(
          { label: UI.ctxExpandAll || "Expand All", run: function () { if (ctx.expandAll) ctx.expandAll(); } },
          { label: UI.ctxCollapseAll || "Collapse All", run: function () { if (ctx.collapseAll) ctx.collapseAll(); } }
        );
      }
      if (mode === "commit" && ctx && ctx.hash) {
        items.push(
          "-",
          { label: UI.openGitShow || "Open patch view", run: function () { post("openCommitPatch", { hash: ctx.hash }); } },
          { label: UI.ctxCopySha || "Copy SHA", run: copy(ctx.hash) }
        );
      } else if (mode === "compare" && ctx && ctx.a && ctx.b) {
        items.push(
          "-",
          { label: UI.openGitShow || "Open patch view", run: function () { post("openComparePatch", { a: ctx.a, b: ctx.b }); } }
        );
      }
      if (S.pathFilter) {
        items.push(
          "-",
          { label: UI.clearFilterTitle || "Clear file filter", run: function () { if (app.actions && app.actions.filterByPath) app.actions.filterByPath(""); } }
        );
      }
      show(x, y, items);
    }

    function commitAction(action, hash) {
      return function () { post("commitAction", { action: action, hash: hash }); };
    }
    function branchAction(action, branch) {
      return function () { post("branchAction", { action: action, branch: branch }); };
    }
    function stashAction(action, ref) {
      return function () { post("stashAction", { action: action, hash: ref }); };
    }
    function copy(text) {
      return function () { post("copyText", { text: text }); };
    }

    function compareItems(c) {
      var items = [];
      if (S.markedHash && S.markedHash !== c.hash) {
        items.push(
          { label: UI.ctxCompareWithMarkedFiles || "Compare with marked → files", run: function () { app.actions.compareWithMarked(c.hash); } },
          { label: UI.ctxCompareWithMarkedDiff || "Compare with marked → patch", run: function () { post("openComparePatch", { a: S.markedHash, b: c.hash }); } }
        );
      }
      if (S.markedHash === c.hash) {
        items.push({ label: UI.ctxUnmarkCompare || "Unmark compare base", run: function () { app.actions.setMarked(""); } });
      } else {
        items.push({ label: UI.ctxMarkForCompare || "Mark for compare", run: function () { app.actions.setMarked(c.hash); } });
      }
      return items;
    }

    function forCommit(c, x, y) {
      var h = c.hash;
      var items = [
        { label: UI.ctxOpenCommitInBrowser || "Open commit in browser", run: function () { post("openInBrowser", { kind: "commit", hash: h }); } },
        "-",
        { label: "Checkout (detached)", run: commitAction("checkout-detached", h) },
        { label: "Create branch here…", run: function () { post("createBranchAt", { hash: h }); } },
        { label: "Create tag here…", run: function () { post("createTagAt", { hash: h }); } },
        { label: UI.ctxCreateWorktreeHere || "Create worktree here…", run: function () { post("createWorktree", { ref: h }); } },
        "-",
        { label: "Cherry-pick", run: commitAction("cherry-pick", h) },
        { label: "Revert", run: commitAction("revert", h) },
        { label: "Merge into current", run: commitAction("merge-commit", h) },
        { label: "Rebase current onto", run: commitAction("rebase-onto", h) },
        "-",
        { label: "Reset — soft", run: commitAction("reset-soft", h) },
        { label: "Reset — mixed", run: commitAction("reset-mixed", h) },
        { label: "Reset — hard", danger: true, run: commitAction("reset-hard", h) },
        "-",
      ].concat(compareItems(c), [
        "-",
        { label: UI.ctxRebaseFromHere || "Interactive rebase from here…", run: function () { app.actions.startRebase(h); } },
        "-",
        { label: "Copy SHA", run: copy(h) },
        { label: "Copy message", run: copy(c.subject || "") },
        { label: "Open patch view", run: function () { post("openCommitPatch", { hash: h }); } },
      ]);
      show(x, y, items);
    }

    function forLocalBranch(name, isCurrent, x, y) {
      var items = isCurrent ? [] : [{ label: "Checkout", run: branchAction("branch-checkout", name) }];
      show(x, y, items.concat([
        { label: UI.ctxOpenBranchInBrowser || "Open branch in browser", run: function () { post("openInBrowser", { kind: "branch", branch: name }); } },
        "-",
        { label: "Merge into current", run: branchAction("branch-merge-into-current", name) },
        { label: "Rebase current onto", run: branchAction("branch-rebase-current-onto", name) },
        "-",
        { label: "Push", run: branchAction("branch-push", name) },
        { label: "Force push (with lease)", danger: true, run: branchAction("branch-push-force", name) },
        { label: "Rename…", run: function () { post("renameBranch", { branch: name }); } },
        { label: UI.ctxCreateWorktree || "Create worktree…", run: function () { post("createWorktree", { ref: name }); } },
        "-",
        { label: "Delete", danger: true, run: branchAction("branch-delete", name) },
        { label: "Force delete", danger: true, run: branchAction("branch-delete-force", name) },
        "-",
        { label: "Copy name", run: copy(name) },
        { label: "Save current view as default", run: app.actions.saveViewAsDefault },
      ]));
    }

    function forRemoteBranch(name, x, y) {
      show(x, y, [
        { label: UI.ctxOpenBranchInBrowser || "Open branch in browser", run: function () { post("openInBrowser", { kind: "branch", branch: name }); } },
        "-",
        { label: "Create local branch tracking this", run: branchAction("branch-checkout-remote", name) },
        { label: "Fetch", run: branchAction("branch-fetch", name) },
        { label: "Merge into current", run: branchAction("branch-merge-into-current", name) },
        "-",
        { label: "Delete on remote", danger: true, run: branchAction("branch-delete-remote", name) },
        "-",
        { label: "Copy name", run: copy(name) },
        { label: "Save current view as default", run: app.actions.saveViewAsDefault },
      ]);
    }

    function forStash(st, x, y) {
      show(x, y, [
        { label: "Apply", run: stashAction("stash-apply", st.ref) },
        { label: "Pop", run: stashAction("stash-pop", st.ref) },
        { label: "Drop", danger: true, run: stashAction("stash-drop", st.ref) },
        "-",
        { label: "Copy ref", run: copy(st.ref) },
      ]);
    }

    /** Worktree 项的右键/更多操作菜单。 */
    function forWorktree(wt, x, y, onDone) {
      function act(type, extra) {
        return function () {
          if (onDone) onDone();
          post(type, extra);
        };
      }
      var items = [];
      if (!wt.isCurrent && !wt.bare && !wt.prunable) {
        items.push({ label: UI.worktreeSwitchHere || "Switch to worktree in Gitline", run: act("selectWorktree", { path: wt.path }) });
      }
      if (!wt.prunable) {
        if (items.length) items.push("-");
        items.push(
          { label: UI.worktreeOpenNewWindow || "Open in New Window", run: act("openWorktreeWindow", { path: wt.path, newWindow: true }) },
          { label: UI.worktreeOpenCurrentWindow || "Open in Current Window", run: act("openWorktreeWindow", { path: wt.path, newWindow: false }) },
          { label: UI.worktreeOpenTerminal || "Open Terminal Here", run: act("openWorktreeTerminal", { path: wt.path }) },
          { label: UI.worktreeRevealOs || "Reveal in File Explorer", run: act("revealWorktreeInOs", { path: wt.path }) }
        );
      }
      if (items.length) items.push("-");
      items.push({ label: UI.ctxCopyPath || "Copy Path", run: act("copyText", { text: wt.path }) });
      if (!wt.isMain) {
        items.push("-");
        if (!wt.bare && !wt.prunable) {
          if (wt.locked) {
            items.push({ label: UI.worktreeUnlock || "Unlock worktree", run: act("unlockWorktree", { path: wt.path }) });
          } else {
            items.push({ label: UI.worktreeLock || "Lock worktree…", run: act("lockWorktree", { path: wt.path }) });
          }
        }
        items.push({ label: UI.worktreeRemove || "Remove worktree…", danger: true, run: act("removeWorktree", { path: wt.path }) });
      }
      show(x, y, items);
    }

    return {
      forWorking: forWorking,
      forWorkFile: forWorkFile,
      forWorkFolder: forWorkFolder,
      forDetailFile: forDetailFile,
      forDetailFolder: forDetailFolder,
      forDetailArea: forDetailArea,
      forCommit: forCommit,
      forLocalBranch: forLocalBranch,
      forRemoteBranch: forRemoteBranch,
      forStash: forStash,
      forWorktree: forWorktree,
    };
  };
})(window.GV = window.GV || {});
