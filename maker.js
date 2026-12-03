/* ARIADNE Maker: prepare the data files of an ARIADNE listening map in the browser.
 *
 * Load a plan image, import impulse-response positions from a CSV file, draw walking
 * paths and barriers, link sources to receivers, and export irs.json, paths.json and
 * barriers.json. Everything runs locally; no file leaves the computer.
 *
 * Copyright (c) 2026 Luna Leila Valentin. See LICENSE.
 */
"use strict";
(() => {

const SNAP_PX = 12;          // snapping radius on screen
const HIT_PX = 10;           // picking radius on screen
const ROUND = 1e6;           // new coordinates are stored with 6 decimals
const FILES = ["irs.json", "paths.json", "barriers.json"];
const COLOR = {
  MAIN_PATH: "#161616", SIDE_PATH: "#0a62c9", BARRIER: "#d93025",
  NODE: "#1e9e4a", IR_LINK: "#6b4fd8", SEL: "#ff9500", DRAFT: "#f5c400",
};
const KIND = { MAIN_PATH: "Main path", SIDE_PATH: "Side path", BARRIER: "Barrier", NODE: "Node", IR_LINK: "IR link" };
const TOOL_KEYS = { v: "SELECT", a: "MAIN_PATH", s: "SIDE_PATH", b: "BARRIER", n: "NODE", l: "IR_LINK", m: "SCALE" };

// ---------------------------------------------------------------- state

const S = {
  img: null, imgURL: "", planName: "", W: 0, H: 0,
  items: [],                       // all objects, see newItem()
  extras: { irs: {}, paths: {} },  // top-level keys of loaded files that Maker does not edit
  tool: "MAIN_PATH",
  draft: [],                       // points of the shape being drawn: {x, y, onto}
  linkFrom: null,                  // uid of the pending link source
  sel: null,                       // uid of the selected object
  view: { s: 1, ox: 0, oy: 0 }, fitted: true,
  mouse: null,                     // last pointer position, plan-normalised
  snap: null,                      // current snap target while drawing
  undo: [], redo: [],
  dirty: false,
  widthM: null, widthFrom: "",     // plan width in metres and where it came from: "csv", "typed", "file" or "scale"
  scale: null,                     // the scale line {x1, y1, x2, y2, metres}, plan-normalised, or null
  scaleFrom: null,                 // first end of the scale line being traced, or null
  shift: false,                    // Shift held during the last pointer move (keeps the scale line level)
  uid: 1,
};

function newItem(type, fields) {
  return Object.assign({
    uid: S.uid++, type, name: "", locked: false, pts: [],
    label: "", labelKey: "Label", idKey: "id", extra: {},
    source: "", receiver: "", file: "", rotation: 0,
    attenuation: 1, segExtras: null,
  }, fields);
}
const byUid = uid => S.items.find(i => i.uid === uid) || null;
const nodes = () => S.items.filter(i => i.type === "NODE");
const links = () => S.items.filter(i => i.type === "IR_LINK");
const isPath = i => i.type === "MAIN_PATH" || i.type === "SIDE_PATH";
const nodeByName = name => nodes().find(n => n.name === name) || null;
const r6 = v => Math.round(v * ROUND) / ROUND;

function uniqueName(prefix) {
  const used = new Set(S.items.map(i => i.name));
  let k = 1;
  while (used.has(prefix + k)) k++;
  return prefix + k;
}

// ---------------------------------------------------------------- undo

function snapshot() {
  return JSON.stringify({ items: S.items, extras: S.extras, uid: S.uid });
}
function restore(snap) {
  const o = JSON.parse(snap);
  S.items = o.items; S.extras = o.extras; S.uid = o.uid;
  if (S.sel && !byUid(S.sel)) S.sel = null;
  S.linkFrom = null;
}
function mutate(fn) {
  const before = snapshot();
  fn();
  S.undo.push(before);
  if (S.undo.length > 200) S.undo.shift();
  S.redo = [];
  S.dirty = true;
  refresh();
}
function undo() {
  if (!S.undo.length) return;
  S.redo.push(snapshot()); restore(S.undo.pop()); S.dirty = true; refresh();
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(snapshot()); restore(S.redo.pop()); S.dirty = true; refresh();
}

// ---------------------------------------------------------------- DOM

const $ = id => document.getElementById(id);
const canvas = $("canvas"), ctx = canvas.getContext("2d"), stage = $("stage");
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function dialog(title, bodyHTML, buttons) {
  // buttons: [[value, label, cls]]; resolves with the value of the button pressed ("" on Esc).
  const d = $("dialog");
  $("dlgTitle").textContent = title;
  $("dlgBody").innerHTML = bodyHTML;
  $("dlgButtons").innerHTML = buttons.map(([v, l, c]) =>
    `<button type="button" value="${esc(v)}" class="${c || ""}">${esc(l)}</button>`).join("");
  // Each dialog answers only its own buttons (a "close" event can arrive late and belong to the previous one).
  const my = ++dialogToken;
  return new Promise(res => {
    const done = v => { if (my !== dialogToken) return; dialogToken++; if (d.open) d.close(); res(v); };
    $("dlgButtons").querySelectorAll("button").forEach(b => b.addEventListener("click", () => done(b.value)));
    d.oncancel = ev => { ev.preventDefault(); done(""); };   // Esc (replaces the previous dialog's handler)
    if (d.open) d.close();
    d.showModal();
    const def = $("dlgButtons").querySelector("button.primary") || $("dlgButtons").querySelector("button");
    if (def) def.focus();
  });
}
let dialogToken = 0;
const info = (title, html) => dialog(title, html, [["ok", "OK", "primary"]]);
const errorList = errs => `<ul>${errs.slice(0, 60).map(e => `<li>${esc(e)}</li>`).join("")}</ul>` +
  (errs.length > 60 ? `<p>…and ${errs.length - 60} more.</p>` : "");

// ---------------------------------------------------------------- view

function resize() {
  const r = stage.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(r.width * dpr));
  canvas.height = Math.max(1, Math.round(r.height * dpr));
  if (S.fitted) fit(); else draw();
}
function fit() {
  if (!S.img) return;
  const r = stage.getBoundingClientRect();
  const s = Math.min(r.width / S.W, r.height / S.H) * 0.94;
  S.view = { s, ox: (r.width - S.W * s) / 2, oy: (r.height - S.H * s) / 2 };
  S.fitted = true;
  refresh();
}
function zoomAt(f, cx, cy) {
  const v = S.view, s = Math.min(40, Math.max(0.02, v.s * f));
  const k = s / v.s;
  S.view = { s, ox: cx - (cx - v.ox) * k, oy: cy - (cy - v.oy) * k };
  S.fitted = false;
  refresh();
}
const toScreen = p => ({ x: p.x * S.W * S.view.s + S.view.ox, y: p.y * S.H * S.view.s + S.view.oy });
const toPlan = (sx, sy) => ({ x: (sx - S.view.ox) / (S.W * S.view.s), y: (sy - S.view.oy) / (S.H * S.view.s) });
const sdist = (a, b) => { const A = toScreen(a), B = toScreen(b); return Math.hypot(A.x - B.x, A.y - B.y); };

function closestOnSeg(p, a, b) {
  // in screen space, so snapping is isotropic whatever the plan's aspect ratio
  const P = toScreen(p), A = toScreen(a), B = toScreen(b);
  const dx = B.x - A.x, dy = B.y - A.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / l2)) : 0;
  const q = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
  return { q, t, d: Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy)) };
}

// ---------------------------------------------------------------- snapping and picking

function snapTarget(p, family, exclude) {
  // exclude: a uid, or a Set of uids (the objects being dragged)
  const skip = uid => exclude instanceof Set ? exclude.has(uid) : uid === exclude;
  // family "PATH": IR nodes, path vertices, then path segments. "BARRIER": barrier vertices, then segments.
  // Vertices win over segments inside the radius, so junctions land on existing points.
  let best = null;
  const consider = (cand) => { if (cand.d <= SNAP_PX && (!best || cand.d < best.d)) best = cand; };
  const wantPath = family === "PATH";
  for (const it of S.items) {
    if (skip(it.uid)) continue;
    if (wantPath && it.type === "NODE") consider({ d: sdist(p, it.pts[0]), q: { ...it.pts[0] }, kind: "node", uid: it.uid });
    if ((wantPath && isPath(it)) || (!wantPath && it.type === "BARRIER"))
      it.pts.forEach((v, i) => consider({ d: sdist(p, v), q: { x: v.x, y: v.y }, kind: "vertex", uid: it.uid, i }));
  }
  if (best) return best;
  for (const it of S.items) {
    if (skip(it.uid)) continue;
    if (!((wantPath && isPath(it)) || (!wantPath && it.type === "BARRIER"))) continue;
    for (let i = 0; i < it.pts.length - 1; i++) {
      const c = closestOnSeg(p, it.pts[i], it.pts[i + 1]);
      if (c.d <= SNAP_PX && (!best || c.d < best.d)) best = { d: c.d, q: { x: r6(c.q.x), y: r6(c.q.y) }, kind: "segment", uid: it.uid, i };
    }
  }
  return best;
}

