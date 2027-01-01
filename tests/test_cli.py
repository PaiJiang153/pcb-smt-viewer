"""Exercise the public commands, including the legacy Altium entry point."""
import io
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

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

    def test_altium_matches_named_sheets_and_warns_when_missing(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        self.addCleanup(sys.path.pop, 0)
        from parsers import altium

        # Only R2 has no source sheet and can use the default schematic.
        # R3 and R4 name the legacy .sch sheet with and without its extension.
        rows = [b"|SOURCEDESIGNATOR=R1|SOURCEHIERARCHICALPATH=Missing|\0",
                b"|SOURCEDESIGNATOR=R2|\0",
                b"|SOURCEDESIGNATOR=R3|SOURCEHIERARCHICALPATH=Legacy.sch|\0",
                b"|SOURCEDESIGNATOR=R4|SOURCEHIERARCHICALPATH=Legacy|\0"]
        components = b"".join(struct.pack("<I", len(row)) + row for row in rows)
        parameters = {
            "Available.SchDoc": {"R1": {"Value": "1k", "MPN": "WRONG"},
                                 "R2": {"Value": "2k", "MPN": "KNOWN"}},
            "Legacy.SCH": {"R3": {"Value": "3k", "MPN": "LEGACY3"},
                           "R4": {"Value": "4k", "MPN": "LEGACY4"}},
        }
        with tempfile.TemporaryDirectory() as tmp:
            sch = Path(tmp) / "Available.SchDoc"
            sch.touch()
            sch.with_name("Legacy.SCH").touch()
            with patch.object(altium.olefile, "OleFileIO") as pcb, \
                    patch.object(altium, "read_schdoc_params",
                                 side_effect=lambda path: parameters[Path(path).name]):
                pcb.return_value.openstream.side_effect = (
                    lambda name: io.BytesIO(
                        components if name == "Components6/Data" else b""))
                board = altium.build_data("board.PcbDoc", str(sch))
        r1, r2, r3, r4 = board["components"]
        self.assertFalse(r1.get("mpn"))
        self.assertFalse(r1.get("value"))
        self.assertEqual((r2["value"], r2["mpn"]), ("2k", "KNOWN"))
        self.assertEqual((r3.get("value"), r3.get("mpn")), ("3k", "LEGACY3"))
        self.assertEqual((r4.get("value"), r4.get("mpn")), ("4k", "LEGACY4"))
        self.assertEqual(board["meta"]["stats"]["sch_matched"], 3)
        self.assertTrue(any("1 个元件没有在原理图里匹配到参数" in w
                            for w in board["meta"]["warnings"]))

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

            board = json.loads(data.read_text(encoding="utf-8"))
            board["pads"][0]["w"] += 0.1
            data.write_text(json.dumps(board), encoding="utf-8")
            cli("build_html.py", data, html, "--title", "Test Board", "--no-readme")
            board_id = re.compile(r'"boardId":"([0-9a-f]+)"')
            self.assertNotEqual(board_id.search(page).group(1),
                                board_id.search(html.read_text(encoding="utf-8")).group(1))


if __name__ == "__main__":
    unittest.main()
