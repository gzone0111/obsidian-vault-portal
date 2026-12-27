"""Package only audited release assets and a new empty vault's plugin allowlist."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
live = root / "dist" / "live-1.0.58"
pins = json.loads((root/"ops"/"upstream.json").read_text())
config = "Vault Portal/.obsidian/"
with ZipFile(root/"web"/"plugin.zip") as plugin, ZipFile(root/"web"/"starter.zip","w",ZIP_DEFLATED) as out:
    for file in ("manifest.json","main.js","styles.css","LICENSE"):
        data=(live/file).read_bytes()
        if hashlib.sha256(data).hexdigest()!=pins[file]:
            raise ValueError("Unexpected LiveSync build: "+file)
        out.writestr(config+"plugins/obsidian-livesync/"+file,data)
    for file in ("manifest.json","main.js"):
        out.writestr(config+"plugins/vault-portal/"+file,plugin.read("vault-portal/"+file))
    out.writestr(config+"community-plugins.json",json.dumps(["obsidian-livesync","vault-portal"]))
    out.writestr(config+"app.json",json.dumps({"promptDelete":True}))
    out.writestr("Vault Portal/.vault-portal-info",
                 "This empty vault includes Vault Portal and the unmodified LiveSync 1.0.58 release.\n"
                 "https://github.com/vrtmrz/obsidian-livesync/releases/tag/1.0.58\n")
