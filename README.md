# ARIADNE Maker

ARIADNE Maker is a browser tool for preparing the data files of an **ARIADNE** listening map. ARIADNE is a web interface that lets people walk along researcher-defined paths through a site and hear spatial room impulse responses measured there.

**Open it:** https://lunavalentin.github.io/ARIADNE_Maker/

In ARIADNE Maker you open a plan of the site, import the measurement positions from a CSV file, and draw the walking paths and the barriers. You then link each source to its receivers and export the three JSON files that ARIADNE reads: `irs.json`, `paths.json` and `barriers.json`.

Everything runs in your browser. Your plans, CSV files and JSON files are never uploaded anywhere.

![The fictional example: two chambers, a main path through the receivers, a side path joined to it, a barrier in the narrowing, and source-receiver links](examples/example_preview.png)

ARIADNE Maker goes with the paper *Designing Accessible Archaeoacoustics: Interactive Web-Based Interfaces for Exploring Acoustic Heritage* by Luna Valentin, Celeste Betancur Gutiérrez and Jonathan Berger (I3DA 2026).

## Try the example

Open the page and press **Example**. This loads a fictional two-chamber plan (20 m × 12 m) and six measurement positions from [`examples/example_irs.csv`](examples/example_irs.csv). Draw a path through the receivers (**A**), a side path (**S**) and a barrier (**B**), then press **Export JSON**. [`examples/example_output/`](examples/example_output/) holds the files that result, and the image above shows the example map that produced them. The example contains no data from a real site.

## Workflow

