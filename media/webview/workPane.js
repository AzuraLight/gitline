// "Working changes" in the detail pane (1.9.0): a commit message that starts as one line and grows
// with its text, then "Staged Changes" and "Changes" (untracked files included) as folder trees in a
// scrolling list, each file with stage, unstage and discard — laid out like VS Code's Source Control
// view. The host does the git work (workTreePanel.ts); every write answers with workFiles + a graph
// reload, and the pane stays open through that reload with the message being typed kept.
(function (GV) {
  "use strict";
  var u = GV.util;
  var WORK = ":working"; // S.currentHash while this pane is shown

  GV.WORK_SELECTION = WORK;

  var INDENT_PX = 16;    // one tree level: a folder row's twisty (10px) plus its gap (6px)
  var BASE_PAD_PX = 7;   // a root row's left padding, as in .gv-file-row

  // The AI button's sparkles (like the icons VS Code uses for AI actions): two four-pointed stars.
  var ICON_AI = "<svg width=\"14\" height=\"14\" viewBox=\"0 0 16 16\" aria-hidden=\"true\" fill=\"currentColor\">" +
    "<path d=\"M6.2 1.6l.9 2.5 2.5.9-2.5.9-.9 2.5-.9-2.5L2.8 5l2.5-.9.9-2.5Z\"/>" +
    "<path d=\"M11.6 7.6l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1Z\"/></svg>";

  GV.createWorkPane = function (app, detailPane, menus) {
    var UI = app.UI;
    var S = app.state;
    var draft = { message: "", amend: false, savedMessage: "" }; // savedMessage: typed text before Amend filled it
    var files = null;
    var busy = false;
    var aiBusy = false;
    var collapsed = {}; // "group|folder path" → true while collapsed; survives redraws

    function isOpen() { return S.currentHash === WORK; }

    function show() {
      S.currentHash = WORK;
      S.compareTarget = "";
      detailPane.setContent(
        "<div class=\"gv-work-commit\">" +
          "<textarea id=\"work-message\" class=\"gv-work-message\" rows=\"1\" spellcheck=\"true\" aria-label=\"" +
            u.esc(UI.rebaseMessageAria || "Commit message") + "\" placeholder=\"" +
            u.esc(UI.workMessagePlaceholder || "Commit message") + "\"></textarea>" +
          "<div class=\"gv-work-commit__row\">" +
            "<label class=\"gv-work-amend\"><input type=\"checkbox\" id=\"work-amend\" /> " + u.esc(UI.workAmend || "Amend last commit") + "</label>" +
            "<span class=\"gv-work-commit__actions\">" +
              // The AI button sits immediately left of Commit.
              "<button type=\"button\" class=\"gv-work-ai\" id=\"btn-work-ai\" title=\"" +
                u.esc(UI.workGenerateMessageTitle || "Generate commit message with AI") + "\" aria-label=\"" +
                u.esc(UI.workGenerateMessageTitle || "Generate commit message with AI") + "\">" +
                ICON_AI +
              "</button>" +
              "<button type=\"button\" class=\"gv-rebase-btn gv-rebase-btn--primary\" id=\"btn-work-commit\">" + u.esc(UI.workCommit || "Commit") + "</button>" +
            "</span>" +
          "</div>" +
          "<div id=\"work-error\" class=\"gv-work-error\" role=\"alert\" hidden></div>" +
          "<div id=\"work-notice\" class=\"gv-work-notice\" role=\"status\" hidden></div>" +
          "<div id=\"work-hint\" class=\"gv-work-hint\" role=\"status\" hidden></div>" +
        "</div>" +
        "<div id=\"work-groups\" class=\"gv-work-groups\"><p class=\"gv-detail-files-loading\">" + u.esc(UI.loading || "Loading…") + "</p></div>",
        false);
      var ta = document.getElementById("work-message");
      var amend = document.getElementById("work-amend");
      ta.value = draft.message;
      growMessage(ta);
      // Measured again once the pane has its width (it may have been folded away when opened).
      window.requestAnimationFrame(function () { growMessage(ta); });
      watchWidth(ta);
      amend.checked = draft.amend;
      ta.addEventListener("input", function () { draft.message = ta.value; growMessage(ta); updateCommitButton(); });
      ta.addEventListener("keydown", function (ev) {
        // Ctrl/Cmd+Enter commits, as in VS Code's Source Control box.
        if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
          ev.preventDefault();
          doCommit();
        }
      });
      amend.addEventListener("change", function () {
        draft.amend = amend.checked;
        if (draft.amend) {
          draft.savedMessage = draft.message;
          app.post("requestAmendMessage", {});
        } else {
          draft.message = draft.savedMessage;
          ta.value = draft.message;
          growMessage(ta);
          showError(""); // the "already pushed" warning was about amending
        }
        updateCommitButton();
      });
      bind("btn-work-commit", doCommit);
      bind("btn-work-ai", generateMessage);
      updateCommitButton();
      setAiBusy(aiBusy); // the pane may be reopened while a request runs
      if (files) renderGroups();
      app.post("requestWorkFiles", {});
    }

    /**
     * "Generate commit message": the panel asks the model (VS Code's language model API) from the
     * working changes; the answer lands in the box to be edited, never straight into a commit.
     */
    function generateMessage() {
      if (aiBusy) return;
      setAiBusy(true);
      showError("");
      showHint("");
      app.post("workGenerateMessage", {});
    }

    function setAiBusy(b) {
      aiBusy = b;
      var btn = document.getElementById("btn-work-ai");
      if (!btn) return;
      btn.disabled = b;
      btn.classList.toggle("gv-work-ai--busy", b);
      btn.setAttribute("aria-busy", String(b));
    }

    /** The model's message: replaces whatever the box held (as VS Code's own box does), then edit it. */
    function applyGeneratedMessage(message) {
      setAiBusy(false);
      if (!isOpen()) {
        // The pane was closed meanwhile: keep it for when it opens again.
        draft.message = message;
        return;
      }
      draft.message = message;
      var ta = document.getElementById("work-message");
      if (ta) {
        ta.value = message;
        growMessage(ta);
      }
      updateCommitButton();
    }

    /** The message box starts as one line and grows with the text, up to what the stylesheet allows. */
    function growMessage(ta) {
      if (!ta) return;
      ta.style.height = "auto";
      // 0 when the pane is not laid out (a hidden preview): keep the one-line height then.
      if (ta.scrollHeight > 0) ta.style.height = (ta.scrollHeight + 2) + "px";
    }

    /**
     * The pane also changes width without the window resizing (a splitter drag, the branch list
     * appearing), which re-wraps the text: measure again when — and only when — the width moved,
     * or our own height change would keep firing this.
     */
    function watchWidth(ta) {
      if (!ta || typeof ResizeObserver === "undefined") return;
      var width = ta.clientWidth;
      var pending = false;
      var ro = new ResizeObserver(function () {
        if (pending || ta.clientWidth === width) return;
        pending = true;
        width = ta.clientWidth;
        window.requestAnimationFrame(function () { pending = false; growMessage(ta); });
      });
      ro.observe(ta);
    }

    function bind(id, fn) {
      var b = document.getElementById(id);
      if (b) b.addEventListener("click", fn);
    }

    function updateCommitButton() {
      var b = document.getElementById("btn-work-commit");
      if (!b) return;
      b.disabled = busy || !draft.message.trim();
      b.textContent = draft.amend ? (UI.workAmendButton || "Amend") : (UI.workCommit || "Commit");
    }

    function doCommit() {
      if (busy || !draft.message.trim()) return;
      setBusy(true);
      showError("");
      app.post("workCommit", { message: draft.message, amend: draft.amend });
    }

    function setBusy(b) {
      busy = b;
      updateCommitButton();
    }

    function showError(message) {
      var el = document.getElementById("work-error");
      if (!el) return;
      el.textContent = message || "";
      u.setHidden(el, !message);
    }

    /** A short confirmation that needs no action, e.g. "Added src/api/ to .gitignore." — it fades by itself. */
    var noticeTimer = null;
    function showNotice(message) {
      var el = document.getElementById("work-notice");
      if (!el) return;
      el.textContent = message || "";
      u.setHidden(el, !message);
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = message ? setTimeout(function () {
        noticeTimer = null;
        if (document.getElementById("work-notice") === el) u.setHidden(el, true);
      }, 4000) : null;
    }

    /**
     * Advice next to the box (why there is no AI message, e.g. no model signed in). It is not a git
     * error: it reads as a hint and goes away with the next action.
     */
    var hintTimer = null;
    function showHint(message) {
      var el = document.getElementById("work-hint");
      if (!el) return;
      el.textContent = message || "";
      u.setHidden(el, !message);
      if (hintTimer) clearTimeout(hintTimer);
      hintTimer = message
        ? setTimeout(function () {
            hintTimer = null;
            var again = document.getElementById("work-hint");
            if (again === el) u.setHidden(el, true);
          }, 12000)
        : null;
    }

    // ---- File groups ---------------------------------------------------------------------------

    /** One row's data; `group` is where git lists the file, which is what a stage / discard acts on. */
    function entriesOf(list, group) {
      return (list || []).map(function (f) {
        return { path: f.path, status: f.status, orig: f.orig, group: group };
      });
    }

    /**
     * As in Source Control: merge conflicts, then "Staged Changes", then "Changes" — untracked files
     * belong to "Changes", where they are marked "U" (VS Code lists them the same way).
     */
    function groups() {
      var f = files || {};
      return [
        { key: "conflicted", label: UI.workConflicted || "Merge Changes", action: null, entries: entriesOf(f.conflicted, "conflicted") },
        { key: "staged", label: UI.workStaged || "Staged Changes", action: "unstage", entries: entriesOf(f.staged, "staged") },
        { key: "unstaged", label: UI.workUnstaged || "Changes", action: "stage",
          entries: entriesOf(f.unstaged, "unstaged").concat(entriesOf(f.untracked, "untracked")) },
      ];
    }

    function actionButton(cls, text, title, fn) {
      var b = u.el("button", "gv-work-act " + cls, text);
      b.type = "button";
      b.title = title;
      b.setAttribute("aria-label", title);
      b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(); });
      return b;
    }

    function indent(row, depth) {
      row.style.paddingLeft = (BASE_PAD_PX + depth * INDENT_PX) + "px";
    }

    /**
     * Discard from one row or a whole folder. Each file carries the group git lists it in — a
     * folder in "Changes" can hold both modified and untracked files, and they discard differently.
     */
    function discardButton(entries, untrackedOnly) {
      var title = (untrackedOnly ? UI.workDeleteFile : UI.workDiscardFile) || "Discard changes";
      return actionButton("gv-work-act--discard", "↺", title, function () {
        if (entries.length === 1) {
          app.post("workDiscardFile", { path: entries[0].path, group: entries[0].group });
        } else {
          app.post("workDiscardFiles", {
            items: entries.map(function (f) { return { path: f.path, group: f.group }; }),
          });
        }
      });
    }

    // The row's leading file-type icon opens the file itself; the row opens its diff.
    // Outline (stroke), not a filled page: it sits next to the badges, which are all glyphs.
    var ICON_FILE = "<svg width=\"13\" height=\"13\" viewBox=\"0 0 16 16\" aria-hidden=\"true\" fill=\"none\"" +
      " stroke=\"currentColor\" stroke-width=\"1.2\" stroke-linecap=\"round\" stroke-linejoin=\"round\">" +
      "<path d=\"M4.6 1.9h4.2l3.6 3.7v8.5a.5.5 0 0 1-.5.5H4.6a.5.5 0 0 1-.5-.5V2.4a.5.5 0 0 1 .5-.5Z\"/>" +
      "<path d=\"M8.6 2.1v3.7h3.7\"/></svg>";

    /** Opens the file in the working tree, whatever group lists it. */
    function openFileButton(f) {
      var b = u.el("button", "gv-work-act gv-work-act--open");
      b.type = "button";
      b.title = UI.openFileTitle || "Open file";
      b.setAttribute("aria-label", b.title);
      b.innerHTML = ICON_FILE;
      b.addEventListener("click", function (ev) {
        ev.stopPropagation();
        app.post("openWorkFile", { path: f.path });
      });
      return b;
    }

    function fileRow(f, depth) {
      var untracked = f.group === "untracked";
      var badge = untracked ? "U" : f.status;
      // Untracked files are new ones, so their row and badge are green, as in Source Control.
      var li = u.el("li", "gv-file-row gv-work-file gv-file-row--" + (untracked ? "A" : f.status));
      li.tabIndex = 0;
      li.dataset.path = f.path;
      li.dataset.depth = String(depth);
      li.setAttribute("role", "treeitem");
      li.setAttribute("aria-level", String(depth + 1));
      indent(li, depth);
      li.appendChild(u.el("span", "gv-file-badge", badge));
      // The tree's folder rows carry the folders, so a row shows its name; the tooltip has the path.
      var name = f.path.slice(f.path.lastIndexOf("/") + 1);
      var p = u.el("span", "gv-file-path gv-work-path");
      p.appendChild(u.el("span", "gv-work-path__name", name));
      p.title = f.orig ? f.orig + "  →  " + f.path : f.path;
      li.appendChild(p);
      var acts = u.el("span", "gv-work-acts");
      // The open-file icon leads the row's actions (they all appear on hover): open, then the
      // git actions — unstaged rows discard then stage, staged rows unstage then discard.
      acts.appendChild(openFileButton(f));
      if (f.group === "staged") {
        acts.appendChild(actionButton("gv-work-act--unstage", "−", UI.workUnstageFile || "Unstage", function () { app.post("workUnstage", { paths: [f.path] }); }));
        acts.appendChild(discardButton([f], false));
      } else if (f.group !== "conflicted") {
        acts.appendChild(discardButton([f], f.group === "untracked"));
        acts.appendChild(actionButton("gv-work-act--stage", "+", UI.workStageFile || "Stage", function () { app.post("workStage", { paths: [f.path] }); }));
      }
      li.appendChild(acts);
      function open() { app.post("openWorkDiff", { path: f.path, group: f.group }); }
      li.addEventListener("click", open);
      li.addEventListener("contextmenu", function (ev) {
        ev.preventDefault();
        menus.forWorkFile(f, ev.clientX, ev.clientY);
      });
      li.addEventListener("keydown", function (ev) {
        if (ev.target !== li) return; // a key on a row button is that button's
        if (ev.key === "Enter") { ev.preventDefault(); open(); }
        else if (ev.key === " " && f.group !== "conflicted") {
          ev.preventDefault();
          app.post(f.group === "staged" ? "workUnstage" : "workStage", { paths: [f.path] });
        } else if (ev.key === "ContextMenu" || (ev.shiftKey && ev.key === "F10")) {
          ev.preventDefault();
          var r = li.getBoundingClientRect();
          menus.forWorkFile(f, r.left + 40, r.top + r.height);
        }
      });
      return li;
    }

    function setFolderOpen(row, open) {
      if (open) delete collapsed[row.dataset.key];
      else collapsed[row.dataset.key] = true;
      row.setAttribute("aria-expanded", String(open));
      var next = row.nextElementSibling;
      var depth = Number(row.dataset.depth);
      // Show / hide every following row that is deeper than this folder; nested collapsed folders stay shut.
      var hiddenUnder = Infinity;
      while (next && Number(next.dataset.depth) > depth) {
        var d = Number(next.dataset.depth);
        if (d <= hiddenUnder) hiddenUnder = Infinity;
        next.hidden = !open || d > hiddenUnder;
        if (open && next.classList.contains("gv-tree-folder") && collapsed[next.dataset.key] && hiddenUnder === Infinity) hiddenUnder = d;
        next = next.nextElementSibling;
      }
    }

    /** Every file under `node`, so a folder's +/− acts on all of them. */
    function filesUnder(node) {
      return node.children.reduce(function (all, child) {
        return all.concat(child.type === "folder" ? filesUnder(child) : [child.file]);
      }, []);
    }

    function folderRow(node, group, depth) {
      var row = u.el("li", "gv-tree-folder");
      // The same folder can be in two groups (staged and changed): its state is per group.
      row.dataset.key = group.key + "|" + node.path;
      row.dataset.depth = String(depth);
      row.tabIndex = 0;
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-level", String(depth + 1));
      row.title = node.path;
      indent(row, depth);
      row.appendChild(u.el("span", "gv-tree-twisty"));
      row.appendChild(u.el("span", "gv-tree-name", node.name));
      // As in Source Control: a folder stages / unstages / discards everything under it.
      var acts = u.el("span", "gv-work-acts");
      if (group.action) {
        var entries = filesUnder(node);
        if (group.action === "unstage") {
          acts.appendChild(actionButton("gv-work-act--unstage", "−", UI.workUnstageFile || "Unstage", function () {
            app.post("workUnstage", { paths: entries.map(function (f) { return f.path; }) });
          }));
          acts.appendChild(discardButton(entries, false));
        } else {
          acts.appendChild(discardButton(entries, false));
          acts.appendChild(actionButton("gv-work-act--stage", "+", UI.workStageFile || "Stage", function () {
            app.post("workStage", { paths: entries.map(function (f) { return f.path; }) });
          }));
        }
      }
      row.appendChild(acts);
      function toggle() { setFolderOpen(row, row.getAttribute("aria-expanded") !== "true"); }
      row.addEventListener("click", toggle);
      row.addEventListener("contextmenu", function (ev) {
        ev.preventDefault();
        menus.forWorkFolder(node.path, group.key, filesUnder(node), ev.clientX, ev.clientY);
      });
      row.addEventListener("keydown", function (ev) {
        var open = row.getAttribute("aria-expanded") === "true";
        if (ev.key === "ContextMenu" || (ev.shiftKey && ev.key === "F10")) {
          ev.preventDefault();
          var r = row.getBoundingClientRect();
          menus.forWorkFolder(node.path, group.key, filesUnder(node), r.left + 40, r.top + r.height);
          return;
        }
        if (ev.key === "Enter" || ev.key === " ") toggle();
        else if (ev.key === "ArrowRight" && !open) setFolderOpen(row, true);
        else if (ev.key === "ArrowLeft" && open) setFolderOpen(row, false);
        else return;
        ev.preventDefault();
      });
      return row;
    }

    /** Depth-first rows; collapse is applied afterwards so nested state is honoured. */
    function appendNodes(list, nodes, group, depth) {
      nodes.forEach(function (node) {
        if (node.type === "folder") {
          list.appendChild(folderRow(node, group, depth));
          appendNodes(list, node.children, group, depth + 1);
          return;
        }
        list.appendChild(fileRow(node.file, depth));
      });
    }

    function renderTree(list, group) {
      appendNodes(list, GV.fileTree.buildFileTree(group.entries), group, 0);
      list.querySelectorAll(".gv-tree-folder").forEach(function (row) {
        row.setAttribute("aria-expanded", String(!collapsed[row.dataset.key]));
      });
      // Outermost collapsed folders first; setFolderOpen keeps nested ones shut as well.
      list.querySelectorAll(".gv-tree-folder").forEach(function (row) {
        if (collapsed[row.dataset.key] && !row.hidden) setFolderOpen(row, false);
      });
    }

    function groupSection(group) {
      if (!group.entries.length) return null;
      var sec = u.el("section", "gv-work-group gv-work-group--" + group.key);
      var head = u.el("div", "gv-detail-files-head");
      head.appendChild(u.el("span", "gv-detail-files-label", group.label + " · " + group.entries.length));
      var acts = u.el("span", "gv-detail-files-actions");
      if (group.action === "unstage") {
        acts.appendChild(actionButton("gv-work-act--unstage", "−", UI.workUnstageAll || "Unstage all", function () { app.post("workUnstageAll", {}); }));
      } else if (group.action === "stage") {
        acts.appendChild(actionButton("gv-work-act--stage", "+", UI.workStageGroup || "Stage all", function () {
          app.post("workStage", { paths: group.entries.map(function (f) { return f.path; }) });
        }));
      }
      head.appendChild(acts);
      sec.appendChild(head);
      if (group.key === "conflicted") sec.appendChild(u.el("p", "gv-work-note", UI.workConflictNote || "Resolve these in the editor, then stage them."));
      var list = u.el("ul", "gv-detail-files gv-detail-files--tree");
      list.setAttribute("role", "tree");
      list.setAttribute("aria-label", group.label);
      renderTree(list, group);
      sec.appendChild(list);
      return sec;
    }

    function renderGroups() {
      var box = document.getElementById("work-groups");
      if (!box || !files) return;
      var focusedPath = document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute("data-path") : null;
      box.textContent = "";
      var any = false;
      groups().forEach(function (g) {
        var sec = groupSection(g);
        if (sec) { box.appendChild(sec); any = true; }
      });
      if (!any) box.appendChild(u.el("p", "gv-detail-hint", UI.workClean || "No changes — the working tree is clean."));
      // After a stage / unstage the row moves to another group: keep the keyboard on it.
      if (focusedPath) {
        var again = Array.prototype.find.call(box.querySelectorAll(".gv-work-file"), function (el) { return el.dataset.path === focusedPath; });
        if (again) again.focus();
      }
    }

    return {
      isOpen: isOpen,
      show: show,
      setFiles: function (d) {
        if (d.root && S.workRoot && d.root !== S.workRoot) return; // from the repository before a switch
        files = d.files || { staged: [], unstaged: [], untracked: [], conflicted: [] };
        if (isOpen()) renderGroups();
      },
      setAmendMessage: function (d) {
        if (!isOpen() || !draft.amend) return;
        draft.message = d.message || "";
        var ta = document.getElementById("work-message");
        if (ta) { ta.value = draft.message; growMessage(ta); }
        if (d.pushed) showError(UI.workAmendPushed || "The last commit is already pushed: amending it means a force push.");
        updateCommitButton();
      },
      committed: function () {
        draft = { message: "", amend: false, savedMessage: "" };
        var ta = document.getElementById("work-message");
        if (ta) { ta.value = ""; growMessage(ta); }
        var amend = document.getElementById("work-amend");
        if (amend) amend.checked = false;
        setBusy(false);
        updateCommitButton();
      },
      error: function (message) {
        setBusy(false);
        if (isOpen()) showError(message);
      },
      notice: function (message) {
        if (isOpen()) showNotice(message);
      },
      /** The answer to any write: the commit button may be used again. */
      settled: function () { setBusy(false); },
      /** The AI request: its answer, or why there was none. */
      setGeneratedMessage: function (d) {
        setAiBusy(false); // an answer for another repository still ends the wait
        if (d.root && S.workRoot && d.root !== S.workRoot) return; // …but is not put in this box
        showHint("");
        applyGeneratedMessage(d.message || "");
      },
      generatedMessageError: function (d) {
        setAiBusy(false);
        if (d.root && S.workRoot && d.root !== S.workRoot) return;
        // An AI failure is advice next to the box, not a git failure in the pane's error slot.
        showHint(d.message || "");
      },
      /** Another repository is shown: its files and the message typed for the old one do not carry over. */
      reset: function () {
        files = null;
        collapsed = {};
        draft = { message: "", amend: false, savedMessage: "" };
        setBusy(false);
        setAiBusy(false);
      },
    };
  };
})(window.GV = window.GV || {});