function pick(p) {
  // nodes first (drawn on top), then vertices, links, segments
  for (const it of [...nodes()].reverse()) if (sdist(p, it.pts[0]) <= HIT_PX) return { uid: it.uid, kind: "node", i: 0 };
  for (const it of S.items) {
    if (!(isPath(it) || it.type === "BARRIER")) continue;
    for (let i = 0; i < it.pts.length; i++) if (sdist(p, it.pts[i]) <= HIT_PX) return { uid: it.uid, kind: "vertex", i };
  }
  for (const l of links()) {
    const a = nodeByName(l.source), b = nodeByName(l.receiver);
    if (!a || !b) continue;
    if (a === b) { if (Math.abs(sdist(p, a.pts[0]) - 15) <= 5) return { uid: l.uid, kind: "link" }; continue; }
    if (closestOnSeg(p, a.pts[0], b.pts[0]).d <= 6) return { uid: l.uid, kind: "link" };
  }
  for (const it of S.items) {
    if (!(isPath(it) || it.type === "BARRIER")) continue;
    for (let i = 0; i < it.pts.length - 1; i++) if (closestOnSeg(p, it.pts[i], it.pts[i + 1]).d <= HIT_PX - 3) return { uid: it.uid, kind: "segment", i };
  }
  return null;
}

// ---------------------------------------------------------------- drawing tools

function setTool(t) {
  if (S.draft.length) finishShape(); // the shape keeps the type it was drawn with
  S.scaleFrom = null;
  S.tool = t;
  S.linkFrom = null;
  S.snap = null;
  refresh();
}

function addDraftPoint(p, freehand) {
  const fam = S.tool === "BARRIER" ? "BARRIER" : "PATH";
  const t = freehand ? null : snapTarget(p, fam);
  const q = t ? t.q : { x: r6(p.x), y: r6(p.y) };
  const last = S.draft[S.draft.length - 1];
  if (last && Math.abs(last.x - q.x) < 1e-9 && Math.abs(last.y - q.y) < 1e-9) return;
  S.draft.push({ x: q.x, y: q.y, onto: t && t.kind === "segment" && fam === "PATH" ? t.uid : null });
  refresh();
}

function finishShape() {
  const type = S.tool;
  if (S.draft.length < 2) { S.draft = []; S.snap = null; refresh(); return; }
  const pts = S.draft.map(d => ({ x: d.x, y: d.y }));
  const ontos = S.draft.filter(d => d.onto);
  S.draft = []; S.snap = null;
  mutate(() => {
    // Junctions: a point dropped on another path's segment becomes a vertex of that path too,
    // so ARIADNE's path graph joins the two paths (it ignores points lying exactly on a segment).
    for (const d of ontos) insertVertexOnPath(byUid(d.onto), d);
    const it = newItem(type, { name: uniqueName(KIND[type] + " "), pts });
    S.items.push(it);
    S.sel = it.uid;
  });
}

function insertVertexOnPath(path, p) {
  if (!path) return;
  if (path.pts.some(v => Math.abs(v.x - p.x) < 1e-9 && Math.abs(v.y - p.y) < 1e-9)) return;
  let bi = -1, bd = Infinity;
  for (let i = 0; i < path.pts.length - 1; i++) {
    const c = closestOnSeg(p, path.pts[i], path.pts[i + 1]);
    if (c.d < bd) { bd = c.d; bi = i; }
  }
  if (bi >= 0 && bd < 1) path.pts.splice(bi + 1, 0, { x: p.x, y: p.y });
}

function addNode(p) {
  mutate(() => {
    const it = newItem("NODE", { name: uniqueName("Loc_"), pts: [{ x: r6(p.x), y: r6(p.y) }] });
    S.items.push(it);
    S.sel = it.uid;
  });
}

function linkClick(hit) {
  if (!hit || hit.kind !== "node") { hint("Click a node: first the source, then the receiver."); return; }
  if (S.linkFrom === null) { S.linkFrom = hit.uid; refresh(); return; }
  const a = byUid(S.linkFrom), b = byUid(hit.uid);
  S.linkFrom = null;
  if (!a || !b) { refresh(); return; }
  mutate(() => {
    const it = newItem("IR_LINK", { source: a.name, receiver: b.name, name: "" });
    S.items.push(it);
    S.sel = it.uid;
  });
  setTimeout(() => { const f = $("pFile"); if (f) f.focus(); }, 0);
}

// ---------------------------------------------------------------- deleting

async function deleteSelected() {
  const it = byUid(S.sel);
  if (!it) return;
  if (it.type === "NODE") {
    const ls = links().filter(l => l.source === it.name || l.receiver === it.name);
    if (ls.length) {
      const v = await dialog(`Delete ${it.name}?`,
        `<p>${esc(it.name)} is used by ${ls.length} IR link${ls.length > 1 ? "s" : ""}. A link without its node cannot be shown in ARIADNE.</p>`,
        [["cancel", "Cancel"], ["both", `Delete node and ${ls.length} link${ls.length > 1 ? "s" : ""}`, "danger"]]);
      if (v !== "both") return;
      mutate(() => { S.items = S.items.filter(i => i !== it && !ls.includes(i)); S.sel = null; });
      return;
    }
  }
  mutate(() => { S.items = S.items.filter(i => i !== it); S.sel = null; });
}

// ---------------------------------------------------------------- pointer

let drag = null;     // {uid, i, moved, before} or {pan:true, sx, sy, ox, oy}
let spaceDown = false;
let lastClick = { t: 0, x: 0, y: 0 };

function evPos(e) { const r = canvas.getBoundingClientRect(); return { sx: e.clientX - r.left, sy: e.clientY - r.top }; }

const touches = new Map();   // pointerId -> {sx, sy} of the fingers on the canvas
let pinch = null;
canvas.addEventListener("pointerdown", e => {
  if (!S.img) return;
  canvas.setPointerCapture(e.pointerId);
  if (e.pointerType === "touch") {
    touches.set(e.pointerId, evPos(e));
    if (touches.size === 2) {   // second finger: cancel what the first one started and pinch instead
      if (drag && !drag.pan && drag.moved) restore(drag.before);
      if (pendingTap) pendingTap = null;
      drag = null;
      const [a, b] = [...touches.values()];
      pinch = { d: Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1, mx: (a.sx + b.sx) / 2, my: (a.sy + b.sy) / 2 };
      return;
    }
    if (touches.size > 2) return;
  }
  if (e.button === 0 && e.ctrlKey && /Mac/i.test(navigator.platform || navigator.userAgent)) return;   // Ctrl+click = right click (contextmenu)
  const { sx, sy } = evPos(e);
  const p = toPlan(sx, sy);
  if (e.button === 1 || spaceDown) { drag = { pan: true, sx, sy, ox: S.view.ox, oy: S.view.oy }; return; }
  if (e.button !== 0) return;
  const now = performance.now();
  const dbl = now - lastClick.t < 350 && Math.hypot(sx - lastClick.x, sy - lastClick.y) < 6;
  lastClick = { t: now, x: sx, y: sy };

  if (S.tool === "MAIN_PATH" || S.tool === "SIDE_PATH" || S.tool === "BARRIER") {
    if (dbl && S.draft.length >= 2) { finishShape(); lastClick.t = 0; return; }
    // with a finger, the point is added when it lifts, so the start of a pinch adds nothing
    if (e.pointerType === "touch") { pendingTap = { run: () => addDraftPoint(p, e.altKey), sx, sy }; return; }
    addDraftPoint(p, e.altKey);
    return;
  }
  if (S.tool === "SCALE") {
    const shift = e.shiftKey;
    if (e.pointerType === "touch") { pendingTap = { run: () => scaleClick(p, shift), sx, sy }; return; }   // on lift (see above)
    scaleClick(p, shift);
    return;
  }
  const hit = pick(p);
  if (S.tool === "IR_LINK") { linkClick(hit); return; }
  if (S.tool === "NODE") {
    if (hit && hit.kind === "node") { S.sel = hit.uid; refresh(); return; }
    if (e.pointerType === "touch") { pendingTap = { run: () => addNode(p), sx, sy }; return; }   // on lift (see above)
    addNode(p);
    return;
  }
  // SELECT
  if (!hit) { S.sel = null; drag = { pan: true, sx, sy, ox: S.view.ox, oy: S.view.oy }; refresh(); return; }
  S.sel = hit.uid;
  const it = byUid(hit.uid);
  if ((hit.kind === "node" || hit.kind === "vertex") && !it.locked) {
    drag = { uid: hit.uid, i: hit.i, moved: false, before: snapshot(), mates: [] };
    if (hit.kind === "vertex") {   // a junction: the other paths' points on it move too, so they stay joined
      const v = it.pts[hit.i], fam = it.type === "BARRIER";
      for (const o of S.items) if (o.uid !== it.uid && !o.locked && (fam ? o.type === "BARRIER" : isPath(o)))
        o.pts.forEach((w, k) => { if (Math.abs(w.x - v.x) < 1e-9 && Math.abs(w.y - v.y) < 1e-9) drag.mates.push([o, k]); });
    }
  }
  else if (it.locked && (hit.kind === "node" || hit.kind === "vertex")) hint(`${it.name} is locked. Untick “Locked” in Properties to move it.`);
  refresh();
});

