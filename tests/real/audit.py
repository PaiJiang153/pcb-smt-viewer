"""Compare CLI output to the pinned PCB source records and fabrication files."""
from collections import Counter
import csv
import json
from math import cos, radians, sin
from pathlib import Path
import re
import struct
import subprocess
import sys

import olefile


def close(actual, expected, tolerance=0.001):
    assert abs(actual - expected) <= tolerance, (actual, expected)


def kicad(source, data):
    text = source.read_text(encoding="utf-8")
    blocks = re.findall(r'^\t\(footprint "([^"]+)"\n(.*?)^\t\)', text, re.M | re.S)
    assert len(blocks) == len(data["components"]) == 75
    by_index = {}
    for p in data["pads"]:
        by_index.setdefault(p["c"], []).append(p)
    for i, ((fp, block), c) in enumerate(zip(blocks, data["components"])):
        props = dict(re.findall(r'^\t\t\(property "([^"]+)" "([^"]*)"', block, re.M))
        layer = re.search(r'^\t\t\(layer "([FB]).Cu"\)', block, re.M)[1]
        at = re.search(r'^\t\t\(at ([^)]*)\)', block, re.M)[1].split()
        x, y, rot = map(float, (at + ["0"])[:3])
        assert (c["d"], c["fp"], c["val"], c["side"]) == (
            props["Reference"], fp, props["Value"], "top" if layer == "F" else "bottom")
        assert c.get("mpn", "") == props.get("MPN", "")
        close(c["x"], x)
        close(c["y"], -y)
        close(c["rot"], rot % 360, 0.01)
        pads = re.findall(r'^\t\t\(pad "([^"]*)".*?\n(.*?)^\t\t\)', block, re.M | re.S)
        assert len(pads) == len(by_index.get(i, [])) == c["np"]
        for (number, body), p in zip(pads, by_index.get(i, [])):
            px, py, angle = map(float, (re.search(r'\(at ([^)]*)\)', body)[1].split() + ["0"])[:3])
            w, h = map(float, re.search(r'\(size ([^)]*)\)', body)[1].split())
            layers = re.search(r'\(layers ([^)]*)\)', body)[1]
            expected_layer = "MULTILAYER" if '"*.Cu"' in layers else "BOTTOM" if '"B.Cu"' in layers else "TOP"
            assert (p["p"], p["l"]) == (number, expected_layer)
            a = radians(rot)
            close(p["x"], x + px * cos(a) + py * sin(a))
            close(p["y"], -y + px * sin(a) - py * cos(a))
            close(p["w"], w)
            close(p["h"], h)
            close(p["r"], angle % 360, 0.01)
    assert len(data["pads"]) == 288
    assert Counter(c["side"] for c in data["components"]) == {"top": 62, "bottom": 13}
    print("KiCad: 75/75 footprints, 288/288 pads, 62 top / 13 bottom; source fields match")


def records(raw):
    pos = 0
    while pos < len(raw):
        size, = struct.unpack_from("<I", raw, pos)
        pos += 4
        record = raw[pos:pos + size].decode("latin-1").rstrip("\0")
        yield dict(field.split("=", 1) for field in record.split("|") if "=" in field)
        pos += size


def pad_records(raw):
    """Read the unrounded coordinates, ownership and size from Pads6."""
    pos = 0
    while pos < len(raw):
        assert raw[pos] == 2
        pos += 1
        chunks = []
        for _ in range(6):
            size, = struct.unpack_from("<I", raw, pos)
            pos += 4
            chunks.append(raw[pos:pos + size])
            pos += size
        name, _, _, _, properties, _ = chunks
        c, = struct.unpack_from("<H", properties, 7)
        x, y, w, h = struct.unpack_from("<iiii", properties, 13)
        yield name[1:1 + name[0]].decode("latin-1"), c, properties[0], (x, y, w, h)


