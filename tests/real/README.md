# Real-board acceptance

These pinned files are separate from the bundled fixtures. The downloader uses raw files from the upstream commits and verifies the Git blob IDs in the manifest. Only the named PCB and schematic files, copper, silkscreen, outline, drill files and placement CSV are downloaded. Keep generated or downloaded data outside the tracked tree.

| Board and revision | Attribution | Upstream snapshot | PCB file commit | Licence |
|---|---|---|---|---|
| Mitayi-Pico-D1 r0.6, RP2040 development board | Vishnu Mohanan, CIRCUITSTATE Electronics LLP | [8411224](https://github.com/CIRCUITSTATE/Mitayi-Pico-D1/tree/8411224b5795dd74843ff87e8ead096f1e13e11d) | [4a8ca4b](https://github.com/CIRCUITSTATE/Mitayi-Pico-D1/commit/4a8ca4bf085ecfe0a869cecc2d6e1939d31af3da) | [MIT](https://github.com/CIRCUITSTATE/Mitayi-Pico-D1/blob/8411224b5795dd74843ff87e8ead096f1e13e11d/LICENSE), © 2020 CIRCUITSTATE Electronics LLP |
| Polanduino v1, RP2040 development board | Mirek (mirko electronics), mfolejewski | [8ffaca2](https://github.com/mfolejewski/Polanduino/tree/8ffaca2cfd2a05c155788f30f08c495dbedbc06a) | [dd0c3d7](https://github.com/mfolejewski/Polanduino/commit/dd0c3d7f956b545b8187f05e8244054dc4cd794d) | [CERN OHL v1.2](https://github.com/mfolejewski/Polanduino/blob/8ffaca2cfd2a05c155788f30f08c495dbedbc06a/LICENSE.pdf), [project notice](https://github.com/mfolejewski/Polanduino/blob/8ffaca2cfd2a05c155788f30f08c495dbedbc06a/readme.md#license) |

From the repository root with Python 3.9+ and Node installed:

```sh
python3 -m pip install olefile
npm install --no-save --no-package-lock playwright@1.56.1
./node_modules/.bin/playwright install --only-shell chromium
real=$(mktemp -d)
python3 tests/real/fetch.py "$real"
python3 tests/real/audit.py "$real"
node tests/real/viewer.mjs "$real"
```

The browser script copies each generated HTML to an isolated location, blocks HTTP requests and exercises both 1440×900 desktop and 390×844 simulated touch. Screenshots and desktop PDF reports are saved under `"$real/browser"`. The bundled CI remains independent of these downloads.

| Input | Source checks | Offline desktop | Offline simulated touch |
|---|---|---|---|
| `Mitayi-Pico-D1.kicad_pcb` | Pass. 75 footprints (62 top, 13 bottom), 288 pads. Reference, layer, package, value, MPN and placement checked against the original S-expressions. Pad center, size, layer, number and angle checked per footprint. | Pass | Pass |
| `Polanduino_v1.PcbDoc` + `[01] MCU.SchDoc` + `[02] Arduino.SchDoc` | Pass. 99 records (99 top, 0 bottom), 261 pads, 356 vias in output. Compared original OLE component and pad records, both schematic sheets and source MPN/values. | Pass | Pass |
| `Polanduino_v1.GTL/GBL/GTO/GBO/GM1`, three drill files, `Pick Place for Polanduino_v1.csv` | Pass for placement records, contour and pad spot checks. 55/55 CSV rows (55 top, 0 bottom), 1,453 copper flashes and drill markers combined. Pad centers at C1/R8 agree with Altium. Full package-to-pad parity fails. | Pass | Pass |

Desktop and touch runs cover cross-side search on KiCad, group counts, group navigation, zoom, one placement, reload, clearing progress, JSON restore, placement/BOM CSV and HTML report. Desktop also renders the report as PDF. All six runs used Chromium 156.0.8078.47.

## Findings and coverage limits

- KiCad r0.6 stores C1 pad orientation as 90° on the board. The old parser combined this with the footprint angle to yield 180°. The source audit checks this and the rest of the board's pad records. The 75 entries include 20 graphics or other footprints without pads. The board contains repeated `G***` references and three footprint anchors outside the outline (J3/J4/J5).
- Polanduino originally populated parameters from one schematic sheet (40/99 matches). The PCB names two source sheets. Both are now matched (99/99), including C1's `CL05A225MQ5NNNC` and U502's `TD1583PR`. Blank source values and prototype tags such as TBD/DNP remain. All actual component placements in this board are on top. A real bottom-side Altium component is outside this test's coverage.
- Polanduino's duplicated GM1 strokes previously produced a fallback rectangle. The recovered 101-point contour uses the GM1 layer. An earlier part could also claim a neighbor's flash, or leave a two-pad collinear package unassigned. C1 and R8 now have both pads at the same centers as in the PcbDoc. The browser test clicks and taps the SW2 placement anchor, which previously fell outside the bounding box of its one attributed flash.
- The placement CSV uses the assembly origin. Adding (117.000, 100.300) mm matches the PcbDoc anchors for 53/55 rows. J33 CSV (4.9625, 37.3999) differs from the normalized PcbDoc anchor (3.7000, 37.4000); J92 CSV (10.7500, 16.1000) differs from (7.3000, 18.5000). Both exports retain their own source coordinates and the same footprint and angle. Gerber retains the CSV comment field; the CSV has no independent MPN column.
- Gerber has no authoritative component-to-pad mapping in this board. U1 has 5 attributed flashes in this view versus 57 Pads6 records. 306 macro flashes are approximated and 31,995 clear-polarity operations are skipped. Use the native CAD files for pin-accurate checks and fabrication. The test observes copper and plated/unplated drill markers; it does not validate complete slot rendering.
- The tested touch interface is Chromium emulation. This does not include physical phone behavior, assembly results or untested projects.