canvas.addEventListener("pointermove", e => {
  if (!S.img) return;
  if (e.pointerType === "touch" && touches.has(e.pointerId)) {
    touches.set(e.pointerId, evPos(e));
    if (pinch && touches.size >= 2) {
      const [a, b] = [...touches.values()];
      const d = Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1, mx = (a.sx + b.sx) / 2, my = (a.sy + b.sy) / 2;
      S.view.ox += mx - pinch.mx; S.view.oy += my - pinch.my; S.fitted = false;
      zoomAt(d / pinch.d, mx, my);
      pinch = { d, mx, my };
      return;
    }
    if (pendingTap && Math.hypot(evPos(e).sx - pendingTap.sx, evPos(e).sy - pendingTap.sy) > 10) pendingTap = null;   // a drag, not a tap
  }
  const { sx, sy } = evPos(e);
  const p = toPlan(sx, sy);
  S.mouse = p; S.shift = e.shiftKey;
  if (drag && drag.pan) {
    S.view.ox = drag.ox + sx - drag.sx; S.view.oy = drag.oy + sy - drag.sy; S.fitted = false; draw(); return;
  }
  if (drag) {
    const it = byUid(drag.uid);
    if (!it) return;
    const fam = it.type === "BARRIER" ? "BARRIER" : "PATH";
    const t = e.altKey || it.type === "NODE" ? null : snapTarget(p, fam, new Set([it.uid, ...drag.mates.map(m => m[0].uid)]));
    const q = t && t.kind !== "segment" ? t.q : { x: r6(p.x), y: r6(p.y) };
    const old = it.pts[drag.i];
    if (it.type === "NODE") moveNodeTo(it, q);
    else {
      it.pts[drag.i] = { ...old, x: q.x, y: q.y };
      for (const [o, k] of drag.mates) o.pts[k] = { ...o.pts[k], x: q.x, y: q.y };
    }
    drag.moved = true;
    draw();
    return;
  }
  if (S.draft.length || ["MAIN_PATH", "SIDE_PATH", "BARRIER"].includes(S.tool)) {
    S.snap = e.altKey ? null : snapTarget(p, S.tool === "BARRIER" ? "BARRIER" : "PATH");
  }
  draw();
});

function moveNodeTo(node, q) {
  // a path vertex sitting on the node moves with it
  const old = node.pts[0];
  for (const it of S.items) if (isPath(it)) it.pts.forEach((v, i) => {
    if (Math.abs(v.x - old.x) < 1e-9 && Math.abs(v.y - old.y) < 1e-9) it.pts[i] = { ...v, x: q.x, y: q.y };
  });
  node.pts[0] = { ...old, x: q.x, y: q.y };
}

function endPointer(e, cancelled) {
  if (e && e.pointerType === "touch") {
    touches.delete(e.pointerId);
    if (pinch) { if (touches.size < 2) pinch = null; drag = null; return; }
    if (pendingTap && !cancelled) pendingTap.run();
    pendingTap = null;
  }
  if (drag && !drag.pan && drag.moved) {
    if (cancelled) restore(drag.before);
    else { S.undo.push(drag.before); S.redo = []; S.dirty = true; }
  }
  drag = null;
  refresh();
}
let pendingTap = null;
canvas.addEventListener("pointerup", e => endPointer(e, false));
canvas.addEventListener("pointercancel", e => endPointer(e, true));
canvas.addEventListener("lostpointercapture", e => { if (drag || touches.has(e.pointerId)) endPointer(e, false); });
canvas.addEventListener("pointerleave", () => { S.mouse = null; S.snap = null; draw(); });
canvas.addEventListener("contextmenu", e => {
  e.preventDefault();
  if (S.draft.length) finishShape();
  else if (S.scaleFrom) { S.scaleFrom = null; refresh(); }
  else if (S.linkFrom !== null) { S.linkFrom = null; refresh(); }
});
canvas.addEventListener("wheel", e => {
  if (!S.img) return;
  e.preventDefault();
  const { sx, sy } = evPos(e);
  if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-Math.max(-25, Math.min(25, e.deltaY)) * 0.01), sx, sy);   // a mouse notch (100) zooms by 1.28, a trackpad pinch smoothly
  else { S.view.ox -= e.deltaX; S.view.oy -= e.deltaY; S.fitted = false; draw(); }
}, { passive: false });

// Safari sends a trackpad pinch as gesture events: zoom the plan instead of the page.
let gestureScale = 1;
canvas.addEventListener("gesturestart", e => { e.preventDefault(); gestureScale = 1; });
canvas.addEventListener("gesturechange", e => {
  e.preventDefault();
  if (!S.img) return;
  const { sx, sy } = evPos(e);
  zoomAt(e.scale / gestureScale, sx, sy); gestureScale = e.scale;
});

// ---------------------------------------------------------------- keyboard

function typing(e) {
  const t = e.target;
  return t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) || $("dialog").open;
}
window.addEventListener("keydown", e => {
  if (typing(e)) return;
  const k = e.key.toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  if (mod && k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === "y") { e.preventDefault(); redo(); return; }
  if (mod) return;
  if (k === " ") { spaceDown = true; canvas.style.cursor = "grab"; e.preventDefault(); return; }
  if (TOOL_KEYS[k]) { setTool(TOOL_KEYS[k]); return; }
  if (k === "x" || k === "enter") { if (S.draft.length) { e.preventDefault(); finishShape(); } return; }
  if (k === "escape") {
    if (S.draft.length) { S.draft = []; S.snap = null; }
    else if (S.scaleFrom) S.scaleFrom = null;
    else if (S.linkFrom !== null) S.linkFrom = null;
    else S.sel = null;
    refresh(); return;
  }
  if (k === "backspace" || k === "delete") {
    e.preventDefault();
    if (S.draft.length) { S.draft.pop(); refresh(); } else deleteSelected();
    return;
  }
  if (k === "+" || k === "=") { const r = stage.getBoundingClientRect(); zoomAt(1.25, r.width / 2, r.height / 2); }
  if (k === "-") { const r = stage.getBoundingClientRect(); zoomAt(0.8, r.width / 2, r.height / 2); }
  if (k === "0") fit();
});
window.addEventListener("keyup", e => { if (e.key === " ") { spaceDown = false; canvas.style.cursor = ""; } });
window.addEventListener("blur", () => { spaceDown = false; canvas.style.cursor = ""; });   // Space released in another window

// ---------------------------------------------------------------- rendering

let rafPending = false;
function draw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; render(); });
}

