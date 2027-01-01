"""Exercise the public commands, including the legacy Altium entry point."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
KICAD = ROOT / "tests/fixtures/kicad/simple.kicad_pcb"


def cli(script, *args):
    return subprocess.check_output(
        [sys.executable, str(ROOT / "scripts" / script), *map(str, args)],
        cwd=ROOT, encoding="utf-8")


class ViewerCLI(unittest.TestCase):
    def test_backends(self):
        formats = cli("pcb2viewer.py", "--list-formats")
        for backend in ("altium", "kicad", "easyeda_pro", "easyeda_std", "gerber"):
            self.assertRegex(formats, r"(?m)^\s+" + backend + r"\s")
        self.assertIn("--format", cli("altium2viewer.py", "--help"))

    def test_repack(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            cli("pcb2viewer.py", "--format", "kicad", KICAD, out, "--json-only")
            data = out / "pcb_data.json"
            self.assertEqual(list(out.iterdir()), [data])
            self.assertEqual(len(json.loads(data.read_text(encoding="utf-8"))["components"]), 3)
            html = out / "standalone.html"
            cli("build_html.py", data, html, "--title", "Test Board", "--no-readme")
            page = html.read_text(encoding="utf-8")
            self.assertIn('"title":"Test Board"', page)
            self.assertNotRegex(page, r'/\*__(CSS|JS|DATA)__\*/|<script[^>]+src=|<link[^>]+href=')
            self.assertFalse(list(out.glob("*.md")))


if __name__ == "__main__":
    unittest.main()
