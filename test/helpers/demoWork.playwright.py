"""Browser checks for the 1.9.0 working-changes pane (stage / unstage / commit / amend / menus),
against the demo page (tools/demo/mock-host.js keeps an in-memory index).

Run (from the repo root, after `npm run compile && node tools/demo/build.js list`):
    python3 -I tools/demo/serve.py 8765 &
    <playwright python> test/helpers/demoWork.playwright.py http://127.0.0.1:8765/out-demo/index.html
Prints one PASS/FAIL line per check; exit code 1 when any check fails.
"""
import json
import sys
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/out-demo/index.html"
results = []


def check(name, ok, info=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + (("  -- " + str(info)) if info and not ok else ""))


def group_paths(page, key):
    return page.locator(f".gv-work-group--{key} .gv-work-file").evaluate_all("els => els.map(e => e.dataset.path)")


def sent(page, kind):
    return page.evaluate("k => window.SENT.filter(m => m.type === k)", kind)


with sync_playwright() as p:
    b = p.chromium.launch()
    errors = []
    page = b.new_page(viewport={"width": 1400, "height": 820})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector(".gv-virtual-row--working")

    page.click(".gv-virtual-row--working")
    page.wait_for_selector(".gv-work-file")
    check("clicking the row opens the pane, row selected",
          page.locator(".gv-virtual-row--working.gv-virtual-row--selected").count() == 1 and page.locator("#work-message").count() == 1)
    check("no jump to Source Control on click", not sent(page, "focusScm"))
    # As in Source Control: only "Staged Changes" and "Changes", untracked files listed in Changes.
    check("groups: staged 1, changes 3 + 1 untracked",
          [len(group_paths(page, k)) for k in ("staged", "unstaged")] == [1, 4]
          and page.locator(".gv-work-group--untracked").count() == 0)
    check("the pane has no header of its own", page.locator(".gv-work-commit").count() == 1
          and page.locator("#btn-work-stash").count() == 0 and page.locator("#btn-work-scm").count() == 0)
    check("commit disabled without a message", page.is_disabled("#btn-work-commit"))

    page.fill("#work-message", "Fix cart total rounding\n\nUse BigDecimal.")
    page.hover(".gv-work-group--unstaged .gv-work-file >> nth=0")
    page.click(".gv-work-group--unstaged .gv-work-file >> nth=0 >> .gv-work-act--stage")
    page.wait_for_timeout(300)
    check("stage one file moves it to Staged", "src/main/java/com/acme/shop/cart/CartTotal.java" in group_paths(page, "staged"))
    check("message kept through the reload", page.input_value("#work-message").startswith("Fix cart total rounding"))
    check("the box grew with its text", page.evaluate("document.getElementById('work-message').offsetHeight") > 40)
    check("pane still open after the reload", page.locator("#work-groups").count() == 1)

    page.click(".gv-work-group--unstaged .gv-detail-files-actions .gv-work-act--stage")
    page.wait_for_timeout(300)
    check("Stage all empties Changes", group_paths(page, "unstaged") == [])
    page.click(".gv-work-group--staged .gv-detail-files-actions .gv-work-act--unstage")
    page.wait_for_timeout(300)
    check("Unstage all empties Staged", group_paths(page, "staged") == [])
    page.click(".gv-work-group--unstaged .gv-work-file >> nth=0")
    d = sent(page, "openWorkDiff")
    check("clicking a file opens its diff with the group", d and d[-1]["group"] == "unstaged", d)

    # The list is as flat as Source Control's: no per-folder counts, no dividers between rows.
    check("no folder counts in the pane", page.locator("#work-groups .gv-tree-count").count() == 0)
    check("no divider under a file row",
          page.evaluate("getComputedStyle(document.querySelector('.gv-work-file')).borderBottomStyle") == "none")
    # The open-file icon sits at the row's right edge with the other actions, shown on hover only.
    check("open-file icon is not a row cell of its own",
          page.evaluate("[...document.querySelector('.gv-work-file').children][0].classList.contains('gv-file-badge')"))
    check("open-file icon lives in the row's action group",
          page.evaluate("!!document.querySelector('.gv-work-file .gv-work-acts > .gv-work-act--open')"))
    check("open-file icon leads the row's actions",
          page.evaluate("document.querySelector('.gv-work-file .gv-work-acts').children[0].classList.contains('gv-work-act--open')"))
    check("actions hidden until the row is hovered",
          page.evaluate("getComputedStyle(document.querySelector('.gv-work-file .gv-work-acts')).visibility") == "hidden")
    page.hover(".gv-work-group--unstaged .gv-work-file >> nth=0")
    check("actions appear on hover",
          page.evaluate("getComputedStyle(document.querySelector('.gv-work-file .gv-work-acts')).visibility") == "visible")
    # A folder row discards everything under it in one go.
    folder = page.locator(".gv-work-group--unstaged .gv-tree-folder").first
    folder.hover()
    folder.locator(".gv-work-act--discard").click()
    page.wait_for_timeout(400)
    disc = sent(page, "workDiscardFiles")
    check("a folder's discard sends all its files with their groups",
          bool(disc) and all(i.get("path") and i.get("group") for i in disc[-1]["items"]), disc)

    # Keyboard: Space stages the focused row and focus follows it into Staged.
    page.focus(".gv-work-group--unstaged .gv-work-file >> nth=0")
    first = page.get_attribute(".gv-work-group--unstaged .gv-work-file >> nth=0", "data-path")
    page.keyboard.press(" ")
    page.wait_for_timeout(300)
    check("Space stages; focus stays on the file",
          page.evaluate("document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.path : null") == first)

    page.focus("#work-message")
    page.keyboard.press("Control+Enter")
    page.wait_for_timeout(300)
    c = sent(page, "workCommit")
    check("Ctrl+Enter commits with the message", c and c[-1]["message"].startswith("Fix cart total") and c[-1]["amend"] is False, c)
    check("after commit: message cleared, button ready", page.input_value("#work-message") == "" and page.is_disabled("#btn-work-commit"))

    page.check("#work-amend")
    page.wait_for_timeout(200)
    check("amend fills the last message", page.input_value("#work-message") == "Tighten CORS for the admin API")
    check("amend warns when pushed", "force push" in (page.text_content("#work-error") or ""))
    check("button reads Amend", page.text_content("#btn-work-commit").strip() == "Amend")
    page.uncheck("#work-amend")
    check("unchecking restores what was typed (empty)", page.input_value("#work-message") == "")

    page.click(".gv-virtual-row--working", button="right")
    labels = page.locator("#ctx-menu button").all_text_contents()
    check("row menu: stash, discard all, delete untracked, source control",
          any("Stash" in l for l in labels) and any("Discard all" in l for l in labels) and any("untracked" in l for l in labels), labels)
    page.keyboard.press("Escape")

    # Another commit row selected → back to the commit view; the working row is not selected.
    page.click(".gv-commit-log-row >> nth=0")
    page.wait_for_timeout(200)
    check("selecting a commit leaves the pane", page.locator("#work-message").count() == 0)
    check("no page errors", not errors, errors)
    page.close()

    # Repository without commits but with files: the working row is there for the first commit.
    narrow = b.new_page(viewport={"width": 360, "height": 760})
    narrow.add_init_script("window.__GV_DEMO_WORK__ = " + json.dumps({"staged": [], "unstaged": [], "untracked": [{"path": "very/long/path/to/a/file/that/needs/room/settings.json", "status": "?"}], "conflicted": []}) + ";")
    narrow.goto(URL)
    narrow.wait_for_selector(".gv-virtual-row--working")
    narrow.click(".gv-virtual-row--working")
    narrow.wait_for_timeout(300)
    sw = narrow.evaluate("document.documentElement.scrollWidth")
    check("no horizontal scroll at 360px", sw <= 360, sw)
    narrow.close()
    b.close()

fails = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