function render() {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!S.img) return;
  const v = S.view;
  ctx.imageSmoothingEnabled = v.s < 1;
  ctx.drawImage(S.img, v.ox, v.oy, S.W * v.s, S.H * v.s);

  const sel = S.sel;
  const shared = sharedVertexKeys();
  for (const it of S.items) if (it.type === "BARRIER" || isPath(it)) drawPolyline(it, it.uid === sel, shared);
  for (const l of links()) drawLink(l, l.uid === sel);
  for (const n of nodes()) drawNode(n, n.uid === sel, n.uid === S.linkFrom);

  // shape being drawn
  if (S.draft.length) {
    const col = S.tool === "BARRIER" ? COLOR.BARRIER : S.tool === "SIDE_PATH" ? COLOR.SIDE_PATH : COLOR.MAIN_PATH;
    ctx.save();
    ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.setLineDash([6, 4]);
    pathOf(S.draft); ctx.stroke();
    ctx.fillStyle = col;
    for (const d of S.draft) { const s = toScreen(d); ctx.beginPath(); ctx.arc(s.x, s.y, 4, 0, Math.PI * 2); ctx.fill(); }
    if (S.mouse) {
      const a = toScreen(S.draft[S.draft.length - 1]), b = toScreen(S.snap ? S.snap.q : S.mouse);
      ctx.strokeStyle = COLOR.DRAFT; ctx.lineWidth = 2; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.restore();
  }
  if (S.snap && S.mouse && ["MAIN_PATH", "SIDE_PATH", "BARRIER"].includes(S.tool)) {
    const q = toScreen(S.snap.q);
    ctx.save(); ctx.strokeStyle = COLOR.DRAFT; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(q.x, q.y, 8, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
  if (S.tool === "IR_LINK" && S.linkFrom !== null && S.mouse) {
    const a = byUid(S.linkFrom);
    if (a) {
      const A = toScreen(a.pts[0]), B = toScreen(S.mouse);
      ctx.save(); ctx.strokeStyle = COLOR.IR_LINK; ctx.lineWidth = 2; ctx.setLineDash([5, 4]);
      arrow(A, B); ctx.restore();
    }
  }
  if (S.scale) drawScale(S.scale, S.scale.metres);
  if (S.tool === "SCALE" && S.scaleFrom && S.mouse) {
    const b = levelEnd(S.scaleFrom, S.mouse, S.shift);
    drawScale({ x1: S.scaleFrom.x, y1: S.scaleFrom.y, x2: b.x, y2: b.y }, null);
  }
}

function pathOf(pts) {
  ctx.beginPath();
  pts.forEach((p, i) => { const s = toScreen(p); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
}
const vkey = v => v.x.toFixed(7) + "," + v.y.toFixed(7);
function sharedVertexKeys() {
  const count = new Map();
  for (const it of S.items) if (isPath(it)) new Set(it.pts.map(vkey)).forEach(k => count.set(k, (count.get(k) || 0) + 1));
  return new Set([...count].filter(([, c]) => c > 1).map(([k]) => k));
}
function drawPolyline(it, selected, shared) {
  ctx.save();
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  ctx.strokeStyle = selected ? COLOR.SEL : COLOR[it.type];
  ctx.lineWidth = selected ? 5 : 3;
  if (it.type === "BARRIER") ctx.setLineDash(it.attenuation < 1 ? [8, 5] : []);
  pathOf(it.pts); ctx.stroke();
  ctx.setLineDash([]);
  for (const p of it.pts) {
    const s = toScreen(p);
    if (isPath(it) && shared.has(vkey(p))) {
      ctx.fillStyle = "#fff"; ctx.strokeStyle = COLOR.SIDE_PATH; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(s.x, s.y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (selected && !it.locked) {
      ctx.fillStyle = "#fff"; ctx.strokeStyle = COLOR.SEL; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(s.x, s.y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else {
      ctx.fillStyle = selected ? COLOR.SEL : COLOR[it.type];
      ctx.beginPath(); ctx.arc(s.x, s.y, 3, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.restore();
}
function arrow(A, B) {
  ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
  const ang = Math.atan2(B.y - A.y, B.x - A.x), h = 10;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(B.x, B.y);
  ctx.lineTo(B.x - h * Math.cos(ang - 0.4), B.y - h * Math.sin(ang - 0.4));
  ctx.lineTo(B.x - h * Math.cos(ang + 0.4), B.y - h * Math.sin(ang + 0.4));
  ctx.closePath(); ctx.fillStyle = ctx.strokeStyle; ctx.fill();
}
function drawLink(l, selected) {
  const a = nodeByName(l.source), b = nodeByName(l.receiver);
  if (!a || !b) return;
  ctx.save();
  ctx.strokeStyle = selected ? COLOR.SEL : COLOR.IR_LINK;
  ctx.lineWidth = selected ? 3 : 2; ctx.setLineDash([5, 4]);
  const A = toScreen(a.pts[0]), B = toScreen(b.pts[0]);
  if (a === b) { ctx.beginPath(); ctx.arc(A.x, A.y, 15, 0, Math.PI * 2); ctx.stroke(); }
  else {
    const L = Math.hypot(B.x - A.x, B.y - A.y) || 1, ux = (B.x - A.x) / L, uy = (B.y - A.y) / L;
    arrow({ x: A.x + ux * 9, y: A.y + uy * 9 }, { x: B.x - ux * 10, y: B.y - uy * 10 });
  }
  ctx.restore();
}
function drawNode(n, selected, pending) {
  const s = toScreen(n.pts[0]);
  const r = selected || pending ? 8 : 6;
  ctx.save();
  ctx.fillStyle = pending ? COLOR.IR_LINK : selected ? COLOR.SEL : COLOR.NODE;
  ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.font = "600 13px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center"; ctx.textBaseline = "bottom";
  ctx.lineWidth = 4; ctx.strokeStyle = "rgba(255,255,255,0.92)"; ctx.lineJoin = "round";
  ctx.strokeText(n.name, s.x, s.y - r - 3);
  ctx.fillStyle = "#161616";
  ctx.fillText(n.name, s.x, s.y - r - 3);
  ctx.restore();
}

// ---------------------------------------------------------------- side panel

function linkTitle(l) { return `${l.source || "?"} → ${l.receiver || "?"}`; }

function renderList() {
  const ul = $("list");
  $("objCount").textContent = S.items.length ? `(${S.items.length})` : "";
  if (!S.items.length) { ul.innerHTML = `<li class="empty-row">Nothing yet.</li>`; return; }
  ul.innerHTML = S.items.map(it => `<li role="option" data-uid="${it.uid}" aria-selected="${it.uid === S.sel}">
    <span class="sw" style="background:${COLOR[it.type]}"></span>
    <span class="nm">${esc(it.type === "IR_LINK" ? linkTitle(it) : it.name)}</span>
    <span class="lk">${esc(KIND[it.type])}${it.locked ? " · locked" : ""}</span></li>`).join("");
  const s = ul.querySelector('[aria-selected="true"]');
  if (s) s.scrollIntoView({ block: "nearest" });
}
$("list").addEventListener("click", e => {
  const li = e.target.closest("li[data-uid]");
  if (!li) return;
  S.sel = Number(li.dataset.uid);
  refresh();
});

let propSnap = null; // undo snapshot taken when a property field gains focus
function field(id, label, value, type = "text", extra = "") {
  return `<label class="f" for="${id}">${label}<input id="${id}" type="${type}" value="${esc(value)}" ${extra}></label>`;
}
function select(id, label, value, options) {
  return `<label class="f" for="${id}">${label}<select id="${id}">${options.map(o =>
    `<option value="${esc(o)}" ${o === value ? "selected" : ""}>${esc(o)}</option>`).join("")}</select></label>`;
}
function renderProps() {
  const it = byUid(S.sel);
  const box = $("props");
  if (!it) { box.hidden = true; box.dataset.uid = ""; return; }
  box.hidden = false;
  const same = box.dataset.uid === String(it.uid);
  if (same && box.contains(document.activeElement) && document.activeElement.tagName !== "BUTTON") return; // don't rebuild under the cursor
  box.dataset.uid = String(it.uid);
  $("propsTitle").textContent = KIND[it.type];
  $("propLocked").checked = !!it.locked;
  let h = "";
  if (it.type === "NODE") {
    const n = links().filter(l => l.source === it.name || l.receiver === it.name).length;
    h += field("pName", "Name", it.name) + field("pLabel", "Label", it.label);
    h += `<p class="info">x ${it.pts[0].x.toFixed(4)}, y ${it.pts[0].y.toFixed(4)} of the plan · ${n} link${n === 1 ? "" : "s"}</p><p class="info" id="pErr" role="alert"></p>`;
  } else if (it.type === "IR_LINK") {
    const names = nodes().map(n => n.name);
    h += select("pSource", "Source", it.source, names.includes(it.source) ? names : [it.source, ...names]);
    h += select("pReceiver", "Receiver", it.receiver, names.includes(it.receiver) ? names : [it.receiver, ...names]);
    h += field("pFile", "IR file", it.file, "text", 'placeholder="S1_R1.wav" spellcheck="false"');
    h += field("pRotation", "Rotation °", it.rotation, "number", 'step="any"');
    h += `<p class="info">${it.source === it.receiver ? "Co-located response (source and receiver at the same node)." : "Source → receiver response."}</p>`;
  } else if (isPath(it)) {
    h += field("pName", "Name", it.name) + select("pType", "Type", KIND[it.type], [KIND.MAIN_PATH, KIND.SIDE_PATH]);
    h += `<p class="info">${it.pts.length} points</p>`;
  } else if (it.type === "BARRIER") {
    h += field("pName", "Name", it.name) + field("pAtt", "Attenuation", it.attenuation, "number", 'min="0" max="1" step="0.05"');
    h += `<p class="info">${it.pts.length - 1} segment${it.pts.length === 2 ? "" : "s"} · 1 blocks the responses behind it, 0 lets them through</p>`;
  }
  $("propsBody").innerHTML = h;
}

$("propsBody").addEventListener("focusin", () => { propSnap = snapshot(); });
$("propsBody").addEventListener("keydown", e => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.target.blur(); } });
$("propsBody").addEventListener("input", onProp);
$("propsBody").addEventListener("change", onProp);
function commitProp() {
  if (propSnap) { S.undo.push(propSnap); S.redo = []; propSnap = null; }
  S.dirty = true;
}
function onProp(e) {
  const it = byUid(S.sel);
  if (!it) return;
  const t = e.target, v = t.value;
  if (t.id === "pName") {
    const name = v.trim();
    const err = $("pErr");
    if (it.type === "NODE") {
      const clash = nodes().some(n => n !== it && n.name === name);
      if (!name || clash) {
        if (e.type === "change") { t.value = it.name; t.removeAttribute("aria-invalid"); if (err) err.textContent = ""; return; }   // left the field: the old name stays
        if (err) err.textContent = !name ? "A node needs a name." : `Another node is already called “${name}”.`; t.setAttribute("aria-invalid", "true"); return;
      }
      t.removeAttribute("aria-invalid"); if (err) err.textContent = "";
      // links follow the node's name
      for (const l of links()) { if (l.source === it.name) l.source = name; if (l.receiver === it.name) l.receiver = name; }
    }
    if (it.name !== name) { commitProp(); it.name = name; }
  } else if (t.id === "pLabel") { commitProp(); it.label = v; }
  else if (t.id === "pSource") { commitProp(); it.source = v; }
  else if (t.id === "pReceiver") { commitProp(); it.receiver = v; }
  else if (t.id === "pFile") { commitProp(); it.file = v.trim(); }
  else if (t.id === "pRotation") { const n = Number(v); if (v !== "" && Number.isFinite(n)) { commitProp(); it.rotation = n; } else if (e.type === "change") t.value = it.rotation; }
  else if (t.id === "pAtt") { const n = Number(v); if (v !== "" && Number.isFinite(n) && n >= 0 && n <= 1) { commitProp(); it.attenuation = n; } else if (e.type === "change") t.value = it.attenuation; }
  else if (t.id === "pType") { commitProp(); it.type = v === KIND.SIDE_PATH ? "SIDE_PATH" : "MAIN_PATH"; $("propsTitle").textContent = KIND[it.type]; }
  renderList(); draw(); updateButtons();
}
$("propLocked").addEventListener("change", e => {
  const it = byUid(S.sel);
  if (it) mutate(() => { it.locked = e.target.checked; });
});
$("btnDelete").addEventListener("click", deleteSelected);

// ---------------------------------------------------------------- hints, buttons

let hintTimer = null, hintMsg = "";
function hint(msg) { hintMsg = msg; clearTimeout(hintTimer); hintTimer = setTimeout(() => { hintMsg = ""; updateHint(); }, 4000); updateHint(); }
function updateHint() {
  let h = hintMsg;
  if (!h && S.img) {
    if (S.draft.length) h = `${S.draft.length} point${S.draft.length > 1 ? "s" : ""}. Enter, X, double-click or right-click to finish · Backspace removes the last point · Esc cancels · Alt places freely.`;
    else if (S.tool === "MAIN_PATH" || S.tool === "SIDE_PATH") h = "Click to add points. Points snap to nodes and paths; a point on a path becomes a junction.";
    else if (S.tool === "BARRIER") h = "Click to draw a barrier. It blocks the impulse responses behind it.";
    else if (S.tool === "NODE") h = "Click to add a node; click a node to select it.";
    else if (S.tool === "SCALE") h = S.scaleFrom ? "Now click the other end. Shift keeps the line level or upright · Esc cancels."
      : "Scale: click both ends of something whose length you know (for example the plan’s scale bar), then type that length in metres.";
    else if (S.tool === "IR_LINK") h = S.linkFrom !== null ? "Now click the receiver (the same node for a co-located response). Esc cancels." : "Click the source node, then the receiver.";
    else h = "Click to select · drag a node or point to move it · drag the background to pan.";
  }
  $("hint").textContent = h;
}
function updateButtons() {
  document.querySelectorAll(".tools button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.tool === S.tool)));
  $("btnUndo").disabled = !S.undo.length;
  $("btnRedo").disabled = !S.redo.length;
  $("zoomLabel").textContent = Math.round(S.view.s * 100) + "%";
  $("empty").hidden = !!S.img;
}
function refresh() { renderList(); renderProps(); updateButtons(); updateHint(); draw(); }

document.querySelectorAll(".tools button").forEach(b => b.addEventListener("click", () => setTool(b.dataset.tool)));
$("btnUndo").addEventListener("click", undo);
$("btnRedo").addEventListener("click", redo);
$("btnZoomIn").addEventListener("click", () => { const r = stage.getBoundingClientRect(); zoomAt(1.25, r.width / 2, r.height / 2); });
$("btnZoomOut").addEventListener("click", () => { const r = stage.getBoundingClientRect(); zoomAt(0.8, r.width / 2, r.height / 2); });
$("btnFit").addEventListener("click", fit);
$("btnHelp").addEventListener("click", () => {
  const h = $("help"); h.hidden = !h.hidden; $("btnHelp").setAttribute("aria-expanded", String(!h.hidden)); resize();
});

// ---------------------------------------------------------------- plan image

function loadPlanFromBlob(blob, name) {
  return new Promise(res => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        URL.revokeObjectURL(url);
        info("This plan has no size", "<p>The SVG has no width and height. Add them to the SVG, or export the plan as PNG or JPG.</p>");
        return res(false);
      }
      if (S.imgURL) URL.revokeObjectURL(S.imgURL);
      S.img = img; S.imgURL = url; S.planName = name; S.W = img.naturalWidth; S.H = img.naturalHeight;
      if (S.scale && S.widthFrom === "scale") { S.widthM = widthFromScale(S.scale); showWidth(); }   // the line is kept relative to the plan
      fit();
      res(true);
    };
    img.onerror = () => { URL.revokeObjectURL(url); info("Can't open this plan", `<p>${esc(name)} is not an image the browser can read. Use PNG, JPG or SVG.</p>`); res(false); };
    img.src = url;
  });
}
$("btnPlan").addEventListener("click", () => $("filePlan").click());
$("filePlan").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = "";
  if (f) { await loadPlanFromBlob(f, f.name); if (S.items.length) hint("Positions are kept relative to the plan (0–1 across and down)."); }
});

// ---------------------------------------------------------------- CSV

function parseCSV(text) {
  // RFC 4180: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF.
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(f); rows.push(row); row = []; f = "";
    } else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  return rows;
}

const CSV_REQUIRED = ["Loc_name", "x_abs", "y_abs", "xmin", "xmax", "ymin", "ymax"];
function checkCSV(text) {
  // Returns {errors, nodes, links, notes}. Nothing is imported if there is any error.
  const rows = parseCSV(text.replace(/^﻿/, ""));
  const errors = [], notes = [];
  if (!rows.length) return { errors: ["The file is empty."] };
  const head = rows[0].map(h => h.trim());
  const col = name => head.indexOf(name);
  const missing = CSV_REQUIRED.filter(c => col(c) < 0);
  if (missing.length) return { errors: [`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Found: ${head.join(", ")}.`] };
  const existing = new Set(nodes().map(n => n.name));
  const seen = new Map(), out = [], outLinks = [], bounds = [];
  rows.slice(1).forEach((r, k) => {
    const rowNo = k + 2;
    if (r.every(c => c.trim() === "")) return;
    const get = name => col(name) >= 0 ? (r[col(name)] ?? "").trim() : "";
    const name = get("Loc_name");
    const num = {};
    for (const c of ["x_abs", "y_abs", "xmin", "xmax", "ymin", "ymax"]) {
      const s = get(c), v = Number(s);
      if (s === "" || !Number.isFinite(v)) errors.push(`Row ${rowNo}${name ? ` (${name})` : ""}: ${c} is ${s === "" ? "empty" : `“${s}”, not a number`}.`);
      num[c] = v;
    }
    if (!name) errors.push(`Row ${rowNo}: Loc_name is empty.`);
    else if (seen.has(name)) errors.push(`Row ${rowNo}: ${name} is already used in row ${seen.get(name)}.`);
    else if (existing.has(name)) errors.push(`Row ${rowNo}: a node called ${name} already exists in this map.`);
    if (name) seen.set(name, rowNo);
    if (Number.isFinite(num.xmin) && num.xmax === num.xmin) errors.push(`Row ${rowNo}${name ? ` (${name})` : ""}: xmin equals xmax.`);
    if ([num.xmin, num.xmax, num.ymin, num.ymax].every(Number.isFinite)) bounds.push({ w: num.xmax - num.xmin, h: num.ymax - num.ymin });
    if (Number.isFinite(num.ymin) && num.ymax === num.ymin) errors.push(`Row ${rowNo}${name ? ` (${name})` : ""}: ymin equals ymax.`);
    const nx = (num.x_abs - num.xmin) / (num.xmax - num.xmin);
    const ny = 1 - (num.y_abs - num.ymin) / (num.ymax - num.ymin);
    if (Number.isFinite(nx) && Number.isFinite(ny) && (nx < 0 || nx > 1 || ny < 0 || ny > 1))
      errors.push(`Row ${rowNo}${name ? ` (${name})` : ""}: the position is outside the plan bounds (x ${num.xmin}–${num.xmax}, y ${num.ymin}–${num.ymax}).`);
    out.push({ name, label: get("Label"), nx: r6(nx), ny: r6(ny), source: get("Source"), file: get("IR_filename"), rowNo });
  });
  const all = new Set([...existing, ...seen.keys()]);
  let unlinked = 0;
  for (const o of out) {
    if (o.source) {
      if (!all.has(o.source)) errors.push(`Row ${o.rowNo} (${o.name}): Source “${o.source}” is not a Loc_name in this file or the map.`);
      if (!o.file) errors.push(`Row ${o.rowNo} (${o.name}): Source is given but IR_filename is empty.`);
      outLinks.push({ source: o.source, receiver: o.name, file: o.file });
    } else if (o.file) unlinked++;
  }
  if (!out.length && !errors.length) errors.push("The file has a header but no rows.");
  if (unlinked) notes.push(`${unlinked} row${unlinked > 1 ? "s have" : " has"} an IR_filename but no Source, so no link was made for ${unlinked > 1 ? "them" : "it"}. Add a Source column, or draw the links with the IR link tool (L).`);
  const b = bounds.length ? { w: bounds[0].w, h: bounds[0].h, same: bounds.every(x => Math.abs(x.w - bounds[0].w) < 1e-9 && Math.abs(x.h - bounds[0].h) < 1e-9) } : null;
  return { errors, nodes: out, links: outLinks, notes, bounds: b };
}

async function importCSVText(text, fileName) {
  const r = checkCSV(text);
  if (r.errors.length) {
    await info(`Nothing imported from ${fileName}`,
      `<p>Fix ${r.errors.length === 1 ? "this problem" : `these ${r.errors.length} problems`} in the CSV, then import it again. Rows are numbered as in a spreadsheet (the header is row 1).</p>${errorList(r.errors)}`);
    return false;
  }
  mutate(() => {
    for (const o of r.nodes) S.items.push(newItem("NODE", { name: o.name, label: o.label, locked: true, pts: [{ x: o.nx, y: o.ny }] }));
    for (const l of r.links) S.items.push(newItem("IR_LINK", { source: l.source, receiver: l.receiver, file: l.file }));
    S.sel = null;
  });
  // the plan's width in metres, from the CSV bounds (unless typed by hand)
  if (r.bounds && r.bounds.w > 0) {
    if (S.widthFrom === "scale") {
      if (Math.abs(r.bounds.w - S.widthM) > 0.02 * S.widthM)
        r.notes.push(`The CSV bounds make the plan ${r6(r.bounds.w)} wide; the scale line makes it ${S.widthM} m. The width from the scale line is kept (change it under Plan if the CSV is right).`);
    } else if (S.widthFrom !== "typed") { S.widthM = r6(r.bounds.w); S.widthFrom = "csv"; showWidth(); }
    if (!r.bounds.same) r.notes.push(`The rows do not all have the same bounds; the plan width (${r6(r.bounds.w)}) comes from the first row.`);
    if (S.W && S.H && Math.abs(r.bounds.h / r.bounds.w - S.H / S.W) > 0.02 * (S.H / S.W))
      r.notes.push(`The CSV bounds (${r6(r.bounds.w)} × ${r6(r.bounds.h)}) do not have the plan image's proportions (${S.W} × ${S.H} px), so the positions may not line up with the plan.`);
  }
  await info(`Imported ${fileName}`, `<p>${r.nodes.length} position${r.nodes.length > 1 ? "s" : ""} and ${r.links.length} link${r.links.length === 1 ? "" : "s"}. Imported nodes are locked so they can't be moved by accident.</p>` +
    r.notes.map(n => `<p>${esc(n)}</p>`).join(""));
  return true;
}
$("btnCsv").addEventListener("click", () => $("fileCsv").click());
$("fileCsv").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = "";
  if (f) importCSVText(await f.text(), f.name);
});

// ---------------------------------------------------------------- JSON in

function classify(name, data) {
  const n = name.toLowerCase();
  if (n.endsWith("irs.json")) return "irs";
  if (n.endsWith("paths.json")) return "paths";
  if (n.endsWith("barriers.json")) return "barriers";
  if (Array.isArray(data)) return "barriers";
  if (data && Array.isArray(data.locations)) return "irs";
  if (data && Array.isArray(data.paths)) return "paths";
  return null;
}

function buildFromJSON(files) {
  // files: {irs, paths, barriers} parsed objects (any may be missing). Returns {items, extras, errors}.
  const items = [], errors = [], extras = { irs: {}, paths: {} };
  const num = v => typeof v === "number" && Number.isFinite(v);
  if (files.irs) {
    const d = files.irs;
    if (!d || typeof d !== "object" || Array.isArray(d)) errors.push("irs.json: expected an object with “locations”.");
    else {
      for (const [k, v] of Object.entries(d)) if (k !== "locations" && k !== "acoustic_links") extras.irs[k] = v;
      (Array.isArray(d.locations) ? d.locations : []).forEach((loc, i) => {
        if (!loc || typeof loc !== "object" || Array.isArray(loc)) { errors.push(`irs.json: location ${i + 1} is not an object.`); return; }
        const idKey = "id" in loc ? "id" : "Loc_name" in loc ? "Loc_name" : "id";
        const labelKey = "Label" in loc ? "Label" : "label" in loc ? "label" : "Label";
        const name = String(loc[idKey] ?? "");
        if (!name) errors.push(`irs.json: location ${i + 1} has no id.`);
        if (!num(loc.nx) || !num(loc.ny)) errors.push(`irs.json: location ${name || i + 1} has no numeric nx/ny.`);
        const extra = { ...loc }; delete extra[idKey]; delete extra[labelKey]; delete extra.nx; delete extra.ny;
        items.push(newItem("NODE", { name, label: String(loc[labelKey] ?? ""), labelKey, idKey, extra, locked: true, pts: [{ x: loc.nx, y: loc.ny }] }));
      });
      if (!Array.isArray(d.locations)) errors.push("irs.json: “locations” is missing or not a list.");
      const seen = new Set();
      for (const it of items) { if (seen.has(it.name)) errors.push(`irs.json: two locations are called “${it.name}”.`); seen.add(it.name); }
      (Array.isArray(d.acoustic_links) ? d.acoustic_links : []).forEach((l, i) => {
        if (!l || typeof l !== "object" || Array.isArray(l)) { errors.push(`irs.json: link ${i + 1} is not an object.`); return; }
        if (l.rotation !== undefined && l.rotation !== null && !num(l.rotation)) errors.push(`irs.json: link ${i + 1} has a rotation that is not a number (“${l.rotation}”).`);
        const extra = { ...l }; delete extra.source; delete extra.receiver; delete extra.file; delete extra.rotation;
        items.push(newItem("IR_LINK", { source: String(l.source ?? ""), receiver: String(l.receiver ?? ""), file: String(l.file ?? ""), rotation: num(l.rotation) ? l.rotation : 0, extra, locked: true }));
      });
    }
  }
  if (files.paths) {
    const d = files.paths;
    if (!d || typeof d !== "object" || !Array.isArray(d.paths)) errors.push("paths.json: expected an object with a “paths” list.");
    else {
      for (const [k, v] of Object.entries(d)) if (k !== "paths" && k !== "maker") extras.paths[k] = v;
      const meta = d.maker && Array.isArray(d.maker.paths) && d.maker.paths.length === d.paths.length ? d.maker.paths : null;
      d.paths.forEach((p, i) => {
        if (!Array.isArray(p) || p.some(v => !v || !num(v.x) || !num(v.y))) { errors.push(`paths.json: path ${i + 1} is not a list of {x, y} points.`); return; }
        const m = meta ? meta[i] : null;
        const type = m && m.type === "SIDE_PATH" ? "SIDE_PATH" : "MAIN_PATH";
        items.push(newItem(type, { name: m && m.name ? String(m.name) : `Path ${i + 1}`, pts: p.map(v => ({ ...v })), locked: true }));
      });
      files._barrierMeta = d.maker && Array.isArray(d.maker.barriers) ? d.maker.barriers : null;
      if (d.maker && num(d.maker.planWidthMetres) && d.maker.planWidthMetres > 0) files._widthM = d.maker.planWidthMetres;
      const sl = d.maker && d.maker.scaleLine;
      if (sl && ["x1", "y1", "x2", "y2", "metres"].every(k => num(sl[k])) && sl.metres > 0 && (sl.x1 !== sl.x2 || sl.y1 !== sl.y2))
        files._scale = { x1: sl.x1, y1: sl.y1, x2: sl.x2, y2: sl.y2, metres: sl.metres };
    }
  }
  if (files.barriers) {
    const d = files.barriers;
    if (!Array.isArray(d)) errors.push("barriers.json: expected a list of segments.");
    else {
      const segs = d.filter((b, i) => {
        const ok = b && ["x1", "y1", "x2", "y2"].every(k => num(b[k]));
        if (!ok) errors.push(`barriers.json: segment ${i + 1} needs numeric x1, y1, x2, y2.`);
        return ok;
      });
      // regroup polylines saved by ARIADNE Maker; otherwise one barrier per segment
      const meta = files._barrierMeta;
      const groups = [];
      const chained = (a, b) => Math.abs(a.x2 - b.x1) < 1e-9 && Math.abs(a.y2 - b.y1) < 1e-9;
      const sameAtt = g => g.every(s => s.attenuation === g[0].attenuation);
      if (meta && meta.every(m => m && typeof m === "object") && meta.reduce((s, m) => s + (m.segments | 0), 0) === segs.length) {
        let k = 0, ok = true;
        for (const m of meta) { const g = segs.slice(k, k + m.segments); k += m.segments; if (g.some((s, j) => j && !chained(g[j - 1], s))) ok = false; groups.push({ name: m.name, g }); }
        if (!ok) groups.length = 0;
        // a group whose segments have different attenuations is split, so no value is lost
        for (let j = groups.length - 1; j >= 0; j--) if (!sameAtt(groups[j].g))
          groups.splice(j, 1, ...groups[j].g.map((sg, n) => ({ name: `${groups[j].name} ${n + 1}`, g: [sg] })));
      }
      if (!groups.length) segs.forEach((s, i) => groups.push({ name: `Barrier ${i + 1}`, g: [s] }));
      for (const { name, g } of groups) {
        const pts = [{ x: g[0].x1, y: g[0].y1 }, ...g.map(s => ({ x: s.x2, y: s.y2 }))];
        const segExtras = g.map(s => { const e = { ...s }; ["x1", "y1", "x2", "y2", "attenuation"].forEach(k => delete e[k]); return e; });
        const att = num(g[0].attenuation) ? g[0].attenuation : 1;
        if (g.some(s => !num(s.attenuation))) errors.push(`barriers.json: “${name}” has a segment without a numeric attenuation (ARIADNE needs it).`);
        items.push(newItem("BARRIER", { name: String(name || "Barrier"), pts, attenuation: att, segExtras, locked: true }));
      }
    }
  }
  return { items, extras, errors, widthM: files._widthM || null, scale: files._scale || null };
}

async function openJSONFiles(fileList) {
  const parsed = {}, errors = [];
  for (const f of fileList) {
    let data;
    try { data = JSON.parse(await f.text()); }
    catch (e) { errors.push(`${f.name}: not valid JSON (${e.message}).`); continue; }
    const kind = classify(f.name, data);
    if (!kind) { errors.push(`${f.name}: not an irs.json, paths.json or barriers.json file.`); continue; }
    parsed[kind] = data;
  }
  let built;
  try { built = buildFromJSON(parsed); }
  catch (e) { built = { items: [], extras: {}, errors: [`The files could not be read (${e.message}).`] }; }
  errors.push(...built.errors);
  if (errors.length) {
    await info("Nothing loaded", `<p>Fix ${errors.length === 1 ? "this problem" : "these problems"} and open the files again.</p>${errorList(errors)}`);
    return false;
  }
  if (S.items.length) {
    const v = await dialog("Replace the current map?", "<p>The objects you have now will be replaced by the files you opened. You can undo this.</p>",
      [["cancel", "Cancel"], ["replace", "Replace", "primary"]]);
    if (v !== "replace") return false;
  }
  mutate(() => { S.items = built.items; S.extras = built.extras; S.sel = null; S.draft = []; });
  if (built.widthM) { S.widthM = built.widthM; S.widthFrom = "file"; S.scale = null; }
  if (built.scale) { S.scale = built.scale; S.widthFrom = "scale"; if (S.W) S.widthM = widthFromScale(S.scale); }
  showWidth(); draw();
  const c = t => built.items.filter(i => i.type === t).length;
  await info("Loaded", `<p>${c("NODE")} nodes, ${c("IR_LINK")} links, ${c("MAIN_PATH") + c("SIDE_PATH")} paths, ${c("BARRIER")} barriers. Loaded objects are locked; untick “Locked” to move them.</p>` +
    (Object.keys(built.extras.irs).length + Object.keys(built.extras.paths).length ? `<p>Other data in the files (${esc([...Object.keys(built.extras.irs), ...Object.keys(built.extras.paths)].join(", "))}) is kept and written back unchanged on export.</p>` : "") +
    (!S.img ? "<p>Open the plan these files were made for, so the positions line up.</p>" : ""));
  return true;
}
$("btnJson").addEventListener("click", () => $("fileJson").click());
$("fileJson").addEventListener("change", async e => {
  const fs = [...e.target.files]; e.target.value = "";
  if (fs.length) openJSONFiles(fs);
});

// ---------------------------------------------------------------- JSON out

function buildExport() {
  const ns = nodes(), ls = links();
  const irs = {
    locations: ns.map(n => ({ [n.idKey]: n.name, [n.labelKey]: n.label, nx: n.pts[0].x, ny: n.pts[0].y, ...n.extra })),
    acoustic_links: ls.map(l => ({ source: l.source, receiver: l.receiver, file: l.file, rotation: l.rotation, ...l.extra })),
    ...S.extras.irs,
  };
  const ps = S.items.filter(isPath), bs = S.items.filter(i => i.type === "BARRIER");
  const paths = {
    paths: ps.map(p => p.pts.map(v => ({ ...v }))),
    ...S.extras.paths,
    maker: {
      note: "Written by ARIADNE Maker so it can restore names and types; ARIADNE ignores this block.",
      paths: ps.map(p => ({ name: p.name, type: p.type })),
      barriers: bs.map(b => ({ name: b.name, segments: b.pts.length - 1 })),
      ...(S.widthM > 0 ? { planWidthMetres: S.widthM } : {}),
      ...(S.scale && S.widthFrom === "scale" ? { scaleLine: { ...S.scale } } : {}),
    },
  };
  const barriers = [];
  for (const b of bs) for (let i = 0; i < b.pts.length - 1; i++) {
    const keep = b.segExtras && b.segExtras.length === b.pts.length - 1 ? b.segExtras[i] : {};
    barriers.push({ x1: b.pts[i].x, y1: b.pts[i].y, x2: b.pts[i + 1].x, y2: b.pts[i + 1].y, attenuation: b.attenuation, ...keep });
  }
  return { "irs.json": irs, "paths.json": paths, "barriers.json": barriers };
}

function exportWarnings() {
  const w = [], ns = nodes(), names = new Map();
  for (const n of ns) names.set(n.name, (names.get(n.name) || 0) + 1);
  for (const [n, c] of names) if (c > 1) w.push(`${c} nodes are called “${n}”; links to it are ambiguous.`);
  for (const l of links()) {
    if (!names.has(l.source) || !names.has(l.receiver)) w.push(`Link ${linkTitle(l)} points to a node that doesn't exist.`);
    if (!l.file) w.push(`Link ${linkTitle(l)} has no IR file.`);
  }
  const linked = new Set(links().flatMap(l => [l.source, l.receiver]));
  const lone = ns.filter(n => !linked.has(n.name)).map(n => n.name);
  if (lone.length) w.push(`No link uses ${lone.join(", ")}.`);
  const ps = S.items.filter(isPath);
  if (ps.length > 1) {
    const keysOf = p => new Set(p.pts.map(vkey));
    for (const p of ps) {
      const mine = keysOf(p);
      const joined = ps.some(o => o !== p && [...keysOf(o)].some(k => mine.has(k)));
      if (!joined) w.push(`“${p.name}” shares no point with another path, so ARIADNE may not let the listener walk onto it.`);
    }
  }
  if (!ps.length) w.push("There is no path; ARIADNE needs at least one to place the listener.");
  if (S.extras.paths.paths_by_source) w.push("paths.json also has paths_by_source. It is written back unchanged; ARIADNE Maker does not edit it.");
  return w;
}

const pretty = o => JSON.stringify(o, null, 2) + "\n";

async function exportFlow() {
  const data = buildExport(), warns = exportWarnings();
  const c = t => S.items.filter(i => i.type === t).length;
  const canFolder = typeof window.showDirectoryPicker === "function";
  const v = await dialog("Export JSON",
    `<p>${c("NODE")} nodes, ${c("IR_LINK")} links, ${c("MAIN_PATH") + c("SIDE_PATH")} paths, ${data["barriers.json"].length} barrier segments, in <code>irs.json</code>, <code>paths.json</code> and <code>barriers.json</code>.</p>` +
    (warns.length ? `<p><b>Check before using them in ARIADNE:</b></p>${errorList(warns)}` : "") +
    (S.widthM > 0 ? `<p>In ARIADNE’s <code>config.json</code>, set <code>"map": {"widthMetres": ${esc(String(S.widthM))}}</code>.</p>`
                  : "<p>The plan’s width in metres is unknown: set <code>map.widthMetres</code> in ARIADNE’s <code>config.json</code> yourself.</p>") +
    "<p>With <b>Download</b>, check that all three files arrived: some browsers ask before allowing several downloads.</p>",
    [["cancel", "Cancel"], ...(canFolder ? [["folder", "Save into a folder…"]] : []), ["download", canFolder ? "Download" : "Download files", "primary"]]);
  if (v === "download") downloadAll(data);   // not marked as saved: the browser may block the 2nd and 3rd file
  else if (v === "folder") { if (await saveToFolder(data)) S.dirty = false; }
}

function downloadAll(data) {
  FILES.forEach((name, k) => setTimeout(() => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([pretty(data[name])], { type: "application/json" }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, k * 250));
}

async function saveToFolder(data) {
  let dir;
  try { dir = await window.showDirectoryPicker({ mode: "readwrite" }); }
  catch (e) { return false; }
  const present = [];
  for (const name of FILES) { try { await dir.getFileHandle(name); present.push(name); } catch (e) { /* absent */ } }
  if (present.length) {
    const v = await dialog("Replace files?", `<p>${esc(dir.name)} already has ${present.map(esc).join(", ")}. Replace ${present.length > 1 ? "them" : "it"}?</p><p>Data that ARIADNE Maker loaded but does not edit is kept; files you did not open here are replaced as they are now.</p>`,
      [["cancel", "Cancel"], ["replace", "Replace", "danger"]]);
    if (v !== "replace") return false;
  }
  try {
    for (const name of FILES) {
      const h = await dir.getFileHandle(name, { create: true });
      const w = await h.createWritable(); await w.write(pretty(data[name])); await w.close();
    }
  } catch (e) { await info("Not saved", `<p>${esc(e.message)}</p>`); return false; }
  hint(`Saved into ${dir.name}.`);
  return true;
}
$("btnExport").addEventListener("click", exportFlow);

// ---------------------------------------------------------------- example, drag and drop

async function loadExample() {
  if (S.items.length) {
    const v = await dialog("Load the example?", "<p>The example replaces the current plan and map. Undo brings the objects back but not your plan image, so export first if you want to keep your work.</p>", [["cancel", "Cancel"], ["go", "Load example", "primary"]]);
    if (v !== "go") return;
  }
  try {
    const [img, csv] = await Promise.all([fetch("examples/example_plan.png"), fetch("examples/example_irs.csv")]);
    if (!img.ok || !csv.ok) throw new Error("not found");
    await loadPlanFromBlob(await img.blob(), "example_plan.png");
    mutate(() => { S.items = []; S.extras = { irs: {}, paths: {} }; S.sel = null; });
    S.widthM = null; S.widthFrom = ""; S.scale = null; showWidth();
    setTool("MAIN_PATH");
    await importCSVText(await csv.text(), "example_irs.csv");
  } catch (e) {
    info("Example not available", "<p>The example loads when the page is served (GitHub Pages or a local server such as <code>python3 -m http.server</code>), not when index.html is opened as a file. You can still open the files from the <code>examples</code> folder with the buttons above.</p>");
  }
}
$("btnExample").addEventListener("click", loadExample);

// ---------------------------------------------------------------- plan width in metres

// The Scale tool: trace a line over something of known length and type that length; the plan's
// width in metres follows from the line's length in image pixels.
const lenPx = l => Math.hypot((l.x2 - l.x1) * S.W, (l.y2 - l.y1) * S.H);
const widthFromScale = l => r6(l.metres * S.W / lenPx(l));
function levelEnd(a, p, shift) {
  // with Shift, the line is kept level or upright, whichever is closer
  if (!shift) return { x: p.x, y: p.y };
  return Math.abs((p.x - a.x) * S.W) >= Math.abs((p.y - a.y) * S.H) ? { x: p.x, y: a.y } : { x: a.x, y: p.y };
}
async function scaleClick(p, shift) {
  if (!S.scaleFrom) { S.scaleFrom = { x: r6(p.x), y: r6(p.y) }; refresh(); return; }
  const a = S.scaleFrom, b = levelEnd(a, p, shift);
  const line = { x1: a.x, y1: a.y, x2: r6(b.x), y2: r6(b.y) };
  if (lenPx(line) * S.view.s < 4) { hint("Click the other end of the length, a little further away."); return; }
  S.mouse = { x: b.x, y: b.y }; draw();
  const px = Math.round(lenPx(line));
  const go = dialog("Length of this line",
    `<p>The line is ${px} pixels long on the plan image. How long is it in reality?</p>` +
    `<label class="f"><span>Length (m)</span><input type="number" id="scaleMetres" min="0" step="any" inputmode="decimal" value="${S.scale ? esc(String(S.scale.metres)) : ""}"></label>` +
    `<p class="info" id="scaleErr" aria-live="polite"></p>`,
    [["cancel", "Cancel"], ["ok", "Set scale", "primary"]]);
  const f = $("scaleMetres"), okBtn = $("dlgButtons").querySelector("button.primary");
  // the plain button "Set scale" checks the value first: an empty or wrong value keeps the dialog open
  okBtn.addEventListener("click", ev => {
    const m = Number(f.value);
    if (!(f.value.trim() !== "" && Number.isFinite(m) && m > 0)) { ev.stopImmediatePropagation(); $("scaleErr").textContent = "Type a length in metres, more than 0."; f.focus(); }
  }, { capture: true });
  f.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); okBtn.click(); } });
  f.focus(); f.select();
  const v = await go, m = Number(f.value);
  S.scaleFrom = null;
  if (v === "ok" && Number.isFinite(m) && m > 0) {
    S.scale = { ...line, metres: m };
    S.widthM = widthFromScale(S.scale); S.widthFrom = "scale"; S.dirty = true;
    showWidth();
    hint(`Scale set: ${m} m over ${px} px, so the plan is ${S.widthM} m wide.`);
  }
  refresh();
}
function drawScale(l, metres) {
  const A = toScreen({ x: l.x1, y: l.y1 }), B = toScreen({ x: l.x2, y: l.y2 });
  const len = Math.hypot(B.x - A.x, B.y - A.y);
  if (len < 0.5) return;
  const ux = (B.x - A.x) / len, uy = (B.y - A.y) / len, nx = -uy * 7, ny = ux * 7;   // end ticks across the line
  ctx.save();
  ctx.lineCap = "butt";
  const stroke = () => {
    ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y);
    ctx.moveTo(A.x - nx, A.y - ny); ctx.lineTo(A.x + nx, A.y + ny);
    ctx.moveTo(B.x - nx, B.y - ny); ctx.lineTo(B.x + nx, B.y + ny);
    ctx.stroke();
  };
  ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 5; ctx.setLineDash([]); stroke();   // a white edge so it shows on any plan
  ctx.strokeStyle = "#111111"; ctx.lineWidth = 2.5; ctx.setLineDash(metres === null ? [3, 3] : [8, 5]); stroke();
  if (metres !== null) {
    const txt = `${metres} m`;
    ctx.font = "600 12px Inter, system-ui, sans-serif";
    const w = ctx.measureText(txt).width + 12, mx = (A.x + B.x) / 2 + nx * 2.2, my = (A.y + B.y) / 2 + ny * 2.2;
    ctx.setLineDash([]); ctx.fillStyle = "#111111";
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(mx - w / 2, my - 10, w, 20, 10) : ctx.rect(mx - w / 2, my - 10, w, 20); ctx.fill();
    ctx.fillStyle = "#ffffff"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(txt, mx, my + 0.5);
  }
  ctx.restore();
}

