# Fuzzy-Macro-Interactive-GUI
This project will be used on the official fuzzy macro website as a way for users to get a "feel" of how the macro looks and works.

[Fuzzy Macro Website](https://www.fuzzymacro.com/)

## Running locally

The demo is static HTML, CSS, and JavaScript. Open it through a local web server so relative paths and `fetch()` (for example `version.txt`) work correctly.

From the repository root:

**Python 3** (usually available on Linux and macOS):

```bash
cd /path/to/Fuzzy-Macro-Interactive-Demo
python3 -m http.server 8080
```

Then open [http://localhost:8080/](http://localhost:8080/) in your browser. Use Ctrl+C in the terminal to stop the server.

**Node** (if you prefer):

```bash
cd /path/to/Fuzzy-Macro-Interactive-Demo
npx --yes serve -p 8080
```

## Staying in sync with the macro

The demo is the macro's own web UI with a stand-in for its Python side. Don't edit the UI here, because the next sync replaces it. Demo-only code is in `demo/`:

- `sync.py` rebuilds the demo from a Fuzzy Macro checkout. It copies the UI and icons, changes the update button to "Reset demo", and writes the macro's default settings, fields, patterns and quests to `macro-data.js`.
- `eel-fallback.js` answers the UI's calls and keeps the visitor's settings in their browser.
- `check.py` opens every page in a headless browser and fails on errors or missing files.

The "Sync with Fuzzy Macro" workflow does this and pushes the result to `main`, which publishes it. Run it from the Actions tab. It uses the latest stable release unless you enter another tag.

If a release adds a call that `eel-fallback.js` doesn't have, the workflow fails, names the call, and leaves the published demo as it was. Add the call, push, and run the workflow again.

To sync by hand:

```bash
pip install opencv-python-headless playwright
python3 demo/sync.py /path/to/Fuzzy-Macro
playwright install --only-shell chromium
python3 demo/check.py
```
