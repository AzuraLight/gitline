"""Browser checks for the working-changes right-click menus (1.15.0), against the demo page
(tools/demo/mock-host.js; initial files from window.__GV_DEMO_WORK__).

Run (from the repo root, after `npm run compile && node tools/demo/build.js list`):
    python3 -I tools/demo/serve.py 8765 &
    <playwright python> test/helpers/demoWorkMenus.playwright.py http://127.0.0.1:8765/out-demo/index.html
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


def open_pane(browser, work, width=1400, height=820):
    page = browser.new_page(viewport={"width": width, "height": height})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    if work is not None:
        page.add_init_script("window.__GV_DEMO_WORK__ = " + json.dumps(work) + ";")
    page.goto(URL)
    page.wait_for_selector(".gv-virtual-row--working")
    page.click(".gv-virtual-row--working")
    page.wait_for_selector("#work-groups")
    page.wait_for_timeout(200)
    return page, errors


def sent(page, kind):
    return page.evaluate("k => window.SENT.filter(m => m.type === k)", kind)


def menu_labels(page):
    return page.evaluate("""() => Array.from(document.querySelectorAll('#ctx-menu .gv-ctx__item'))
      .map(b => b.textContent)""")


WORK = {
    "staged": [{"path": "src/main/java/com/acme/shop/checkout/CheckoutService.java", "status": "M"}],
    "unstaged": [
        {"path": "src/main/java/com/acme/shop/cart/CartTotal.java", "status": "M"},
        {"path": "README.md", "status": "M"},
        {"path": "docs/old-setup.md", "status": "D"},
    ],
    "untracked": [{"path": "src/main/resources/messages_ko.properties", "status": "?"}],
    "conflicted": [],
}

with sync_playwright() as p:
    b = p.chromium.launch()

    # 1. A changed file: the menu opens on right-click, in the order Source Control has it.
    page, errors = open_pane(b, WORK)
    row = page.locator(".gv-work-group--unstaged .gv-work-file", has_text="CartTotal.java").first
    row.click(button="right")
    page.wait_for_selector("#ctx-menu:not([hidden])")
    labels = menu_labels(page)
    check("right-click a changed file opens a menu", len(labels) > 0, labels)
    check("it starts with Open Changes and the file itself",
          labels[:3] == ["Open Changes", "Open file", "Open File (HEAD)"], labels)
    check("it offers Stage Changes and a discard",
          "Stage Changes" in labels and "Discard changes" in labels, labels)
    check("and reveal / copy at the end",
          "Reveal in File Explorer" in labels and "Copy Relative Path" in labels, labels)
    page.keyboard.press("Escape")
    check("Escape closes it", page.locator("#ctx-menu[hidden]").count() == 1)

    # 2. Stage from the menu: the row moves to Staged Changes, one workStage.
    row.click(button="right")
    page.wait_for_selector("#ctx-menu:not([hidden])")
    page.click("#ctx-menu button:has-text('Stage Changes')")
    page.wait_for_timeout(300)
    st = sent(page, "workStage")
    check("Stage Changes posts one workStage for that path",
          len(st) == 1 and st[0]["paths"] == ["src/main/java/com/acme/shop/cart/CartTotal.java"], st)
    check("the file is listed under Staged Changes now",
          page.locator(".gv-work-group--staged .gv-work-file", has_text="CartTotal.java").count() == 1)
    page.close()

    # 3. A new file: open / stage / delete / .gitignore, and no diff or HEAD version.
    page, errors = open_pane(b, WORK)
    new_row = page.locator(".gv-work-group--unstaged .gv-work-file", has_text="messages_ko.properties").first
    new_row.click(button="right")
    page.wait_for_selector("#ctx-menu:not([hidden])")
    labels = menu_labels(page)
    check("a new file has no Open Changes or HEAD version",
          "Open Changes" not in labels and "Open File (HEAD)" not in labels, labels)
    check("a new file is offered Delete file and Add to .gitignore",
          "Delete file" in labels and "Add to .gitignore" in labels, labels)
    page.click("#ctx-menu button:has-text('Add to .gitignore')")
    page.wait_for_timeout(300)
    check("Add to .gitignore posts the path, as a file",
          sent(page, "workAddToGitignore") == [{"type": "workAddToGitignore", "path": "src/main/resources/messages_ko.properties", "folder": False}],
          sent(page, "workAddToGitignore"))
    check("the pane confirms it", page.locator("#work-notice:not([hidden])").count() == 1)
    check("no page errors (new file)", not errors, errors)
    page.close()

    # 4. A folder: stage / discard the files under it, in one message each.
    page, errors = open_pane(b, WORK)
    folder = page.locator(".gv-work-group--unstaged .gv-tree-folder").first
    folder.click(button="right")
    page.wait_for_selector("#ctx-menu:not([hidden])")
    labels = menu_labels(page)
    check("a folder offers Stage Folder and Discard Changes in Folder",
          labels[:2] == ["Stage Folder", "Discard Changes in Folder"], labels)
    check("and acts on the folder itself for reveal / copy",
          "Copy Path" in labels and "Copy Relative Path" in labels, labels)
    page.click("#ctx-menu button:has-text('Stage Folder')")
    page.wait_for_timeout(300)
    st = sent(page, "workStage")
    check("Stage Folder posts every file under it in one workStage",
          len(st) == 1 and len(st[0]["paths"]) > 1, st)
    check("no page errors (folder)", not errors, errors)
    page.close()

    # 5. Keyboard: Shift+F10 on a focused row opens the same menu.
    page, errors = open_pane(b, WORK)
    page.focus(".gv-work-group--unstaged .gv-work-file >> nth=0")
    page.keyboard.press("Shift+F10")
    page.wait_for_timeout(150)
    check("Shift+F10 opens the row's menu from the keyboard",
          page.locator("#ctx-menu:not([hidden])").count() == 1)
    check("no page errors (keyboard)", not errors, errors)
    page.close()

    b.close()

fails = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
