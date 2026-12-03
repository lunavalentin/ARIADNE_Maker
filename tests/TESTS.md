# Tests

## Automated (`python3 tests/test_web.py`)

Each test opens the page in headless Chromium, drives it with mouse clicks and key presses on the fictional example, and also fails if the browser console shows an error.

| # | What it checks |
|---|---|
| T01 | The page opens without errors and shows the empty state. |
| T02 | **Example** loads the 1000 × 600 px plan, 6 nodes and the 5 links given by the CSV `Source` column; imported nodes are locked. |
| T03 | CSV coordinates: S1 at (3 m, 6 m) on a 20 × 12 m plan gives nx 0.15 and ny 0.5 (y flipped). A quoted label with a comma is kept. |
| T04 | A main path clicked a few pixels off the nodes snaps exactly onto them. |
| T05 | A side path started on a main-path segment inserts a shared junction point into the main path, at the right place. |
| T06 | A side path can start on a bend of the main path that is not a node: the click adds a point and doesn't select the path. |
| T07 | Using ARIADNE's own path-graph rules, every exported path point can be reached. As a control, the same paths without the junction point are disconnected, so the check can fail. |
| T08 | Switching tool with a toolbar button while drawing saves the shape with the type it was drawn with. |
| T09 | A pending link source is forgotten when the tool changes: one click afterwards doesn't create a link. |
| T10 | Link creation: source click, receiver click, typed file and rotation; the same node twice gives a co-located link. |
| T11 | Renaming a node renames it in its links; a name already used by another node is refused with a message. |
| T12 | Automatic node names stay unique after a delete. |
| T13 | Deleting a node that has links asks first: Cancel keeps everything, confirming removes the node and its links. |
| T14 | Typing letters such as b, a, s, n, l, x in a property field neither switches tools nor draws. |
| T15 | Barrier attenuation can be set and is exported. |
| T16 | Undo and redo. |
| T17 | Export downloads exactly `irs.json`, `paths.json` and `barriers.json`, with the fields given in the README, identical to what the page built. |
| T18 | Export → open the three files → export again gives identical files; a side path's type and a renamed barrier come back. |
| T19 | Fields ARIADNE Maker doesn't edit (`kind`, a lowercase `label`, link `metrics` and `distance_m`, `paths_by_source`, point `id`s, extra top-level keys, extra barrier fields) are written back unchanged. |
| T20 | A broken JSON file loads nothing and the message names the file and the problem. |
| T21 | A CSV with bad rows imports nothing and lists every problem with its row number (bad number, equal bounds, duplicate name, unknown Source, outside the bounds, name already in the map, Source without a file, missing columns). |
| T22 | A CSV saved by Excel (BOM, CRLF, a quoted line break, accents) is read correctly. |
| T23 | A locked node can't be dragged; once unlocked it moves, and the path point on it moves with it. |
| T24 | The export check reports a link without an IR file and a path that touches no other path. |
| T25 | At phone width (400 px) the page does not scroll sideways. |
| T26 | **Preview in ARIADNE** opens the public engine's address and hands it the plan (as an image file) and the same data as Export; `?ariadne=` accepts only local addresses. |
| T27 | **Preview in ARIADNE** without a plan says to open one first. |
| T28 | Dragging a junction point (Select tool) moves it on both paths, which stay joined; undo puts it back. |
| T29 | JSON entries that are not objects are refused and named; a Maker barrier with two attenuations keeps both; an attenuation of 1.5 is refused and the field shows the value kept. |
| T30 | With a touch screen, a pinch zooms by the fingers' spread and adds no point, and a tap adds one; after **Download** the page still warns about unsaved work. |
| T31 | **Plan → Width (m)** is 20 from the example CSV's bounds; an invalid value is refused; a typed width shows in the export dialog, is written to `paths.json` and comes back when the files are reopened; T26 also checks that the preview receives it. |
| T32 | **Scale tool**: M chooses it, Esc cancels the first end; a level (Shift) line of 200 px typed as 5 m makes the plan 25 m wide and fills Width (m); an empty length is refused and the dialog stays open; a later CSV keeps the scale width and says why; the line is written to `paths.json`, comes back on reopening, and typing a width removes it. |

## By hand (after publishing)

These can't be automated here: real browsers other than Chromium, the trackpad, folder access, and your own data.

1. **Chrome, live page.** Open the GitHub Pages link and press **Example**. Draw a main path, a side path and a barrier, link S2 → R4, and press **Export JSON** → **Download**. Expected: three files in Downloads, and the side path's first point is shared with the main path (white dot).
2. **Chrome, folder.** **Export JSON** → **Save into a folder…**, choose an empty folder, then save again into the same folder. Expected: the second save asks before replacing the three files.
3. **Safari and Firefox.** Repeat test 1. Safari may ask once whether to allow several downloads.
4. **Trackpad and mouse.** Pinch to zoom, two-finger scroll to pan, Space+drag to pan. A double-click and a right-click each finish a shape.
5. **Drag and drop.** Drop a plan, a CSV file and three JSON files onto the page.
6. **Your own data, on a copy, never in the repository.** Copy a site's `irs.json`, `paths.json`, `barriers.json` and its plan to a scratch folder, then open them. Expected: the positions line up with the plan. Export, then compare with the originals: the only differences should be the added `maker` block and the key order.
7. **GitHub.** The README renders, its preview image shows, and the Pages link opens the tool.
8. **Preview.** Once the ARIADNE template is online, press **Example**, then **Preview in ARIADNE**. Expected: a new tab with the same map; choosing a folder of IR files there lets you hear it.
