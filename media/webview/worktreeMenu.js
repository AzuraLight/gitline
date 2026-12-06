// Worktree 下拉菜单：展示当前仓库的所有 worktree，支持切换查看、新建、新窗口打开、终端打开、锁定/解锁、删除与清理。
(function (GV) {
  "use strict";

  GV.createWorktreeMenu = function (app, menus) {
    var u = GV.util;
    var UI = app.UI;
    var S = app.state;
    var post = app.post;
    var $ = function (id) { return document.getElementById(id); };
    var wtFilter = "";

    function worktreesFromState() {
      return Array.isArray(S.worktrees) ? S.worktrees : [];
    }

    function branchText(wt) {
      if (wt.bare) return UI.worktreeBare || "bare";
      if (wt.branch) return wt.branch;
      var det = UI.worktreeDetached || "detached";
      return wt.head ? det + " @ " + wt.head.slice(0, 7) : det;
    }

    function renderButton() {
      var picker = $("worktree-picker");
      var btn = $("worktree-btn");
      var label = $("worktree-btn-label");
      if (!picker || !btn || !label) return;
      var list = worktreesFromState();
      if (!S.selectedRepo || !list.length) {
        u.setHidden(picker, true);
        return;
      }
      u.setHidden(picker, false);
      var count = list.length;
      var text = count > 1
        ? (UI.worktreesCount || "Worktrees ({0})").replace("{0}", String(count))
        : (UI.worktreesLabel || "Worktrees");
      label.textContent = text + " ▾";

      var current = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].isCurrent) { current = list[i]; break; }
      }
      btn.classList.toggle("gv-worktree-badge--linked", !!(current && !current.isMain));
      var tip = text;
      if (current) {
        tip += "\n" + (UI.worktreeCurrent || "Current: {0}").replace("{0}", branchText(current) + " · " + current.path);
      }
      btn.title = tip;
    }

    function close() {
      var menu = $("worktree-menu");
      var btn = $("worktree-btn");
      if (menu) menu.hidden = true;
      if (btn) btn.setAttribute("aria-expanded", "false");
    }

    function isOpen() {
      var menu = $("worktree-menu");
      return !!(menu && !menu.hidden);
    }

    function navButtons() {
      var menu = $("worktree-menu");
      if (!menu) return [];
      return Array.prototype.slice.call(
        menu.querySelectorAll("button.gv-worktree-item, button.gv-worktree-menu__action")
      ).filter(function (b) {
        var row = b.closest(".gv-worktree-row");
        return !b.hidden && (!row || !row.hidden);
      });
    }

    function applyFilter() {
      var menu = $("worktree-menu");
      if (!menu) return;
      var q = wtFilter.trim().toLowerCase();
      var shown = 0;
      Array.prototype.forEach.call(menu.querySelectorAll(".gv-worktree-row"), function (row) {
        var text = (row.getAttribute("data-search") || "").toLowerCase();
        var ok = !q || text.indexOf(q) >= 0;
        row.hidden = !ok;
        if (ok) shown++;
      });
      var empty = menu.querySelector(".gv-worktree-menu__empty");
      if (empty) {
        empty.hidden = shown > 0 || !q;
        empty.textContent = (UI.worktreeMenuNoMatch || "No worktree matches “{0}”").replace("{0}", wtFilter.trim());
      }
    }

    function clampMenuPosition() {
      var menu = $("worktree-menu");
      if (!menu || menu.hidden) return;
      menu.style.left = "";
      menu.style.right = "";
      var rect = menu.getBoundingClientRect();
      var vw = window.innerWidth;
      if (rect.right > vw - 8) {
        var shift = Math.min(rect.left - 8, rect.right - (vw - 8));
        if (shift > 0) menu.style.left = -shift + "px";
      }
    }

    function focusKey(menu) {
      var a = document.activeElement;
      if (!a || !menu.contains(a)) return a === document.body || !a ? { lost: true } : null;
      if (a.classList.contains("gv-worktree-menu__filter")) return { filter: true };
      if (a.classList.contains("gv-worktree-menu__create")) return { cls: "gv-worktree-menu__create" };
      if (a.classList.contains("gv-worktree-menu__prune")) return { cls: "gv-worktree-menu__prune" };
      var row = a.closest(".gv-worktree-row");
      var p = row && row.getAttribute("data-path");
      return p ? { path: p } : { lost: true };
    }

    function restoreFocus(menu, key) {
      if (!key) return;
      var target = null;
      if (key.filter) target = menu.querySelector(".gv-worktree-menu__filter");
      else if (key.cls) target = menu.querySelector("." + key.cls);
      else if (key.path) {
        var rows = menu.querySelectorAll(".gv-worktree-row");
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].getAttribute("data-path") === key.path) {
            target = rows[i].querySelector(".gv-worktree-item");
            break;
          }
        }
      }
      if (!target) {
        target = menu.querySelector(".gv-worktree-menu__filter")
          || menu.querySelector(".gv-worktree-item--active")
          || navButtons()[0];
      }
      if (target) target.focus();
    }

    function makeTag(text, mod) {
      return u.el("span", "gv-worktree-tag gv-worktree-tag--" + mod, text);
    }

    function newWindowIcon() {
      var ns = "http://www.w3.org/2000/svg";
      var s = document.createElementNS(ns, "svg");
      s.setAttribute("viewBox", "0 0 16 16");
      s.setAttribute("width", "13");
      s.setAttribute("height", "13");
      s.setAttribute("fill", "none");
      s.setAttribute("stroke", "currentColor");
      s.setAttribute("stroke-width", "1.4");
      s.setAttribute("stroke-linecap", "round");
      s.setAttribute("stroke-linejoin", "round");
      s.setAttribute("aria-hidden", "true");
      var p = document.createElementNS(ns, "path");
      p.setAttribute("d", "M6 3H3.5A1.5 1.5 0 0 0 2 4.5v8A1.5 1.5 0 0 0 3.5 14h8a1.5 1.5 0 0 0 1.5-1.5V10M9.5 2H14v4.5M14 2 7.5 8.5");
      s.appendChild(p);
      return s;
    }

    function worktreeRow(wt) {
      var row = u.el("div", "gv-worktree-row" + (wt.isCurrent ? " gv-worktree-row--active" : ""));
      row.setAttribute("data-path", wt.path);
      row.setAttribute("data-search", u.baseName(wt.path) + " " + (wt.branch || "") + " " + wt.path);

      var btn = u.el("button", "gv-worktree-item" + (wt.isCurrent ? " gv-worktree-item--active" : ""));
      btn.type = "button";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", wt.isCurrent ? "true" : "false");
      var tip = wt.path + "\n" + branchText(wt);
      if (wt.lockReason) tip += "\n" + (UI.worktreeLockedBadge || "locked") + ": " + wt.lockReason;
      if (wt.prunableReason) tip += "\n" + wt.prunableReason;
      btn.title = tip;

      btn.appendChild(u.el("span", "gv-worktree-item__check", wt.isCurrent ? "✓" : ""));

      var body = u.el("span", "gv-worktree-item__body");
      var top = u.el("span", "gv-worktree-item__top");
      top.appendChild(u.el("span", "gv-worktree-item__name", u.baseName(wt.path)));
      top.appendChild(u.el("span", "gv-worktree-item__branch", branchText(wt)));
      if (wt.isMain) top.appendChild(makeTag(UI.worktreeMainBadge || "main", "main"));
      if (wt.locked) top.appendChild(makeTag(UI.worktreeLockedBadge || "locked", "locked"));
      if (wt.prunable) top.appendChild(makeTag(UI.worktreePrunableBadge || "missing", "prunable"));
      body.appendChild(top);
      body.appendChild(u.el("span", "gv-worktree-item__path", wt.path));
      btn.appendChild(body);

      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (wt.bare || wt.prunable) {
          var r = btn.getBoundingClientRect();
          menus.forWorktree(wt, r.left + 12, r.bottom, close);
          return;
        }
        close();
        if (!wt.isCurrent) post("selectWorktree", { path: wt.path });
      });
      row.appendChild(btn);

      var actions = u.el("span", "gv-worktree-row__actions");
      if (!wt.prunable) {
        var winBtn = u.el("button", "gv-worktree-row__btn");
        winBtn.type = "button";
        winBtn.title = UI.worktreeOpenNewWindow || "Open in New Window";
        winBtn.setAttribute("aria-label", winBtn.title);
        winBtn.appendChild(newWindowIcon());
        winBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          close();
          post("openWorktreeWindow", { path: wt.path, newWindow: true });
        });
        actions.appendChild(winBtn);
      }

      var moreBtn = u.el("button", "gv-worktree-row__btn gv-worktree-row__more", "⋯");
      moreBtn.type = "button";
      moreBtn.title = UI.worktreeActionsTitle || "Worktree actions";
      moreBtn.setAttribute("aria-label", moreBtn.title);
      moreBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var r = moreBtn.getBoundingClientRect();
        menus.forWorktree(wt, r.right, r.bottom, close);
      });
      actions.appendChild(moreBtn);
      row.appendChild(actions);

      row.addEventListener("contextmenu", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        menus.forWorktree(wt, ev.clientX, ev.clientY, close);
      });

      return row;
    }

    function actionButton(label, cls, onClick) {
      var b = u.el("button", "gv-worktree-menu__action " + cls, label);
      b.type = "button";
      b.addEventListener("click", function (ev) {
        ev.stopPropagation();
        close();
        onClick();
      });
      return b;
    }

    function renderMenu(focusFirst) {
      var menu = $("worktree-menu");
      if (!menu) return;
      var items = worktreesFromState();
      var key = focusFirst ? null : focusKey(menu);
      menu.textContent = "";

      if (items.length > 6) {
        var filter = u.el("input", "gv-worktree-menu__filter");
        filter.type = "search";
        filter.placeholder = UI.worktreeMenuFilter || "Filter worktrees";
        filter.setAttribute("aria-label", filter.placeholder);
        filter.value = wtFilter;
        filter.addEventListener("click", function (ev) { ev.stopPropagation(); });
        filter.addEventListener("input", function () { wtFilter = filter.value; applyFilter(); });
        menu.appendChild(filter);
      }

      var list = u.el("div", "gv-worktree-menu__list");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", UI.worktreePickerTitle || "Worktrees");
      items.forEach(function (wt) { list.appendChild(worktreeRow(wt)); });
      menu.appendChild(list);

      var empty = u.el("div", "gv-worktree-menu__empty");
      empty.setAttribute("role", "status");
      empty.hidden = true;
      menu.appendChild(empty);

      var sep = u.el("div", "gv-worktree-menu__sep");
      sep.setAttribute("role", "separator");
      menu.appendChild(sep);

      menu.appendChild(actionButton(
        "+ " + (UI.worktreeCreate || "Create worktree…"),
        "gv-worktree-menu__create",
        function () { post("createWorktree", {}); }
      ));

      if (items.some(function (wt) { return !!wt.prunable; })) {
        menu.appendChild(actionButton(
          UI.worktreePrune || "Prune stale worktrees",
          "gv-worktree-menu__prune",
          function () { post("pruneWorktrees", {}); }
        ));
      }

      applyFilter();
      clampMenuPosition();

      if (focusFirst) {
        var first = menu.querySelector(".gv-worktree-menu__filter")
          || menu.querySelector(".gv-worktree-item--active")
          || navButtons()[0];
        if (first) first.focus();
      } else {
        restoreFocus(menu, key);
      }
    }

    function open() {
      var menu = $("worktree-menu");
      var btn = $("worktree-btn");
      if (!menu || !btn) return;
      if (app.actions.closeRepoMenu) app.actions.closeRepoMenu();
      var layoutMenu = $("layout-menu");
      var layoutBtn = $("btn-layout");
      if (layoutMenu) layoutMenu.hidden = true;
      if (layoutBtn) layoutBtn.setAttribute("aria-expanded", "false");
      if (GV.contextMenu && GV.contextMenu.hide) GV.contextMenu.hide();

      wtFilter = "";
      menu.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      renderMenu(true);
      post("refreshWorktrees", {});
    }

    function toggle() {
      if (isOpen()) close();
      else open();
    }

    var btn = $("worktree-btn");
    var menu = $("worktree-menu");
    if (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        toggle();
      });
    }
    if (menu) {
      menu.addEventListener("click", function (ev) { ev.stopPropagation(); });
      menu.addEventListener("keydown", function (ev) {
        var buttons = navButtons();
        var at = buttons.indexOf(document.activeElement);
        if (ev.key === "Escape") {
          var ctx = $("ctx-menu");
          if (ctx && !ctx.hidden) return;
          ev.preventDefault();
          close();
          if (btn) btn.focus();
        } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          ev.preventDefault();
          if (!buttons.length) return;
          var next = ev.key === "ArrowDown"
            ? (at < 0 ? 0 : Math.min(buttons.length - 1, at + 1))
            : (at <= 0 ? 0 : at - 1);
          buttons[next].focus();
        } else if ((ev.key === "Home" || ev.key === "End") && document.activeElement.tagName !== "INPUT") {
          ev.preventDefault();
          if (buttons.length) buttons[ev.key === "Home" ? 0 : buttons.length - 1].focus();
        }
      });
    }
    document.addEventListener("click", close);

    return {
      renderButton: renderButton,
      renderMenu: renderMenu,
      close: close,
      isOpen: isOpen,
    };
  };
})(window.GV = window.GV || {});