def altium(source, data):
    with olefile.OleFileIO(source) as ole:
        components = list(records(ole.openstream("Components6/Data").read()))
        count, = struct.unpack("<I", ole.openstream("Pads6/Header").read())
        pads = list(pad_records(ole.openstream("Pads6/Data").read()))
    assert len(components) == len(data["components"]) == 99
    assert count == len(pads) == len(data["pads"]) == 261
    for (number, owner, layer, geometry), pad in zip(pads, data["pads"]):
        assert (pad["p"], pad["c"], pad["l"]) == (number, owner, {1: "TOP", 32: "BOTTOM", 74: "MULTILAYER"}[layer])
        for key, raw in zip(("x", "y", "w", "h"), geometry):
            close(pad[key], raw * 0.00000254)
    sch = {}
    for path in source.parent.glob("*.SchDoc"):
        with olefile.OleFileIO(path) as ole:
            fields = list(records(ole.openstream("FileHeader").read()))
        refs = {r["OwnerIndex"]: r["Text"] for r in fields if r.get("RECORD") == "34"}
        sch[path.stem] = {(refs[r["OwnerIndex"]], r["Name"]): r.get("Text", "")
                          for r in fields if r.get("RECORD") == "41" and r.get("OwnerIndex") in refs}
    for src, c in zip(components, data["components"]):
        assert (c["d"], c["fp"], c["side"]) == (src["SOURCEDESIGNATOR"], src["PATTERN"], "top")
        for key in ("x", "y"):
            close(c[key], 0.0254 * float(src[key.upper()].removesuffix("mil")))
        close(c["rot"], float(src["ROTATION"]))
        fields = sch[src["SOURCEHIERARCHICALPATH"]]
        assert c.get("value", "") == fields.get((c["d"], "Value"), "")
        mpn = fields.get((c["d"], "ManufacturerPartNumber"), "").strip() or fields.get((c["d"], "MPN"), "")
        assert c.get("mpn", "") == mpn
    c1 = next(i for i, c in enumerate(data["components"]) if c["d"] == "C1")
    assert sorted(p["p"] for p in data["pads"] if p["c"] == c1) == ["1", "2"]
    print("Altium: 99/99 components and 261/261 pads by stream headers, all top, both schematic sheets")


def gerber(centroid, data, pcb):
    text = centroid.read_text()
    rows = list(csv.DictReader(text[text.index('"Designator",'):].splitlines()))
    assert len(rows) == len(data["components"]) == 55
    originals = {c["d"]: c for c in pcb["components"]}
    offsets = {}
    for row, c in zip(rows, data["components"]):
        a = originals[c["d"]]
        assert (c["d"], c["fp"], c["comment"], c["side"]) == (
            row["Designator"], row["Footprint"], row["Comment"], "top")
        assert (a["fp"], a["side"], a["value"]) == (c["fp"], c["side"], c["comment"])
        close(c["x"], float(row["Center-X(mm)"]))
        close(c["y"], float(row["Center-Y(mm)"]))
        close(c["rot"] % 360, float(row["Rotation"]) % 360)
        close(c["rot"] % 360, a["rot"] % 360)
        offsets[c["d"]] = (round(a["x"] - c["x"], 3), round(a["y"] - c["y"], 3))
    assert {k: v for k, v in offsets.items() if v != (117.0, 100.3)} == {
        "J33": (115.737, 100.3), "J92": (113.55, 102.7)}
    assert data["meta"]["source"]["outline_file"] == "Polanduino_v1.GM1"
    assert len(data["outline"][0]) == 101
    assert len(data["pads"]) == 1453
    assert [x["hits"] for x in data["meta"]["gerber"]["drill"]] == [5, 402, 14]
    for ref in ("C1", "R8"):
        ci = next(i for i, c in enumerate(data["components"]) if c["d"] == ref)
        p1 = {(round(p["x"] + 117, 3), round(p["y"] + 100.3, 3))
              for p in data["pads"] if p["c"] == ci}
        ai = pcb["components"].index(originals[ref])
        p2 = {(round(p["x"], 3), round(p["y"], 3)) for p in pcb["pads"] if p["c"] == ai}
        assert p1 == p2 and len(p1) == 2, (ref, p1, p2)
    print("Gerber: 55/55 placement CSV records; Altium offset agrees on 53/55, exceptions J33/J92")
    print("Gerber: 1453 copper flashes and drill markers combined; GM1 contour and C1/R8 pad centers confirmed")


def build(source, mode, root, *args):
    out = root / mode
    result = subprocess.run([sys.executable, "scripts/pcb2viewer.py", str(source), str(out), *args],
                            check=True, capture_output=True, text=True)
    print(result.stdout)
    assert f"识别为 : {mode}" in result.stdout
    return json.loads((out / "pcb_data.json").read_text(encoding="utf-8"))


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    kp = root / "design" / "Mitayi-Pico-D1.kicad_pcb"
    ap = root / "design" / "Polanduino_v1.PcbDoc"
    csv_file = root / "cam" / "Pick Place for Polanduino_v1.csv"
    kicad(kp, build(kp, "kicad", root))
    pcb = build(ap, "altium", root)
    altium(ap, pcb)
    gerber(csv_file, build(root / "cam", "gerber", root, "--centroid", str(csv_file)), pcb)
