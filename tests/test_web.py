"""Automated tests of ARIADNE Maker in headless Chromium (Playwright).

    python3 -m pip install playwright && python3 -m playwright install chromium
    python3 tests/test_web.py                  # run every test
    python3 tests/test_web.py --write-example  # also rebuild examples/example_output/ and the preview image

Each test drives the real page with mouse clicks and key presses, the way a person would.
The list of tests, with what each one checks, is in tests/TESTS.md.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import traceback

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EX = os.path.join(ROOT, "examples")
WRITE = "--write-example" in sys.argv
ONLY = [a for a in sys.argv[1:] if a[:1] == "T" and a[1:].isdigit()]   # e.g. T28 T30: run only these
TMP = tempfile.mkdtemp(prefix="ariadne_maker_test_")
results = []

# Clicks of the example map, in plan pixels (the plan is 1000 x 600 px; 50 px = 1 m).
MAIN = [(150, 300), (300, 250), (475, 300), (650, 300), (825, 250)]     # S1 R1 R2 R3 R4
SIDE = [(380, 272), (330, 430), (150, 440)]                            # starts ON the R1-R2 segment
BARRIER = [(525, 232), (525, 368)]                                      # the curtain in the narrowing
NODE_PX = {"S1": (150, 300), "R1": (300, 250), "R2": (475, 300), "R3": (650, 300), "R4": (825, 250), "S2": (850, 400)}


# ------------------------------------------------------------------ helpers

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


class App:
    def __init__(self, browser, base, width=1440):
        self.ctx = browser.new_context(viewport={"width": width, "height": 860}, accept_downloads=True)
        self.pg = self.ctx.new_page()
        self.errors = []
        self.pg.on("pageerror", lambda e: self.errors.append(str(e)))
        self.pg.on("console", lambda m: self.errors.append(m.text) if m.type == "error" else None)
        self.downloads = []
        self.pg.on("download", lambda d: self.downloads.append(d))
        self.pg.goto(base)

    def js(self, expr, arg=None):
        return self.pg.evaluate(expr, arg)

    def S(self, expr):
        return self.js(f"(() => {{ const M = window.ARIADNE_MAKER, S = M.S; return {expr}; }})()")

    def dialog_text(self):
        self.pg.wait_for_selector("dialog[open]")
        return self.pg.inner_text("dialog")

    def press_dialog(self, value):
        # wait until this dialog is closed or replaced by the next one
        before = self.js("document.getElementById('dialog').innerHTML")
        self.pg.click(f"dialog[open] button[value='{value}']")
        self.pg.wait_for_function("b => { const d = document.getElementById('dialog'); return !d.open || d.innerHTML !== b; }", arg=before)
        self.pg.wait_for_timeout(30)

    def load_example(self):
        self.pg.click("#btnExample")
        txt = self.dialog_text()
        self.press_dialog("ok")
        return txt

    def at(self, x, y):
        return self.js("""([x, y]) => { const M = window.ARIADNE_MAKER, c = document.getElementById('canvas').getBoundingClientRect();
            const s = M.toScreen({x: x / M.S.W, y: y / M.S.H}); return [c.left + s.x, c.top + s.y]; }""", [x, y])

    def click(self, x, y, **kw):
        cx, cy = self.at(x, y)
        self.pg.mouse.click(cx, cy, **kw)
        self.pg.wait_for_timeout(40)

    def drag(self, a, b):
        ax, ay = self.at(*a); bx, by = self.at(*b)
        self.pg.mouse.move(ax, ay); self.pg.mouse.down()
        self.pg.mouse.move((ax + bx) / 2, (ay + by) / 2); self.pg.mouse.move(bx, by); self.pg.mouse.up()
        self.pg.wait_for_timeout(40)

    def key(self, k):
        self.pg.keyboard.press(k)
        self.pg.wait_for_timeout(20)

    def draw(self, tool_key, pts, finish="Enter"):
        self.key(tool_key)
        for p in pts:
            self.click(*p)
        if finish:
            self.key(finish)

    def link(self, a, b, file=None):
        self.key("l")
        self.click(*NODE_PX[a]); self.click(*NODE_PX[b])
        if file is not None:
            self.pg.fill("#pFile", file)

    def build_example(self):
        self.load_example()
        self.draw("a", MAIN)
        self.draw("s", SIDE)
        self.draw("b", BARRIER)
        self.link("S2", "R4", "S2_R4.wav")
        self.key("Escape")

    def export_download(self):
        self.downloads.clear()
        self.pg.click("#btnExport")
        self.dialog_text()
        self.press_dialog("download")
        t0 = time.time()
        while len(self.downloads) < 3 and time.time() - t0 < 10:
            self.pg.wait_for_timeout(100)
        out = tempfile.mkdtemp(dir=TMP)
        for d in self.downloads:
            d.save_as(os.path.join(out, d.suggested_filename))
        return out

    def open_json(self, folder, names=("irs.json", "paths.json", "barriers.json")):
        self.pg.set_input_files("#fileJson", [os.path.join(folder, n) for n in names])
        return self.dialog_text()

    def import_csv(self, path):
        self.pg.set_input_files("#fileCsv", path)
        return self.dialog_text()

    def close(self):
        self.ctx.close()


def load_dir(d):
    return {n: json.load(open(os.path.join(d, n), encoding="utf-8")) for n in ("irs.json", "paths.json", "barriers.json")}


def write(path, text):
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(text)
    return path


def engine_reachable(paths, plan_w, plan_h, world_w=1000.0):
    """Path graph of the deployed ARIADNE engine (scripts/map.js, startAnimation), re-implemented:
    vertices chained along each polyline; any two vertices closer than 50 world px joined; a vertex
    1-75 px from another segment joined to that segment's ends. Returns the set of reachable vertices
    from the first vertex of the first path, and the total number of vertices."""
    world_h = world_w * plan_h / plan_w
    nodes, adj = [], {}
    for poly in paths:
        prev = None
        for p in poly:
            i = len(nodes); nodes.append((p["x"] * world_w, p["y"] * world_h)); adj[i] = set()
            if prev is not None:
                adj[i].add(prev); adj[prev].add(i)
            prev = i
    d2 = lambda a, b: ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5
    for i in range(len(nodes)):
        for j in range(i + 1, len(nodes)):
            if d2(nodes[i], nodes[j]) < 50:
                adj[i].add(j); adj[j].add(i)
    for i, n in enumerate(nodes):
        for poly in paths:
            for k in range(len(poly) - 1):
                a = (poly[k]["x"] * world_w, poly[k]["y"] * world_h); b = (poly[k + 1]["x"] * world_w, poly[k + 1]["y"] * world_h)
                dx, dy = b[0] - a[0], b[1] - a[1]; l2 = dx * dx + dy * dy
                t = max(0, min(1, ((n[0] - a[0]) * dx + (n[1] - a[1]) * dy) / l2)) if l2 else 0
                d = d2(n, (a[0] + t * dx, a[1] + t * dy))
                if 1 < d < 75:
                    ia = next((m for m, q in enumerate(nodes) if abs(q[0] - a[0]) < 1 and abs(q[1] - a[1]) < 1), None)
                    ib = next((m for m, q in enumerate(nodes) if abs(q[0] - b[0]) < 1 and abs(q[1] - b[1]) < 1), None)
                    if ia is not None and ib is not None:
                        adj[i] |= {ia, ib}; adj[ia].add(i); adj[ib].add(i)
    seen, stack = {0}, [0]
    while stack:
        for m in adj[stack.pop()]:
            if m not in seen:
                seen.add(m); stack.append(m)
    return seen, len(nodes)


# ------------------------------------------------------------------ tests

def test(name):
    def deco(fn):
        fn.test_name = name
        TESTS.append(fn)
        return fn
    return deco


TESTS = []


def check(cond, what):
    if not cond:
        raise AssertionError(what)


@test("T01 page opens without errors and shows the empty state")
def t01(app):
    check(app.pg.is_visible("#empty"), "empty state not shown")
    check(app.S("S.tool") == "MAIN_PATH", "default tool is not Main path")


@test("T02 example: plan 1000x600, 6 nodes and 5 links from the CSV, nodes locked")
def t02(app):
    txt = app.load_example()
    check("6 positions and 5 links" in txt, f"import message: {txt!r}")
    check(app.S("[S.W, S.H]") == [1000, 600], "plan size")
    check(app.S("S.items.filter(i => i.type === 'NODE' && i.locked).length") == 6, "6 locked nodes")
    check(app.S("S.items.filter(i => i.type === 'IR_LINK').map(l => l.source + '>' + l.receiver + ':' + l.file).join(' ')") ==
          "S1>R1:S1_R1.wav S1>R2:S1_R2.wav S1>R3:S1_R3.wav S1>R4:S1_R4.wav S2>S2:S2_S2.wav", "links from the Source column")


@test("T03 CSV coordinates: S1 at (3 m, 6 m) -> nx 0.15, ny 0.5 (y flipped); quoted label with a comma kept")
def t03(app):
    app.load_example()
    s1 = app.S("S.items.find(i => i.name === 'S1')")
    check(s1["pts"][0] == {"x": 0.15, "y": 0.5}, f"S1 at {s1['pts'][0]}")
    check(app.S("S.items.find(i => i.name === 'R3').label") == "Chamber B, entrance", "label with comma")


@test("T04 a main path clicked near the nodes snaps exactly onto them")
def t04(app):
    app.load_example()
    app.draw("a", [(x + 4, y - 3) for x, y in MAIN])
    pts = app.S("S.items.find(i => i.type === 'MAIN_PATH').pts")
    want = app.S("['S1','R1','R2','R3','R4'].map(n => S.items.find(i => i.name === n).pts[0])")
    check(pts == want, f"path points {pts} != node positions {want}")


@test("T05 a side path started on a main-path segment becomes a shared junction (M3)")
def t05(app):
    app.load_example()
    app.draw("a", MAIN)
    app.draw("s", SIDE)
    main = app.S("S.items.find(i => i.type === 'MAIN_PATH').pts")
    side = app.S("S.items.find(i => i.type === 'SIDE_PATH').pts")
    check(len(main) == 6, f"main path has {len(main)} points, expected 6 (junction inserted)")
    check(side[0] in main, "side path start is not a vertex of the main path")
    check(main.index(side[0]) == 2, "junction inserted at the wrong place")


@test("T06 a side path can start on a bend of the main path that is not a node (M2)")
def t06(app):
    app.load_example()
    app.draw("a", [(150, 300), (400, 150), (650, 300)])
    app.draw("s", [(401, 151), (420, 60)])
    check(app.S("S.items.filter(i => i.type === 'SIDE_PATH').length") == 1, "side path not created")
    side = app.S("S.items.find(i => i.type === 'SIDE_PATH').pts")
    main = app.S("S.items.find(i => i.type === 'MAIN_PATH').pts")
    check(side[0] == main[1], "side path does not start on the bend")
    check(len(main) == 3, "the bend was duplicated")


@test("T07 ARIADNE's path graph reaches every path (control: without the junction it does not)")
def t07(app):
    app.build_example()
    paths = app.S("M.buildExport()['paths.json'].paths")
    seen, n = engine_reachable(paths, 1000, 600)
    check(len(seen) == n, f"engine reaches {len(seen)} of {n} path vertices")
    # control: remove the inserted junction from the main path, as the old Python tool produced it
    side0 = paths[1][0]
    broken = [[v for v in paths[0] if v != side0], paths[1]]
    seen_b, n_b = engine_reachable(broken, 1000, 600)
    check(len(seen_b) < n_b, "control failed: the check would not have caught a missing junction")


@test("T08 switching tool with a button while drawing keeps the shape's own type (M1)")
def t08(app):
    app.load_example()
    app.key("a"); app.click(150, 300); app.click(300, 100)
    app.pg.click(".tools button[data-tool='BARRIER']")
    types = app.S("S.items.filter(i => !['NODE','IR_LINK'].includes(i.type)).map(i => i.type)")
    check(types == ["MAIN_PATH"], f"got {types}")
    check(app.S("S.tool") == "BARRIER", "tool did not change")


@test("T09 a pending link source is cleared when the tool changes (M4)")
def t09(app):
    app.load_example()
    app.key("l"); app.click(*NODE_PX["S1"])
    app.key("n"); app.key("l")
    app.click(*NODE_PX["R3"])
    n = app.S("S.items.filter(i => i.type === 'IR_LINK').length")
    check(n == 5, f"a link was created from a stale source ({n} links)")
    check(app.S("S.linkFrom") is not None, "R3 should now be the pending source")


@test("T10 IR links: click source then receiver, type the file; same node twice = co-located")
def t10(app):
    app.load_example()
    app.link("S2", "R4", "S2_R4.wav")
    app.pg.fill("#pRotation", "90")
    app.link("R2", "R2", "R2_R2.wav")
    ls = app.S("S.items.filter(i => i.type === 'IR_LINK').slice(-2).map(l => [l.source, l.receiver, l.file, l.rotation])")
    check(ls == [["S2", "R4", "S2_R4.wav", 90], ["R2", "R2", "R2_R2.wav", 0]], f"got {ls}")


@test("T11 renaming a node renames it in its links; a duplicate name is refused (M5)")
def t11(app):
    app.load_example()
    app.key("v"); app.click(*NODE_PX["S1"])
    app.pg.fill("#pName", "Source1")
    srcs = app.S("[...new Set(S.items.filter(i => i.type === 'IR_LINK').map(l => l.source))]")
    check(srcs == ["Source1", "S2"], f"link sources {srcs}")
    app.pg.fill("#pName", "R1")
    check(app.S("S.items.filter(i => i.name === 'R1').length") == 1, "duplicate name accepted")
    check("already called" in app.pg.inner_text("#pErr"), "no duplicate-name message")


@test("T12 automatic node names stay unique after a delete (M6)")
def t12(app):
    app.load_example()
    app.key("n"); app.click(100, 100); app.click(200, 100)
    app.key("v"); app.click(100, 100); app.key("Delete")
    app.key("n"); app.click(300, 100)
    names = app.S("S.items.filter(i => i.name.startsWith('Loc_')).map(i => i.name)")
    check(len(names) == len(set(names)) == 2, f"names {names}")


@test("T13 deleting a node that has links asks first; Cancel keeps it, confirm removes node and links")
def t13(app):
    app.load_example()
    app.key("v"); app.click(*NODE_PX["S1"]); app.key("Delete")
    txt = app.dialog_text()
    check("4 IR links" in txt, f"dialog: {txt!r}")
    app.press_dialog("cancel")
    check(app.S("S.items.length") == 11, "Cancel changed something")
    app.key("Delete"); app.dialog_text(); app.press_dialog("both")
    check(app.S("S.items.length") == 6, f"{app.S('S.items.length')} objects left, expected 6")


@test("T14 typing letters in a property field does not switch tools or draw")
def t14(app):
    app.load_example()
    app.link("S2", "R4")
    app.pg.click("#pFile"); app.pg.keyboard.type("bans_lx.wav")
    check(app.S("S.tool") == "IR_LINK", f"tool switched to {app.S('S.tool')}")
    check(app.S("S.items.find(i => i.type === 'IR_LINK' && i.receiver === 'R4' && i.source === 'S2').file") == "bans_lx.wav", "file not typed")


@test("T15 barrier attenuation can be set and is exported (M13)")
def t15(app):
    app.load_example()
    app.draw("b", BARRIER)
    app.pg.fill("#pAtt", "0.6")
    b = app.S("M.buildExport()['barriers.json']")
    check(len(b) == 1 and b[0]["attenuation"] == 0.6, f"barriers {b}")


@test("T16 undo and redo")
def t16(app):
    app.load_example()
    app.draw("a", MAIN)
    n = app.S("S.items.length")
    app.key("Meta+z")
    check(app.S("S.items.length") == n - 1, "undo did not remove the path")
    app.key("Meta+Shift+z")
    check(app.S("S.items.length") == n, "redo did not restore the path")


@test("T17 export downloads irs.json, paths.json and barriers.json in the documented format")
def t17(app):
    app.build_example()
    d = app.export_download()
    check(sorted(os.listdir(d)) == ["barriers.json", "irs.json", "paths.json"], f"files {os.listdir(d)}")
    data = load_dir(d)
    irs = data["irs.json"]
    check(set(irs) == {"locations", "acoustic_links"}, f"irs keys {set(irs)}")
    check(all(set(l) == {"id", "Label", "nx", "ny"} for l in irs["locations"]), "location fields")
    check(all(set(l) == {"source", "receiver", "file", "rotation"} for l in irs["acoustic_links"]), "link fields")
    check(len(irs["acoustic_links"]) == 6, "6 links")
    check(len(data["paths.json"]["paths"]) == 2 and "maker" in data["paths.json"], "paths + maker block")
    check(all(set(b) == {"x1", "y1", "x2", "y2", "attenuation"} for b in data["barriers.json"]), "barrier fields")
    check(data == app.S("M.buildExport()"), "downloaded files differ from the export")
    if WRITE:
        out = os.path.join(EX, "example_output")
        os.makedirs(out, exist_ok=True)
        for n in ("irs.json", "paths.json", "barriers.json"):
            shutil.copy(os.path.join(d, n), os.path.join(out, n))
        app.key("Escape"); app.key("v"); app.pg.click("#btnFit")
        app.js("document.getElementById('hint').style.visibility = 'hidden'"); app.pg.wait_for_timeout(150)
        app.pg.locator("#stage").screenshot(path=os.path.join(EX, "example_preview.png"))


@test("T18 export -> open -> export again gives identical files, path types and names restored (M14)")
def t18(app):
    app.build_example()
    app.key("v"); app.pg.click("#list li:has-text('Barrier 1')"); app.pg.fill("#pName", "Curtain")
    d1 = app.export_download()
    txt = app.open_json(d1)
    if "Replace" in txt:
        app.press_dialog("replace"); txt = app.dialog_text()
    check("6 nodes, 6 links, 2 paths, 1 barriers" in txt, f"load message {txt!r}")
    app.press_dialog("ok")
    check(app.S("S.items.filter(i => i.type === 'SIDE_PATH').map(i => i.name)") == ["Side path 1"], "side path type lost")
    check(app.S("S.items.filter(i => i.type === 'BARRIER').map(i => i.name)") == ["Curtain"], "barrier name lost")
    d2 = app.export_download()
    check(load_dir(d1) == load_dir(d2), "second export differs")


@test("T19 data Maker does not edit is kept: extra fields, lowercase label, paths_by_source, vertex ids (M7)")
def t19(app):
    d = tempfile.mkdtemp(dir=TMP)
    irs = {"locations": [{"id": "A", "kind": "source", "label": "Hall A", "nx": 0.2, "ny": 0.3},
                         {"id": "B", "kind": "receiver", "label": "Hall B", "nx": 0.6, "ny": 0.3}],
           "acoustic_links": [{"source": "A", "receiver": "B", "label": "A to B", "file": "B.flac", "rotation": 0.0,
                               "distance_m": 12.5, "metrics": {"today": {"level": 3.7, "c50": -7.2}}}],
           "site_note": "fictional"}
    paths = {"paths": [[{"x": 0.2, "y": 0.3, "id": "A"}, {"x": 0.6, "y": 0.3, "id": "B"}]],
             "paths_by_source": {"A": [[{"x": 0.2, "y": 0.3}, {"x": 0.6, "y": 0.3}]]}}
    barriers = [{"x1": 0.4, "y1": 0.1, "x2": 0.4, "y2": 0.5, "attenuation": 0.5, "note": "curtain"}]
    for n, v in (("irs.json", irs), ("paths.json", paths), ("barriers.json", barriers)):
        json.dump(v, open(os.path.join(d, n), "w"))
    app.pg.set_input_files("#filePlan", os.path.join(EX, "example_plan.png")); app.pg.wait_for_timeout(200)
    app.open_json(d); app.press_dialog("ok")
    out = app.S("M.buildExport()")
    loc = out["irs.json"]["locations"][0]
    check(loc == {"id": "A", "label": "Hall A", "nx": 0.2, "ny": 0.3, "kind": "source"}, f"location {loc}")
    check(out["irs.json"]["acoustic_links"][0] == irs["acoustic_links"][0], "link extras")
    check(out["irs.json"]["site_note"] == "fictional", "top-level irs key")
    check(out["paths.json"]["paths"] == paths["paths"], "vertex ids")
    check(out["paths.json"]["paths_by_source"] == paths["paths_by_source"], "paths_by_source")
    check(out["barriers.json"] == barriers, "barrier extras / attenuation")


@test("T20 a broken JSON file loads nothing and names the problem")
def t20(app):
    d = tempfile.mkdtemp(dir=TMP)
    write(os.path.join(d, "irs.json"), '{"locations": [}')
    txt = app.open_json(d, ("irs.json",))
    check("Nothing loaded" in txt and "irs.json" in txt and "not valid JSON" in txt, f"dialog {txt!r}")
    app.press_dialog("ok")
    check(app.S("S.items.length") == 0, "something was loaded")


@test("T21 a CSV with bad rows imports nothing and lists every problem by row")
def t21(app):
    app.load_example()
    p = write(os.path.join(TMP, "bad.csv"),
              "Loc_name,x_abs,y_abs,Label,Source,IR_filename,xmin,xmax,ymin,ymax\n"
              "A1,1,1,ok,,,0,20,0,12\n"
              "A2,x,1,bad number,,,0,20,0,12\n"
              "A3,2,2,empty bounds,,,0,0,0,12\n"
              "A1,3,3,duplicate,,,0,20,0,12\n"
              "A5,4,4,unknown source,ZZ,f.wav,0,20,0,12\n"
              "A6,40,4,outside,,,0,20,0,12\n"
              "S1,5,5,exists already,,,0,20,0,12\n"
              "A8,6,6,source without file,A1,,0,20,0,12\n")
    txt = app.import_csv(p)
    for frag in ("Nothing imported", "Row 3 (A2): x_abs", "Row 4 (A3): xmin equals xmax", "Row 5: A1 is already used in row 2",
                 "Row 6 (A5): Source “ZZ”", "Row 7 (A6): the position is outside", "Row 8: a node called S1 already exists",
                 "Row 9 (A8): Source is given but IR_filename is empty"):
        check(frag in txt, f"missing {frag!r} in {txt!r}")
    app.press_dialog("ok")
    check(app.S("S.items.length") == 11, "rows were imported")
    p2 = write(os.path.join(TMP, "nocol.csv"), "name,x,y\nA,1,1\n")
    txt = app.import_csv(p2)
    check("Missing columns" in txt, f"dialog {txt!r}")


@test("T22 CSV from Excel: BOM, CRLF and a quoted line break")
def t22(app):
    p = write(os.path.join(TMP, "excel.csv"),
              "﻿Loc_name,x_abs,y_abs,Label,xmin,xmax,ymin,ymax\r\n"
              "P1,10,6,\"Two\r\nlines\",0,20,0,12\r\n"
              "P2,5,3,Galería Sur,0,20,0,12\r\n")
    txt = app.import_csv(p)
    check("2 positions" in txt, f"dialog {txt!r}")
    app.press_dialog("ok")
    check(app.S("S.items.map(i => i.label)") == ["Two\r\nlines", "Galería Sur"], app.S("S.items.map(i => i.label)"))


@test("T23 a locked node cannot be dragged; unlocked, it moves and a path point on it follows")
def t23(app):
    app.load_example()
    app.draw("a", MAIN)
    app.key("v")
    app.drag(NODE_PX["R2"], (480, 340))
    check(app.S("S.items.find(i => i.name === 'R2').pts[0]") == {"x": 0.475, "y": 0.5}, "locked node moved")
    app.click(*NODE_PX["R2"]); app.pg.uncheck("#propLocked")
    app.drag(NODE_PX["R2"], (480, 340))
    r2 = app.S("S.items.find(i => i.name === 'R2').pts[0]")
    check(abs(r2["x"] - 0.48) < 0.003 and abs(r2["y"] - 340 / 600) < 0.003, f"R2 at {r2}")
    check(app.S("S.items.find(i => i.type === 'MAIN_PATH').pts[2]") == r2, "path point did not follow the node")


@test("T24 export lists problems: link without a file, a path that touches no other path")
def t24(app):
    app.load_example()
    app.draw("a", MAIN)
    app.draw("s", [(300, 450), (500, 470)])
    app.link("S2", "R4")
    w = " | ".join(app.S("M.exportWarnings()"))
    check("S2 → R4 has no IR file" in w, w)
    check("“Side path 1” shares no point" in w, w)


@test("T25 phone width (400 px): the page does not scroll sideways")
def t25(app):
    app.pg.set_viewport_size({"width": 400, "height": 800})
    app.load_example()
    sw = app.js("document.documentElement.scrollWidth")
    check(sw <= 400, f"page is {sw}px wide")


@test("T26 Preview in ARIADNE opens the public engine and hands it the map and plan; other addresses are refused")
def t26(app):
    # the engine's page is replaced by a stand-in that asks for the data, as the real one does
    stand_in = """<!doctype html><title>stand-in</title><script>
      window.addEventListener('message', e => { if (e.source === opener) window.got = e.data; });
      opener.postMessage({type: 'ariadne-preview-ready'}, '*');</script>"""
    seen = []
    def fulfil(route):
        seen.append(route.request.url)
        route.fulfill(status=200, body=stand_in, headers={"Content-Type": "text/html"})
    app.ctx.route("https://lunavalentin.github.io/ARIADNE_Template/**", fulfil)
    app.build_example()
    with app.ctx.expect_page() as info:
        app.pg.click("#btnPreview")
    pv = info.value
    pv.wait_for_function("window.got && window.got.type === 'ariadne-preview'", timeout=10000)
    check(seen and seen[0] == "https://lunavalentin.github.io/ARIADNE_Template/index.html?preview", seen)
    got = pv.evaluate("({n: got.irs.locations.length, links: got.irs.acoustic_links.length, paths: got.paths.paths.length, bars: got.barriers.length, blob: got.plan instanceof Blob, size: got.plan.size})")
    exp = app.js("(() => { const d = window.ARIADNE_MAKER.buildExport(); return {n: d['irs.json'].locations.length, links: d['irs.json'].acoustic_links.length, paths: d['paths.json'].paths.length, bars: d['barriers.json'].length}; })()")
    check(got["blob"] and got["size"] > 1000, got)
    check(pv.evaluate("got.widthMetres") == 20, "plan width not sent to the preview")
    check({k: got[k] for k in exp} == exp, (got, exp))
    pv.close()
    # ?ariadne= may only point to a local copy of the engine
    for q, want in [("http://localhost:8001/", "http://localhost:8001/"), ("http://127.0.0.1:9/x", "http://127.0.0.1:9/x/"),
                    ("https://example.com/", "https://lunavalentin.github.io/ARIADNE_Template/"), ("javascript:alert(1)", "https://lunavalentin.github.io/ARIADNE_Template/")]:
        app.pg.goto(app.pg.url.split("?")[0] + "?ariadne=" + q)
        got_url = app.js("window.ARIADNE_MAKER.ariadneURL()")
        check(got_url == want, (q, got_url))


@test("T27 Preview in ARIADNE without a plan explains what to do")
def t27(app):
    app.pg.click("#btnPreview")
    check("Open a plan first" in app.dialog_text(), app.dialog_text())
    app.press_dialog("ok")


@test("T28 dragging a junction moves the point of every path on it, so the paths stay joined")
def t28(app):
    app.load_example()
    app.draw("a", MAIN)
    app.draw("s", SIDE)
    j = app.S("S.items.find(i => i.type === 'SIDE_PATH').pts[0]")
    app.key("v")
    app.drag((j["x"] * 1000, j["y"] * 600), (j["x"] * 1000 + 20, j["y"] * 600 - 30))
    main = app.S("S.items.find(i => i.type === 'MAIN_PATH').pts")
    side = app.S("S.items.find(i => i.type === 'SIDE_PATH').pts")
    check(side[0] != j, "the junction did not move")
    check(side[0] in main, f"the paths came apart: side {side[0]}, main {main}")
    app.key("Meta+z" if sys.platform == "darwin" else "Control+z")
    check(app.S("S.items.find(i => i.type === 'SIDE_PATH').pts[0]") == j and j in app.S("S.items.find(i => i.type === 'MAIN_PATH').pts"), "undo did not restore the junction")


@test("T29 bad entries in JSON files are named; mixed barrier attenuations are kept; an invalid property value is put back")
def t29(app):
    app.load_example()   # a plan, so clicks have positions
    d = tempfile.mkdtemp(dir=TMP)
    write(os.path.join(d, "irs.json"), json.dumps({"locations": [None, {"id": "A", "nx": 0.1, "ny": 0.1}], "acoustic_links": [7]}))
    txt = app.open_json(d, ("irs.json",))
    check("Nothing loaded" in txt and "location 1 is not an object" in txt and "link 1 is not an object" in txt, f"dialog {txt!r}")
    app.press_dialog("ok")
    # a Maker-written barrier whose two segments were given different attenuations by hand
    write(os.path.join(d, "paths.json"), json.dumps({"paths": [[{"x": 0.1, "y": 0.5}, {"x": 0.9, "y": 0.5}]], "maker": {"paths": [{"name": "P", "type": "MAIN_PATH"}], "barriers": [{"name": "Wall", "segments": 2}]}}))
    write(os.path.join(d, "barriers.json"), json.dumps([{"x1": 0.5, "y1": 0.2, "x2": 0.5, "y2": 0.4, "attenuation": 1}, {"x1": 0.5, "y1": 0.4, "x2": 0.6, "y2": 0.6, "attenuation": 0.3}]))
    txt = app.open_json(d, ("paths.json", "barriers.json"))
    if "Replace the current map" in txt:
        app.press_dialog("replace"); app.dialog_text()
    app.press_dialog("ok")
    bars = app.js("window.ARIADNE_MAKER.buildExport()['barriers.json'].map(b => b.attenuation)")
    check(bars == [1, 0.3], f"attenuations after loading: {bars}")
    # an attenuation of 1.5 is refused, and leaving the field puts back the value kept
    app.key("v")
    app.click(500, 180)   # the first barrier segment, from (500, 120) to (500, 240) on the plan
    uid = app.S("S.sel")
    check(uid and app.S(f"S.items.find(i => i.uid === {json.dumps(uid)}).type") == "BARRIER", f"selected {uid}")
    app.pg.fill("#pAtt", "1.5"); app.pg.press("#pAtt", "Tab"); app.pg.wait_for_timeout(50)
    check(app.js("Number(document.getElementById('pAtt').value)") == 1, "the field still shows 1.5")
    check(app.S(f"S.items.find(i => i.uid === {json.dumps(uid)}).attenuation") == 1, "the model changed")


@test("T30 touch: a pinch zooms and adds no point; a tap adds a point; Download keeps the unsaved-work warning")
def t30(app):
    browser, base = app.ctx.browser, app.pg.url.split("?")[0]
    app.close()
    app.ctx = browser.new_context(viewport={"width": 1000, "height": 800}, has_touch=True, accept_downloads=True)
    app.pg = app.ctx.new_page(); app.errors = []
    app.pg.on("pageerror", lambda e: app.errors.append(str(e)))
    app.pg.on("console", lambda m: app.errors.append(m.text) if m.type == "error" else None)
    app.downloads = []; app.pg.on("download", lambda d: app.downloads.append(d))
    app.pg.goto(base)
    app.load_example()
    app.key("a")
    cdp = app.ctx.new_cdp_session(app.pg)
    def touch(kind, pts):
        cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": x, "y": y, "id": i} for i, (x, y) in enumerate(pts)]})
    cx, cy = app.at(600, 120)
    s0 = app.S("S.view.s")
    touch("touchStart", [(cx - 30, cy)]); app.pg.wait_for_timeout(30)
    touch("touchStart", [(cx - 30, cy), (cx + 30, cy)])
    for k in range(1, 11):
        touch("touchMove", [(cx - 30 - 3 * k, cy), (cx + 30 + 3 * k, cy)]); app.pg.wait_for_timeout(16)
    touch("touchEnd", []); app.pg.wait_for_timeout(100)
    s1 = app.S("S.view.s")
    check(1.8 < s1 / s0 < 2.2, f"pinch zoom {s0} -> {s1}")
    check(app.S("S.draft.length") == 0, f"the pinch added {app.S('S.draft.length')} point(s)")
    tx, ty = app.at(600, 120)
    touch("touchStart", [(tx, ty)]); touch("touchEnd", []); app.pg.wait_for_timeout(100)
    check(app.S("S.draft.length") == 1, "a tap did not add a point")
    app.key("Escape")
    app.draw("a", MAIN)
    app.export_download()
    check(app.S("S.dirty") is True, "Download marked the work as saved")


@test("T31 plan width: from the CSV bounds (20 m), typed by hand, kept in paths.json, sent to the preview")
def t31(app):
    app.load_example()
    check(app.S("S.widthM") == 20 and app.js("document.getElementById('planWidth').value") == "20", app.S("S.widthM"))
    check("CSV bounds" in app.js("document.getElementById('planWidthNote').textContent"), "note")
    app.pg.fill("#planWidth", "-3"); app.pg.press("#planWidth", "Tab")
    check(app.S("S.widthM") == 20, "an invalid width was taken")
    app.pg.fill("#planWidth", "24.5"); app.pg.press("#planWidth", "Tab")
    check(app.S("S.widthM") == 24.5 and app.S("S.widthFrom") == "typed", app.S("S.widthM"))
    app.draw("a", MAIN)
    app.pg.click("#btnExport")
    txt = app.dialog_text()
    check('"widthMetres": 24.5' in txt, txt)
    app.press_dialog("cancel")
    check(app.js("window.ARIADNE_MAKER.buildExport()['paths.json'].maker.planWidthMetres") == 24.5, "not in paths.json")
    out = app.export_download()
    app.pg.goto(app.pg.url)   # fresh page, then reopen the files
    app.pg.wait_for_timeout(300)
    txt = app.open_json(out)
    app.press_dialog("ok")
    check(app.S("S.widthM") == 24.5 and app.S("S.widthFrom") == "file", "width not restored from paths.json")


@test("T32 scale tool: a 200 px line typed as 5 m makes the plan 25 m wide; kept over a CSV, saved and reopened, cleared by typing")
def t32(app):
    app.load_example()   # 1000 px plan, 20 m from the CSV
    app.key("m")
    check(app.S("S.tool") == "SCALE", "M does not choose the Scale tool")
    app.click(100, 500); app.key("Escape")
    check(app.S("S.scaleFrom") is None, "Esc did not cancel the line")
    app.click(100, 500)
    cx, cy = app.at(300, 520)
    app.pg.keyboard.down("Shift"); app.pg.mouse.click(cx, cy); app.pg.keyboard.up("Shift")   # Shift keeps it level
    txt = app.dialog_text()
    check("200 pixels" in txt, txt)
    app.pg.click("dialog[open] button[value='ok']")   # empty: refused, the dialog stays open
    check(app.js("document.getElementById('dialog').open") and "more than 0" in app.dialog_text(), "an empty length was accepted")
    app.pg.fill("#scaleMetres", "5"); app.pg.press("#scaleMetres", "Enter")
    app.pg.wait_for_function("!document.getElementById('dialog').open")
    sc = app.S("S.scale")
    check(sc and sc["y1"] == sc["y2"] and sc["metres"] == 5, f"scale line {sc}")
    # 25 m, up to the click landing on whole screen pixels (WebKit rounds them)
    w = app.S("S.widthM")
    check(abs(w - 25) < 0.125 and app.S("S.widthFrom") == "scale", app.S("[S.widthM, S.widthFrom]"))
    check(float(app.js("document.getElementById('planWidth').value")) == w, "Width (m) not filled")
    check("scale line (5 m)" in app.js("document.getElementById('planWidthNote').textContent"), "note")
    # a CSV no longer overrides it, and says so
    csv = write(os.path.join(TMP, "extra.csv"), "Loc_name,x_abs,y_abs,xmin,xmax,ymin,ymax\nX9,10,6,0,20,0,12\n")
    txt = app.import_csv(csv)
    app.press_dialog("ok")
    check(app.S("S.widthM") == w and "scale line" in txt, f"CSV replaced the scale ({app.S('S.widthM')}): {txt}")
    check(app.js("window.ARIADNE_MAKER.buildExport()['paths.json'].maker.scaleLine.metres") == 5, "scale line not in paths.json")
    out = app.export_download()
    app.pg.goto(app.pg.url); app.pg.wait_for_timeout(300)
    app.open_json(out); app.press_dialog("ok")
    check(app.S("S.widthFrom") == "scale" and app.S("S.scale.metres") == 5 and app.S("S.widthM") == w, "scale line not restored")
    # typing a width replaces the scale line
    app.pg.fill("#planWidth", "30"); app.pg.press("#planWidth", "Tab")
    check(app.S("S.scale") is None and app.S("S.widthFrom") == "typed", "typed width kept the old scale line")


# ------------------------------------------------------------------ runner

def main():
    port = free_port()
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"], cwd=ROOT,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}/"
    try:
        for _ in range(50):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close(); break
            except OSError:
                time.sleep(0.1)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            for fn in TESTS:
                if ONLY and fn.test_name.split()[0] not in ONLY:
                    continue
                app = App(browser, base)
                try:
                    fn(app)
                    if app.errors:
                        raise AssertionError("console errors: " + "; ".join(app.errors))
                    results.append((fn.test_name, True, ""))
                except Exception as e:
                    msg = str(e) if isinstance(e, AssertionError) else traceback.format_exc(limit=2)
                    results.append((fn.test_name, False, msg))
                finally:
                    app.close()
            browser.close()
    finally:
        srv.terminate()
        shutil.rmtree(TMP, ignore_errors=True)
    for name, ok, msg in results:
        print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"\n     {msg}"))
    failed = sum(1 for _, ok, _ in results if not ok)
    print(f"\n{len(results) - failed} passed, {failed} failed")
    if WRITE and not failed:
        print("Example output written to examples/example_output/ and examples/example_preview.png")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