function showWidth() {
  const f = $("planWidth"), n = $("planWidthNote");
  if (document.activeElement !== f) f.value = S.widthM > 0 ? S.widthM : "";
  n.textContent = !(S.widthM > 0) ? "Unknown: trace a known length with Scale (M), import a CSV, or type it. ARIADNE’s config.json needs it (map.widthMetres)."
    : S.widthFrom === "csv" ? "From the CSV bounds (xmax − xmin). Change it if the CSV is not in metres."
    : S.widthFrom === "file" ? "From the opened paths.json."
    : S.widthFrom === "scale" ? `From the scale line (${S.scale.metres} m). Draw a new one with Scale (M) to change it.`
    : "Typed by you. Or measure it with Scale (M): trace a length you know on the plan.";
}
$("planWidth").addEventListener("change", e => {
  const v = e.target.value.trim(), n = Number(v);
  if (v === "") { S.widthM = null; S.widthFrom = ""; S.scale = null; S.dirty = true; }
  else if (Number.isFinite(n) && n > 0) { S.widthM = n; S.widthFrom = "typed"; S.scale = null; S.dirty = true; }
  showWidth();   // an invalid value is put back
  draw();
});
showWidth();

// ---------------------------------------------------------------- preview in ARIADNE
// Opens the ARIADNE template engine in a new tab and hands it the map being edited (plan image and
// the three JSON files) with postMessage, browser to browser: nothing is uploaded. The engine asks for
// the data once it has loaded. For local testing, ?ariadne=http://localhost:PORT/ points the button at
// a local copy of the engine (only localhost addresses are accepted, so a link cannot send a map elsewhere).
const ARIADNE_DEFAULT = "https://lunavalentin.github.io/ARIADNE_Template/";
function ariadneURL() {
  const q = new URLSearchParams(location.search).get("ariadne");
  if (q) {
    try {
      const u = new URL(q);
      if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) && /^https?:$/.test(u.protocol)) return (u.origin + u.pathname).replace(/\/?$/, "/");
    } catch (e) { /* fall back to the public engine */ }
  }
  return ARIADNE_DEFAULT;
}

