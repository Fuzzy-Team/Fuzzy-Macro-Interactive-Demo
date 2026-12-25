"""Open the demo in a headless browser and click through it. Fails on any error or missing file.

Run: python demo/check.py [folder for screenshots]
Needs: pip install playwright, then playwright install --only-shell chromium
"""
import mimetypes
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse

from playwright.sync_api import sync_playwright

SITE = Path(__file__).resolve().parent.parent
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
HOST = "http://demo.test"
problems = []


def serve(route):
    """Answer from the repo's files, so no web server is needed."""
    url = urlparse(route.request.url)
    if url.hostname != "demo.test":
        return route.abort()
    path = (SITE / unquote(url.path).lstrip("/")).resolve()
    if path.is_dir():
        path = path / "index.html"
    if not path.is_file() or not path.is_relative_to(SITE):
        problems.append(f"missing file: {url.path}")
        return route.fulfill(status=404)
    route.fulfill(body=path.read_bytes(), content_type=mimetypes.guess_type(path.name)[0] or "application/octet-stream")


def onConsole(message):
    if message.type == "error" and message.location.get("url", "").startswith(HOST):
        problems.append(f"console: {message.text}")


def check(name, ok):
    if not ok:
        problems.append(f"check failed: {name}")


def openDemo(page, query=""):
    page.goto(f"{HOST}/{query}")
    page.wait_for_function("document.querySelectorAll('.sidebar-item').length >= 8 && document.getElementById('version').textContent.startsWith('v')")
    page.wait_for_timeout(1500)


def clickThrough(page, name):
    tabs = page.eval_on_selector_all(".sidebar-item", "items => items.map(item => item.id)")
    opened = 0
    for tab in tabs:
        page.evaluate("id => document.getElementById(id).click()", tab)
        page.wait_for_timeout(250)
        subtabs = page.evaluate("""() => [...document.querySelectorAll('[class*="-tab-item"]')]
            .filter(item => item.offsetParent && item.id).map(item => item.id)""")
        for subtab in subtabs or [None]:
            if subtab:
                page.evaluate("id => document.getElementById(id).click()", subtab)
                page.wait_for_timeout(250)
            opened += 1
            text = page.evaluate("document.body.innerText")
            check(f"{name} {tab} {subtab or ''} has no 'undefined' text", "undefined" not in text)
            if SHOTS:
                page.screenshot(path=SHOTS / f"{name}-{tab}-{subtab or 'main'}.png")
    return opened


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    context = browser.new_context(viewport={"width": 1280, "height": 800})
    context.route("**/*", serve)
    page = context.new_page()
    page.on("pageerror", lambda error: problems.append(f"page error: {error}"))
    page.on("console", onConsole)
    page.on("dialog", lambda dialog: dialog.accept())

    openDemo(page)
    version = (SITE / "version.txt").read_text().strip()
    check("version is shown", version in page.inner_text("#version"))
    opened = clickThrough(page, "sidebar")
    openDemo(page, "?nav=top")
    opened += clickThrough(page, "top")

    openDemo(page)
    call = "([name, ...args]) => eel[name](...args)()"
    check("patterns are listed", len(page.evaluate(call, ["getPatterns"])) > 10)
    page.evaluate(call, ["saveGeneralSetting", "hive_number", 4])
    page.wait_for_timeout(200)
    openDemo(page)
    check("a setting survives a reload", page.evaluate(call, ["loadAllSettings"])["hive_number"] == 4)
    with page.expect_navigation():
        page.click("#update-btn")
    page.wait_for_function("window.eel && document.querySelectorAll('.sidebar-item').length >= 8")
    page.wait_for_timeout(1000)
    check("Reset demo restores the defaults", page.evaluate(call, ["loadAllSettings"])["hive_number"] != 4)
    browser.close()

if problems:
    sys.exit("\n".join(dict.fromkeys(problems)))
print(f"Demo {version} OK: {opened} pages opened without errors")
