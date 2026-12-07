"""Issue #7: the right-click menu stays inside a low panel and scrolls, against the demo page.

Run (from the repo root, after `npm run compile && node tools/demo/build.js list`):
    python3 -I tools/demo/serve.py 8765 &
    <playwright python> test/helpers/demoCtxMenu.playwright.py http://127.0.0.1:8765/out-demo/index.html
Prints one PASS/FAIL line per check; exit code 1 when any check fails.
"""
import sys
from playwright.sync_api import sync_playwright

URL = sys.argv[1]
results = []


def check(name, cond, info=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{info}]" if info and not cond else ""))


def menu_box(page):
    return page.evaluate("""() => {
      const m = document.getElementById('ctx-menu'), r = m.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, vh: window.innerHeight,
               scrollH: m.scrollHeight, clientH: m.clientHeight, hidden: m.hidden };
    }""")


def open_on_row(page, which):
    # Rows are drawn a little past the bottom edge (virtual list): pick among fully visible ones.
    vh = page.viewport_size["height"]
    rows = page.locator(".gv-unified-row")
    boxes = [bb for bb in (rows.nth(i).bounding_box() for i in range(rows.count())) if bb and bb["y"] >= 0 and bb["y"] + bb["height"] <= vh]
    box = boxes[0] if which == "first" else boxes[-1]
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, button="right")
    page.wait_for_timeout(100)
    return box


with sync_playwright() as p:
    b = p.chromium.launch(channel=sys.argv[2] if len(sys.argv) > 2 else None)
    errors = []

    # Low panel: the commit menu is taller than the page.
    page = b.new_page(viewport={"width": 1000, "height": 300})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector(".gv-unified-row")
    for which in ("first", "last"):
        open_on_row(page, which)
        m = menu_box(page)
        check(f"low panel, {which} visible row: menu opens", not m["hidden"])
        check(f"low panel, {which} visible row: menu inside the page", m["top"] >= 0 and m["bottom"] <= m["vh"], str(m))
        check(f"low panel, {which} visible row: menu scrolls", m["scrollH"] > m["clientH"], str(m))
        page.keyboard.press("Escape")
    open_on_row(page, "first")
    last = page.locator("#ctx-menu button").last
    last.scroll_into_view_if_needed()
    lb = last.bounding_box()
    check("the last item can be scrolled into view", lb is not None and 0 <= lb["y"] and lb["y"] + lb["height"] <= 300, str(lb))
    label = last.text_content()
    last.click()
    sent = page.evaluate("() => SENT.map(m => m.type)")
    check(f"the last item ({label}) runs", "openCommitInBrowser" in sent, str(sent[-3:]))
    page.close()

    # Tall panel: no scrollbar, the menu opens where it was clicked.
    page = b.new_page(viewport={"width": 1000, "height": 1000})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector(".gv-unified-row")
    box = open_on_row(page, "first")
    m = menu_box(page)
    check("tall panel: no scrolling", m["scrollH"] == m["clientH"], str(m))
    check("tall panel: menu opens at the click", abs(m["top"] - (box["y"] + box["height"] / 2)) < 1, str(m))

    check("no page errors", not errors, "; ".join(errors))
    b.close()

sys.exit(0 if all(ok for _, ok in results) else 1)
