// Right-click menu. items: array of { label, run, danger?, checked? } or "-" for a separator.
// An item with `checked` (true / false) is a checkbox item: a check mark shows when it is on.
(function (GV) {
  "use strict";
  var ctxEl = document.getElementById("ctx-menu");

  function hide() {
    if (!ctxEl) return;
    ctxEl.hidden = true;
    ctxEl.textContent = "";
  }

  function buildItem(it) {
    if (it === "-") return GV.util.el("div", "gv-ctx__sep");
    var btn = GV.util.el("button", "gv-ctx__item" + (it.danger ? " gv-ctx__item--danger" : ""), it.label);
    btn.type = "button";
    if (typeof it.checked === "boolean") {
      btn.classList.add("gv-ctx__item--check");
      btn.setAttribute("role", "menuitemcheckbox");
      btn.setAttribute("aria-checked", it.checked ? "true" : "false");
      btn.insertBefore(GV.util.el("span", "gv-ctx__check", it.checked ? "✓" : ""), btn.firstChild);
    }
    btn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      hide();
      it.run();
    });
    return btn;
  }

  /**
   * Keeps the menu inside the viewport. A menu that is taller than the panel opens upwards when
   * there is more room above, and scrolls when it does not fit on either side (issue #7).
   */
  function position(x, y) {
    var margin = 4;
    var vw = window.innerWidth, vh = window.innerHeight;
    ctxEl.style.maxHeight = "";
    ctxEl.style.overflowY = "";
    ctxEl.style.left = x + "px";
    ctxEl.style.top = y + "px";
    var rect = ctxEl.getBoundingClientRect();

    if (rect.right > vw - margin) {
      ctxEl.style.left = Math.max(margin, Math.min(x, vw - rect.width - margin)) + "px";
      rect = ctxEl.getBoundingClientRect();
    }

    var spaceBelow = vh - y - margin;
    var spaceAbove = y - margin;
    var top;
    if (rect.height <= spaceBelow) {
      top = y;
    } else if (rect.height <= spaceAbove) {
      top = y - rect.height;
    } else {
      // Taller than either side: use the whole panel and let the menu scroll.
      top = spaceAbove > spaceBelow ? margin : vh - rect.height - margin;
      if (top < margin) top = margin;
      ctxEl.style.maxHeight = Math.max(80, vh - margin * 2) + "px";
      ctxEl.style.overflowY = "auto";
    }
    ctxEl.style.top = top + "px";

    // After capping the height, make sure the bottom edge is still on screen.
    rect = ctxEl.getBoundingClientRect();
    if (rect.bottom > vh - margin) {
      ctxEl.style.top = Math.max(margin, vh - margin - rect.height) + "px";
    }
  }

  function show(x, y, items) {
    if (!ctxEl) return;
    ctxEl.textContent = "";
    items.forEach(function (it) { ctxEl.appendChild(buildItem(it)); });
    ctxEl.hidden = false;
    position(x, y);
  }

  document.addEventListener("click", function (e) {
    if (ctxEl && !ctxEl.hidden && !ctxEl.contains(e.target)) hide();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") hide();
  });
  window.addEventListener("blur", hide);

  GV.contextMenu = { show: show, hide: hide };
})(window.GV = window.GV || {});