async function previewFlow() {
  if (!S.img) { info("Open a plan first", "<p>The preview shows your map on its plan.</p>"); return; }
  const base = ariadneURL(), target = new URL(base).origin;
  const w = window.open(base + "index.html?preview", "_blank");
  if (!w) { info("The preview tab was blocked", "<p>Allow pop-ups for this page, then press <b>Preview in ARIADNE</b> again.</p>"); return; }
  // listen before anything is awaited, so the engine's "ready" cannot arrive unheard
  const data = buildExport();
  const msgP = fetch(S.imgURL).then(r => r.blob())
    .then(plan => ({ type: "ariadne-preview", irs: data["irs.json"], paths: data["paths.json"], barriers: data["barriers.json"], plan, widthMetres: S.widthM > 0 ? S.widthM : null }));
  msgP.catch(() => {});
  const onMsg = e => {
    if (e.source !== w || !e.data || e.data.type !== "ariadne-preview-ready") return;
    window.removeEventListener("message", onMsg);
    msgP.then(msg => w.postMessage(msg, target),
      () => info("Preview failed", "<p>The plan image could not be read. Open the plan again and retry.</p>"));
  };
  window.addEventListener("message", onMsg);
  setTimeout(() => window.removeEventListener("message", onMsg), 60000);
}
$("btnPreview").addEventListener("click", previewFlow);

