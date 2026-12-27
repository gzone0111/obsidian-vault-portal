"""Build an installable Obsidian ZIP with an optional preconfigured public origin."""
import json
import re
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
origin = sys.argv[1] if len(sys.argv) > 1 else ""
if origin and not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?", origin):
    raise ValueError("Expected HTTPS origin")
with ZipFile(root/"web"/"plugin.zip","w",ZIP_DEFLATED) as out:
    for name in ("manifest.json","main.js"):
        content = (root/"plugin"/name).read_text()
        if name == "main.js":
            content = content.replace('const builtInOrigin = "";', "const builtInOrigin = "+json.dumps(origin)+";")
        out.writestr("vault-portal/"+name,content)
