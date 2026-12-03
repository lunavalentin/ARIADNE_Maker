# Changelog

## 1.1.0 — 2026-12-03

- **Preview in ARIADNE**: opens the map being edited in the ARIADNE template engine (https://lunavalentin.github.io/ARIADNE_Template/), in a new tab. The plan and the three JSON files go from tab to tab with `postMessage`, inside the browser; nothing is uploaded. For testing with a local copy of the engine, `?ariadne=http://localhost:PORT/` (only local addresses are accepted).
- Tests T26 and T27.
- Fixes from a review before release:
  - dragging a junction point moves it on every path that shares it, so the paths stay joined (before, only one path's point moved);
  - with a finger: a two-finger pinch zooms and pans, and a point or node is added when the finger lifts, so a pinch adds nothing; an interrupted drag is undone;
  - the canvas follows a change of pixel density (window moved to another screen);
  - Ctrl+click on a Mac acts as a right click; Space no longer sticks when the window loses focus; one mouse-wheel notch with Ctrl zooms by 1.28 instead of 2.7; a trackpad pinch in Safari zooms the plan instead of the page;
  - JSON files with entries that are not objects, or a link rotation that is not a number, are refused with the problem named (before, nothing happened);
  - a Maker barrier whose segments have different attenuations is split on opening, so no attenuation is lost;
  - an invalid value in Properties (an attenuation above 1, an empty rotation, a name already used) is put back when the field is left, so the field shows what will be exported;
  - **Download** no longer marks the work as saved, since a browser can block the second and third file; the export dialog says to check that all three arrived;
  - the *Load example* dialog says that undo does not bring the plan image back;
  - the preview listens for the engine before reading the plan, and `?ariadne=` ignores a query or hash in the address.
- **New look**, the same as the ARIADNE template: one fixed dark theme (dark glass panels, ARIADNE red for the active tool and the main button, Outfit and Inter fonts from Google Fonts, system font offline). Layout, controls and the drawing on the plan are unchanged; colour swatches in the object list get a light outline so the black main-path swatch shows.
- **Plan → Width (m)**: the plan's width in metres, filled from the CSV bounds (`xmax − xmin`) or typed. It goes to the preview (before, always 100 m), is kept in the `maker` block of `paths.json` (`planWidthMetres`), and the export dialog shows the `map.widthMetres` line for ARIADNE's `config.json`. The CSV import warns when the bounds do not have the plan image's proportions.
- **Scale tool** (**M**): trace a line over something whose length you know, such as the plan's scale bar, and type its length in metres; the plan width follows (`metres × image width ÷ line length in pixels`). Shift keeps the line level or upright. The line stays on the plan with its length, is kept in the `maker` block of `paths.json` (`scaleLine`) and comes back on reopening; a new plan image keeps it (it is stored relative to the plan). A CSV import no longer replaces a width set with the Scale tool and says when its bounds disagree; typing a width removes the line.
- Note on 1.0.0 below: the ARIADNE template now also joins paths where a point lies on another path's segment. Shared points remain the most reliable junction.
- Tests T28 (junction drag), T29 (bad JSON entries, mixed attenuations, invalid property), T30 (touch, Download), T31 (plan width), T32 (scale tool).

## 1.0.0 — 2026-12-03

ARIADNE Maker as a static web page, replacing the earlier Python/Tkinter version.

- Same CSV columns and output files (`irs.json`, `paths.json`, `barriers.json`), plus an optional CSV `Source` column that creates the source → receiver links on import.
- A side path dropped on another path becomes a shared junction point, so ARIADNE's walking animation can cross from one path to the other. The Python version placed the point on the segment without adding it to the path, and ARIADNE ignores such points.
- Fields ARIADNE Maker does not edit are kept when files are opened and exported again. Before, `kind`, `label`, `metrics`, `distance_m`, `paths_by_source` and point `id`s were dropped.
- Path types, path and barrier names, and multi-segment barriers come back when the files are reopened, via a `maker` block that ARIADNE ignores.
- Changing tool while drawing keeps the shape's own type. A pending link source is forgotten when the tool changes. Renaming a node renames it in its links. Automatic names stay unique. Deleting a node that has links asks first.
- A CSV with any bad row imports nothing and lists every problem by row number.
- Barrier attenuation can be set (0–1). Undo and redo. Select tool. Drag and drop. Save into a folder (Chrome, Edge).
- Automated tests in headless Chromium (`tests/test_web.py`, list in `tests/TESTS.md`).
