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

  function clampToViewport() {
    var rect = ctxEl.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    if (rect.right > vw) ctxEl.style.left = Math.max(4, vw - rect.width - 4) + "px";
    if (rect.bottom > vh) ctxEl.style.top = Math.max(4, vh - rect.height - 4) + "px";
  }

  function show(x, y, items) {
    if (!ctxEl) return;
    ctxEl.textContent = "";
    items.forEach(function (it) { ctxEl.appendChild(buildItem(it)); });
    ctxEl.hidden = false;
    ctxEl.style.left = x + "px";
    ctxEl.style.top = y + "px";
    clampToViewport();
  }

  // Pressing anywhere outside closes the menu. Captured pointerdown, not a bubbling click: controls
  // that stop their click from bubbling (the repository button) and right-clicks (no click event)
  // close it too.
  document.addEventListener("pointerdown", function (e) {
    if (ctxEl && !ctxEl.hidden && !ctxEl.contains(e.target)) hide();
  }, true);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") hide();
  });
  window.addEventListener("blur", hide);

  GV.contextMenu = { show: show, hide: hide };
})(window.GV = window.GV || {});
