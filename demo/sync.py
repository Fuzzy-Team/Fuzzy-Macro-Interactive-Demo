"""Rebuild the demo from a Fuzzy Macro checkout.

Run: python demo/sync.py <path to a Fuzzy Macro checkout>

Everything outside demo/ that the site serves is replaced, so make demo-only changes in demo/.
The script stops before changing anything if the macro's UI changed in a way the demo can't follow.
"""
import ast
import json
import os
import re
import shutil
import sys
from pathlib import Path

DEMO = Path(__file__).resolve().parent
SITE = DEMO.parent
MACRO = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else sys.exit(__doc__)
WEBAPP = MACRO / "src" / "webapp"

# the mini window is a separate desktop window
SKIP = {"mini.html", "scripts/mini.js", "styles/mini.css"}
# folders the macro serves from outside its web UI: (source, path on the site, files)
SERVED = [
    ("src/images/memorymatch", "memory-match-icons", "*/*.webp"),
    ("src/hourly_report/assets", "hourly-report-assets", "*_buff.png"),
]
# the update button resets the demo. Each text must appear exactly this many times
REPLACE = {
    "index.html": [
        ('onclick="startUpdate()">Check for Updates<', 'onclick="startUpdate()">Reset demo<', 1),
        ('<script type="text/javascript" src="/eel.js"></script>',
         '<script src="./demo/macro-data.js"></script>\n  <script src="./demo/eel-fallback.js"></script>', 1),
    ],
    "scripts/script.js": [
        ('"Check for Updates"', '"Reset demo"', 1),
        ('message || "Updating"', 'message || "Resetting"', 1),
        ('innerText = "Updating"', 'innerText = "Resetting"', 1),
        ('["Update", "Updating"]', '["Reset demo", "Resetting"]', 1),
        ('"Starting update"', '"Resetting demo"', 1),
    ],
    "htmlImports/tabs/config.html": [
        ('title: "Update Fuzzy Macro"', 'title: "Reset Demo"', 1),
        ('"Download and install the latest version from your update channel."',
         '"Put every setting in the demo back to its default."', 1),
        ('text: "Check for Updates"', 'text: "Reset demo"', 1),
    ],
}


def webFiles():
    files = {}
    for path in sorted(WEBAPP.rglob("*")):
        name = path.relative_to(WEBAPP).as_posix()
        if path.is_file() and name not in SKIP and not path.name.startswith("."):
            files[name] = path.read_bytes()
    for source, target, pattern in SERVED:
        found = sorted((MACRO / source).glob(pattern))
        if not found:
            sys.exit(f"No {pattern} files in {source}. Did the macro move them?")
        for path in found:
            files[f"{target}/{path.relative_to(MACRO / source).as_posix()}"] = path.read_bytes()
    return files


def replaceTexts(files):
    errors = []
    for name, changes in REPLACE.items():
        text = files[name].decode("utf-8")
        for old, new, count in changes:
            if text.count(old) != count:
                errors.append(f"{name}: expected {old!r} {count} time(s), found {text.count(old)}")
            text = text.replace(old, new)
        files[name] = text.encode("utf-8")
    return errors


def missingCalls(files):
    """Functions the UI calls that demo/eel-fallback.js doesn't have."""
    gui = (MACRO / "src/gui.py").read_text(encoding="utf-8")
    exposed = set(re.findall(r"^@eel\.expose\s*\ndef (\w+)", gui, re.M))
    mock = set(re.findall(r"^    (\w+)(?:: method)?\(", (DEMO / "eel-fallback.js").read_text(encoding="utf-8"), re.M))
    called = {}
    for name, data in files.items():
        if not name.endswith((".js", ".html")) or name.endswith("jquery.js"):
            continue
        text = "\n".join(line for line in data.decode("utf-8").splitlines() if not line.lstrip().startswith("//"))
        # some calls pass the function's name as text
        for call in set(re.findall(r"\beel\.(\w+)", text)) | (set(re.findall(r"[\"'](\w+)[\"']", text)) & exposed):
            called.setdefault(call, name)
    return [f"{name} calls eel.{call}, which demo/eel-fallback.js doesn't have"
            for call, name in sorted(called.items()) if call not in mock | {"js"}]


def literal(path, name):
    """A dict assigned to a name, read without importing a module that needs the macro's packages."""
    for node in ast.walk(ast.parse((MACRO / path).read_text(encoding="utf-8"))):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) == name:
            return ast.literal_eval(node.value)
    sys.exit(f"Could not find {name} in {path}")


def patterns():
    metadata = literal("src/gui.py", "pattern_metadata")
    fields = literal("src/modules/gather_session.py", "PATTERN_FIELDS")
    result = []
    for path in sorted((MACRO / "settings/defaults/patterns").glob("*.py"), key=lambda path: path.name.lower()):
        name = path.stem
        about = metadata.get(name, {})
        result.append({
            "name": name, "label": about.get("label", name), "value": name, "type": "py",
            "ai_backed": about.get("ai_backed", False),
            "requires_models": about.get("requires_models", False),
            "description": about.get("description", ""),
            "supported_fields": sorted(fields[name.lower()]) if name.lower() in fields else None,
        })
    return result


def macroData():
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(MACRO / "src"))
    os.chdir(MACRO / "src")  # the macro reads its data files from here
    from modules import quest_planning
    from modules.macro import planter_bonus_loot
    from modules.macro.game_data import stickerNames
    from modules.misc import hive_colors, settings_defaults as defaults

    fields = json.loads(json.dumps(defaults.DEFAULT_FIELDS))
    for field in fields.values():
        field["pattern_presets"] = {**defaults.DEFAULT_AI_PATTERN_PRESETS, **field.get("pattern_presets", {})}
    profile, general = defaults.DEFAULT_PROFILE_SETTINGS, defaults.DEFAULT_GENERAL_SETTINGS
    objectives = quest_planning.gather_objective_types(quest_planning.load_quest_catalog())
    return {
        "general": general,
        "profile": profile,
        "fields": fields,
        "patterns": patterns(),
        "questObjectives": objectives,
        "questDefaults": {item["value"]: quest_planning.quest_gather_defaults(item["value"], {**general, **profile}, fields)
                          for item in objectives},
        "tokenRanking": defaults.DEFAULT_FUZZY_AI_TOKEN_RANKING,
        "tokenPresets": {color: hive_colors.preset_ranking(color) for color in hive_colors.HIVE_COLORS},
        "tokenHiveColors": {"tokens": hive_colors.TOKEN_HIVES, "duped": hive_colors.DUPED_HIVES},
        "stickerNames": stickerNames,
        "planterDrops": [{"id": drop, "name": value[0]} for drop, value in planter_bonus_loot.DROPS.items()],
        "planterDropPlanters": planter_bonus_loot.dropPlanters(),
    }


def main():
    files = webFiles()
    errors = replaceTexts(files) + missingCalls(files)
    if errors:
        sys.exit("The demo needs a change before it can follow this version:\n" + "\n".join(errors))
    data = json.dumps(macroData(), indent=1, ensure_ascii=False, default=sorted)
    files["demo/macro-data.js"] = f"// Written by demo/sync.py. Don't edit.\nwindow.MACRO_DATA = {data};\n".encode("utf-8")

    for name in {name.split("/")[0] for name in files} - {"demo"}:
        path = SITE / name
        shutil.rmtree(path) if path.is_dir() else path.unlink(missing_ok=True)
    for name, content in files.items():
        path = SITE / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    print(f"Demo rebuilt from Fuzzy Macro {files['version.txt'].decode().strip()}: {len(files)} files")


main()
