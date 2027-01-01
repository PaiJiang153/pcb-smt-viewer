"""Fetch only the two pinned public boards and Polanduino fabrication layers."""
import hashlib
import json
from pathlib import Path
import sys
from urllib.parse import quote
from urllib.request import urlopen


def fetch(root):
    manifest = Path(__file__).with_name("sources.json")
    for board in json.loads(manifest.read_text()):
        base = f"https://raw.githubusercontent.com/{board['repo']}/{board['commit']}/"
        for name, expected in board["files"].items():
            folder = "cam" if name.startswith("Manufacturing") else "design"
            dest = root / folder / Path(name).name
            dest.parent.mkdir(parents=True, exist_ok=True)
            if dest.exists():
                data = dest.read_bytes()
            else:
                with urlopen(base + quote(name), timeout=90) as response:
                    data = response.read()
            header = f"blob {len(data)}\0".encode()
            if hashlib.sha1(header + data).hexdigest() != expected:
                raise ValueError(f"Git blob mismatch for {name}")
            if not dest.exists():
                dest.write_bytes(data)
            print(expected, dest)


if __name__ == "__main__":
    fetch(Path(sys.argv[1]))
