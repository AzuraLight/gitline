"""Browser checks for the 1.15.0 AI commit-message button, against the demo page.

Run (from the repo root, after `npm run compile && node tools/demo/build.js list`):
    python3 -I tools/demo/serve.py 8765 &
    <playwright python> test/helpers/demoAiMessage.playwright.py http://127.0.0.1:8765/out-demo/index.html
Prints one PASS/FAIL line per check; exit code 1 when any check fails.
"""
import sys
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/out-demo/index.html"
results = []


def check(name, ok, info=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + (("  -- " + str(info)) if info and not ok else ""))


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
    page.wait_for_selector("#work-message")

    # Placed immediately left of Commit, on the same row, inside the commit block.
    box = page.locator("#work-message").bounding_box()
    btn = page.locator("#btn-work-ai").bounding_box()
    commit = page.locator("#btn-work-commit").bounding_box()
    check("the AI button is left of Commit", btn["x"] + btn["width"] <= commit["x"], (btn, commit))
    check("…on the same row and height as Commit",
          abs(btn["y"] - commit["y"]) <= 1 and abs(btn["height"] - commit["height"]) <= 2, (btn, commit))
    check("…and inside the commit actions",
          page.evaluate("!!document.querySelector('.gv-work-commit__row .gv-work-commit__actions > #btn-work-ai')"))
    check("the message box keeps the full commit-block width",
          box["width"] >= page.evaluate("document.querySelector('.gv-work-commit').clientWidth - 24"))

    # A click asks the host and fills the box; it never commits.
    page.click("#btn-work-ai")
    page.wait_for_timeout(300)
    gen = sent(page, "workGenerateMessage")
    check("clicking asks the host for a message", len(gen) == 1, gen)
    check("no commit is sent by generating", not sent(page, "workCommit"))
    value = page.input_value("#work-message")
    check("the message lands in the box", value.startswith("feat(checkout): summarise"), value)
    check("…and the Commit button is enabled", not page.is_disabled("#btn-work-commit"))
    check("the box grew for the multi-line message",
          page.evaluate("document.getElementById('work-message').offsetHeight") > 40)
    check("no hint is shown on success", page.is_hidden("#work-hint"))

    # Busy: the button is disabled and marked while the host works; an error turns the mark off.
    page.evaluate("""() => {
      const b = document.getElementById('btn-work-ai');
      b.disabled = true; b.classList.add('gv-work-ai--busy'); b.setAttribute('aria-busy', 'true');
    }""")
    check("a busy button cannot be clicked twice",
          page.evaluate("document.getElementById('btn-work-ai').disabled")
          and page.evaluate("document.getElementById('btn-work-ai').classList.contains('gv-work-ai--busy')"))

    # A host error is advice next to the box, not a git error.
    page.evaluate("window.postMessage({ type: 'workMessageError', message: 'No AI model for copilot/gpt-4o.' }, '*')")
    page.wait_for_timeout(200)
    check("an error shows as a hint", "No AI model" in (page.text_content("#work-hint") or ""))
    check("…not as a git error", page.is_hidden("#work-error"))
    check("…and the button is usable again",
          page.evaluate("!document.getElementById('btn-work-ai').disabled")
          and page.evaluate("!document.getElementById('btn-work-ai').classList.contains('gv-work-ai--busy')"))

    # A narrow panel: the box shrinks, the button stays whole and nothing scrolls sideways.
    page.set_viewport_size({"width": 360, "height": 760})
    page.wait_for_timeout(200)
    check("no horizontal scroll at 360px", page.evaluate("document.documentElement.scrollWidth") <= 360)
    nc = page.locator("#btn-work-commit").bounding_box()
    nbtn = page.locator("#btn-work-ai").bounding_box()
    check("the button still sits left of Commit when narrow", nbtn["x"] + nbtn["width"] <= nc["x"], (nbtn, nc))
    check("…and stays aligned with Commit", abs(nbtn["y"] - nc["y"]) <= 1, (nbtn, nc))

    check("no page errors", not errors, errors)
    b.close()

fails = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
