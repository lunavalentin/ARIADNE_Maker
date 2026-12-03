# Changelog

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