stage.addEventListener("dragover", e => { e.preventDefault(); stage.classList.add("drop"); });
stage.addEventListener("dragleave", () => stage.classList.remove("drop"));
stage.addEventListener("drop", async e => {
  e.preventDefault(); stage.classList.remove("drop");
  const fs = [...e.dataTransfer.files];
  const img = fs.find(f => /\.(png|jpe?g|svg)$/i.test(f.name));
  const csv = fs.find(f => /\.csv$/i.test(f.name));
  const json = fs.filter(f => /\.json$/i.test(f.name));
  if (img) await loadPlanFromBlob(img, img.name);
  if (json.length) await openJSONFiles(json);
  if (csv) await importCSVText(await csv.text(), csv.name);
});

window.addEventListener("beforeunload", e => { if (S.dirty) { e.preventDefault(); e.returnValue = ""; } });
new ResizeObserver(resize).observe(stage);
// a change of pixel density (the window moved to another screen) does not resize the stage
(function watchDensity() {
  if (!window.matchMedia) return;
  const mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  const on = () => { resize(); watchDensity(); };
  if (mq.addEventListener) mq.addEventListener("change", on, { once: true }); else if (mq.addListener) mq.addListener(on);
})();

// hooks for the automated tests (tests/test_web.py)
window.ARIADNE_MAKER = { S, toScreen, buildExport, exportWarnings, checkCSV, ariadneURL };

refresh();
})();
