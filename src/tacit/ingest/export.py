"""Create a local export bundle; copy only the manifest's content-addressed blobs."""
import sys, json, zipfile, hashlib
from pathlib import Path
pack_path, manifest_path, output_path, include_raw = sys.argv[1:]
pack = json.loads(Path(pack_path).read_text())
manifest = json.loads(Path(manifest_path).read_text())
with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as archive:
    archive.write(pack_path, "investigation.json")
    for source in pack["run"]["sources"]:
        archive.writestr("parsed/" + source["id"] + ".json", json.dumps(source, ensure_ascii=False, indent=2))
    if include_raw == "yes":
        added = set()
        for item in manifest:
            path = Path(item["blob"])
            if path in added: continue
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != item["hash"]: raise ValueError("snapshot hash mismatch")
            archive.writestr("originals/" + path.name, data)
            added.add(path)
