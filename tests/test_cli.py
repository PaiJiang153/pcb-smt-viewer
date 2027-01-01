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

    def test_altium_does_not_borrow_parameters_for_a_missing_named_sheet(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        self.addCleanup(sys.path.pop, 0)
        from parsers import altium

        # The available sheet has both references, but only R2 has no source
        # sheet in the PCB record and can use the single-sheet fallback.
        rows = [b"|SOURCEDESIGNATOR=R1|SOURCEHIERARCHICALPATH=Missing|\0",
                b"|SOURCEDESIGNATOR=R2|\0"]
        components = b"".join(struct.pack("<I", len(row)) + row for row in rows)
        parameters = {"R1": {"Value": "1k", "MPN": "WRONG"},
                      "R2": {"Value": "2k", "MPN": "KNOWN"}}
        with tempfile.TemporaryDirectory() as tmp:
            sch = Path(tmp) / "Available.SchDoc"
            sch.touch()
            with patch.object(altium.olefile, "OleFileIO") as pcb, \
                    patch.object(altium, "read_schdoc_params", return_value=parameters):
                pcb.return_value.openstream.side_effect = (
                    lambda name: io.BytesIO(
                        components if name == "Components6/Data" else b""))
                board = altium.build_data("board.PcbDoc", str(sch))
        r1, r2 = board["components"]
        self.assertFalse(r1.get("mpn"))
        self.assertFalse(r1.get("value"))
        self.assertEqual((r2["value"], r2["mpn"]), ("2k", "KNOWN"))
        self.assertEqual(board["meta"]["stats"]["sch_matched"], 1)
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