1. **Plan.** Open a PNG, JPG or SVG plan, or drop it onto the page. ARIADNE Maker stores every position relative to this image (0 to 1 across, 0 to 1 down), so ARIADNE must show the same image or one with the same framing.
2. **Scale.** With **M**, click both ends of something whose length you know (the plan's scale bar, a wall you measured), then type that length in metres. ARIADNE Maker works out the plan's width in metres and fills **Plan → Width (m)**, which ARIADNE needs (`map.widthMetres` in its `config.json`). **Shift** keeps the line level or upright. The line stays on the plan, labelled, until you draw another, and comes back when the files are reopened. A CSV with bounds also gives the width (below), and you can type it.
3. **Measurement positions.** Import a CSV file (format below), or place nodes by hand with **N**.
4. **Paths.** Draw the main path with **A** and side paths with **S**:
   - each click adds a point;
   - points snap to nodes and to other paths;
   - a point dropped on another path becomes a shared junction, which is what lets ARIADNE's walking animation move from one path to the other;
   - hold **Alt** to place a point without snapping;
   - finish with **Enter**, **X**, a double-click or a right-click;
   - **Backspace** removes the last point and **Esc** cancels.
5. **Barriers.** Draw them with **B**. A barrier reduces the weight of the impulse responses behind it, as heard from the listener. Its *attenuation* runs from 1 (fully blocked) to 0 (no effect).
6. **Links.** With **L**, click a source node and then a receiver node. Then type the impulse-response file name, and the rotation if needed, in Properties. Clicking the same node twice makes a co-located response.
7. **Edit.** **V** selects, and dragging moves a node or a path point. Imported and loaded objects are locked against accidental moves; untick *Locked* in Properties to move them. Renaming a node renames it in its links too. **Delete** removes the selection, and **Cmd/Ctrl+Z** undoes.
8. **Export.** **Export JSON** checks the map before writing the files. It reports links without a file, nodes that no link uses, and paths that touch no other path. It then downloads the three files, or, in Chrome and Edge, saves them into a folder you choose; it asks before replacing files that are already there.
9. **Preview.** **Preview in ARIADNE** opens your map in the [ARIADNE template](https://github.com/lunavalentin/ARIADNE_Template) engine, in a new tab, before you copy any file. The map goes from this tab to the other one inside your browser; nothing is uploaded. To hear it there, choose the folder that holds your impulse-response files. The preview uses the example's other settings, and the plan width from **Plan → Width (m)** (100 m if it is empty), so it is a quick check of the map, not your final site. To test with a copy of the engine on your computer, add `?ariadne=http://localhost:PORT/` to Maker's address (only local addresses are accepted).

To continue later, open the three JSON files with **Open JSON**, together with the same plan.

## CSV format

One row per measurement position. Column order does not matter, and Excel's UTF-8 CSV (with BOM) works.

| Column | Required | Meaning |
|---|---|---|
| `Loc_name` | yes | Unique name of the position, for example `S1` or `R3`. Links refer to positions by this name. |
| `x_abs`, `y_abs` | yes | Position in your own units, for example metres, with `y` pointing **up** (north on a usual plan). |
| `xmin`, `xmax`, `ymin`, `ymax` | yes | The extent of the plan image in the same units: `xmin` is the left edge of the image, `ymax` the top edge. |
| `Label` | no | Text shown for the position. |
| `Source` | no | With `IR_filename`, also creates the link *Source → Loc_name* with that file. Use the row's own name for a co-located response. |
| `IR_filename` | no | Impulse-response file of that link. Without `Source` it is not used. |

The position on the plan is `nx = (x_abs − xmin) / (xmax − xmin)` and `ny = 1 − (y_abs − ymin) / (ymax − ymin)`.

The import also fills **Plan → Width (m)** with `xmax − xmin`, assuming the CSV is in metres; change it if it is not. A width set with the Scale tool or typed by hand is kept; if the CSV bounds disagree with a scale line by more than 2 %, the import says so. ARIADNE needs that width in its `config.json` (`map.widthMetres`), and the export dialog shows the line to copy. If the bounds do not have the plan image's proportions, the import says so.

If any row has a problem, nothing is imported, and the message lists every problem by row number (as in a spreadsheet, with the header as row 1). The checks:
- a value that is not a number;
- equal bounds;
- a name that is already used;
- a position outside the bounds;
- a `Source` that doesn't exist;
- a `Source` without a file.

## The files ARIADNE reads

All coordinates are relative to the plan image: `x` (or `nx`) runs from 0 at the left edge to 1 at the right, and `y` (or `ny`) from 0 at the top to 1 at the bottom.

**`irs.json`**

```json
{
  "locations": [
    { "id": "S1", "Label": "Source, chamber A", "nx": 0.15, "ny": 0.5 }
  ],
  "acoustic_links": [
    { "source": "S1", "receiver": "R1", "file": "S1_R1.wav", "rotation": 0 }
  ]
}
```

- `id`: the position's name. `source` and `receiver` must match an `id` exactly.
- `file`: the impulse-response file, relative to ARIADNE's IR folder.
- `rotation`: a yaw offset in degrees that ARIADNE applies to that response's sound field (0 = none).

**`paths.json`**

```json
{
  "paths": [ [ { "x": 0.15, "y": 0.5 }, { "x": 0.3, "y": 0.416667 } ] ],
  "maker": { "paths": [ { "name": "Main path 1", "type": "MAIN_PATH" } ], "barriers": [ { "name": "Barrier 1", "segments": 1 } ], "planWidthMetres": 20, "scaleLine": { "x1": 0.05, "y1": 0.9333, "x2": 0.3, "y2": 0.9333, "metres": 5 } }
}
```

`paths` holds one list of points per path. ARIADNE ignores the `maker` block; ARIADNE Maker uses it to restore names, side-path types, multi-segment barriers, the plan width and the scale line (plan-relative ends and its length in metres, present only when the width comes from it) when the files are opened again.

**`barriers.json`**

```json
[ { "x1": 0.525, "y1": 0.386667, "x2": 0.525, "y2": 0.613333, "attenuation": 1 } ]
```

The file lists one entry per straight segment.

**Fields ARIADNE Maker does not edit are kept.** Fields that some ARIADNE sites add, such as `kind`, a lowercase `label`, per-link `metrics` or `distance_m`, `paths_by_source` or point `id`s, are written back exactly as they were loaded. One exception: `paths_by_source` is not updated when you redraw the paths, and the export says so.

ARIADNE also needs its own `config.json` (title, plan image, audio folders, test sounds). That file belongs to the ARIADNE site, not to ARIADNE Maker.

## Keyboard shortcuts

| Key | Action |
|---|---|
| V A S B N L M | Select, Main path, Side path, Barrier, Node, IR link, Scale |
| Shift (held) | Keep the scale line level or upright |
| Enter, X, double-click, right-click | Finish the shape being drawn |
| Backspace | Remove the last point (while drawing), or delete the selection |
| Esc | Cancel the shape, the pending link or the scale line, or deselect; in a text field, leave the field |
| Alt (held) | Place a point without snapping |
| Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z | Undo, redo |
| + − 0 | Zoom in, zoom out, fit the plan |
| Space+drag, scroll | Pan |
| Pinch, Ctrl+scroll | Zoom |

Shortcuts are ignored while you type in a field.

## Run it locally

The page is static: there is no build step and nothing to install. Clone the repository, then in its folder run:

```
python3 -m http.server 8000
```

Open http://localhost:8000. Opening `index.html` directly as a file also works, but then the **Example** button cannot load the example files; open them from the `examples` folder with the buttons instead.

## Tests

[`tests/test_web.py`](tests/test_web.py) drives the real page in headless Chromium with mouse clicks and key presses. [`tests/TESTS.md`](tests/TESTS.md) lists what each test checks.

```
python3 -m pip install playwright
python3 -m playwright install chromium
python3 tests/test_web.py                  # run the tests
python3 tests/test_web.py --write-example  # also rebuild examples/example_output/ and the preview image
```

One test (T07) checks the exported paths with the path-graph rules of the ARIADNE engine. These rules are re-implemented in Python from the engine's code. The test also runs a control that must fail without the shared junction, so the check can fail for the right reason.

## Browsers

The automated tests run in Chromium. **Save into a folder** is available only in Chrome and Edge; other browsers download the three files.

## Credits and licence

ARIADNE Maker by Luna Leila Valentin. Please credit it as "ARIADNE Maker by Luna Leila Valentin" with a link to this repository.

You may use, modify and publish it for non-commercial work, such as research, teaching, heritage outreach and art, without asking. Commercial use needs written permission. The plans, positions, impulse responses and data files you make with it remain yours. See [LICENSE](LICENSE).

ARIADNE Maker replaces an earlier Python/Tkinter version of the tool, and reads and writes the same file formats.

The page loads the fonts Outfit and Inter from Google Fonts (SIL Open Font License 1.1); without a connection it uses the system font. Nothing else is loaded from elsewhere, and your files never leave your computer.
