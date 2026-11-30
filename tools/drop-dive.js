#!/usr/bin/env node
/* =============================================================================
   tools/drop-dive.js [levels] [--all] [--budget N]

   Finds every overhead obstacle placed just after a drop in the ground and
   measures, in the simulation, how long the player has to dive under it.
   Built-in Node modules only.

     node tools/drop-dive.js            all levels, the drop-then-dive spots
     node tools/drop-dive.js 10         one level
     node tools/drop-dive.js --all      also the spots that are not tight

   Exits 1 if a tight spot has no nudge (def.nudge in js/levels.js) at its cell.

   A spot is a bar (-), hanging wall ('), low tunnel (=), floating spike block
   (*) or hurdle bar (the bar half of &) whose front edge is at most 2 beats
   after a step down (v, V, Y). Each is played from the solver's own path at
   margin 0 (the game), starting half a beat before the edge:

     walk   run off the ledge with no input, hold roll from tick t on. The
            window is the number of ticks from leaving the ledge (the first
            tick in the air) to the last t that still clears the obstacle,
            that tick included. Holding roll earlier, on the ledge, is the
            same as pressing on the first tick in the air, so it adds nothing.
     jump   jump off the ledge at tick j, hold roll from tick t > j on. For
            the best j: the ticks from the jump to the last t that clears.
            Only used where walking off cannot work.
     slot   the ticks the dive itself may start on: the walk window, or for
            a jump spot the t that clear after the best j (too early lands
            back on the ledge, too late hits the obstacle).
     hop    the jump ticks that clear it with no dive at all.

   The window of the spot is walk's, or jump's where walk has none. Its slot
   is compared with the other inputs of the level: every press on the
   solver's path (at margin 0) is moved earlier and later, a tick at a time,
   up to a beat each way, and its window is the number of start ticks that
   still play on alive for 3 beats. A spot is tight when its slot is well
   under the 25th percentile of those windows (below 80 % of it). A tight spot is fixed with a nudge
   that gives it about 1.5 to 2 times its old window (README, Difficulty), so
   it may still be under that percentile: it is then listed as nudged.

   A runner that is already in the air at the edge (it jumped something on
   the ledge) leaves the ledge at that jump.
   ========================================================================== */
"use strict";
const path = require("path");
const DF = require("./difficulty.js");

const args = process.argv.slice(2), root = path.resolve(__dirname, "..");
let budget = 6e6, sel = null, all = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--budget") budget = +args[++i];
  else if (args[i] === "--all") all = true;
  else { const m = /^(\d+)(?:-(\d+))?$/.exec(args[i]); if (m) sel = [+m[1], +(m[2] || m[1])]; }
}
const api = DF.load(root), SIM = api.SIM, TPB = SIM.TPB, DX = SIM.DX, HW = SIM.HW;
const OVER = { bar: "-", st: "'", tn: "=", fb: "*", hb: "&" };
const AHEAD = 8;   /* units: 2 beats */
const WELL = 0.8;  /* tight: a slot well under (below this share of) the level's 25th percentile input window */

/* the solver's path at margin 0, one input per tick, and the state after every tick */
function track(L) {
  const sol = SIM.solve(L, 0, budget, 6);
  if (!sol.ok) return null;
  const P = []; sol.path.forEach(function (v) { for (let k = 0; k < sol.DEC; k++) P.push(v); });
  const st = [SIM.newState()];
  const s = SIM.newState();
  for (let t = 0; t < P.length && !s.dead && !s.won; t++) { SIM.step(L, s, P[t] & 1, P[t] & 2, 0); st.push(SIM.clone(s)); }
  return { P: P, st: st };
}
/* play on from state s with input(t) (t the absolute tick about to be stepped) until x passes xEnd */
function survives(L, s0, input, xEnd) {
  const s = SIM.clone(s0);
  while (!s.dead && !s.won && s.tick * DX - HW <= xEnd) { const v = input(s.tick); SIM.step(L, s, v & 1, v & 2, 0); }
  return !s.dead;
}
function leaveTick(L, s0, input) {
  const s = SIM.clone(s0);
  for (let k = 0; k < 4 * TPB; k++) { const v = input(s.tick); SIM.step(L, s, v & 1, v & 2, 0); if (!s.gr) return s.tick; if (s.dead) return -1; }
  return -1;
}

/* a drop-then-dive spot: edge e (step down), obstacle o */
function spot(L, tr, e, o) {
  const tE = Math.ceil(e / DX), ta = Math.max(0, tE - TPB / 2), sa = tr.st[ta];
  if (!sa || sa.dead) return null;
  const tO = Math.ceil((o.x0 + HW) / DX), xEnd = o.x1 + 0.05;
  let tLeave;
  /* already in the air at ta: the ledge was left at the last take-off on the path */
  if (!sa.gr) { let t = ta; while (t > 0 && !tr.st[t].gr) t--; tLeave = t + 1; }
  else tLeave = leaveTick(L, sa, function () { return 0; });
  const walk = [];
  for (let td = ta; td <= tO; td++) if (survives(L, sa, function (t) { return t >= td ? 2 : 0; }, xEnd)) walk.push(td);
  const r = { tE: tE, tLeave: tLeave, walk: walk, lastWalk: walk.length ? walk[walk.length - 1] : -1 };
  r.walkWin = walk.length && tLeave > 0 ? Math.max(0, r.lastWalk - tLeave + 1) : 0;
  /* jump off at tj and roll from td on (tj < td), or jump with no roll at all (td = never) */
  r.jump = null; r.hop = 0;
  if (sa.gr) {
    let best = null, nj = 0;
    for (let tj = ta + 1; tj <= tE + 12; tj++) {
      if (survives(L, sa, function (t) { return t === tj ? 1 : 0; }, xEnd)) r.hop++;
      let last = -1, slot = 0;
      for (let td = tj + 1; td <= tO; td++)
        if (survives(L, sa, function (t) { return t === tj ? 1 : t >= td ? 2 : 0; }, xEnd)) { last = td; slot++; }
      if (last < 0) continue;
      nj++;
      const w = last - tj + 1;
      if (!best || w > best.win) best = { tj: tj, last: last, win: w, slot: slot };
    }
    if (best) { best.n = nj; r.jump = best; }
  }
  /* the spot's window: walking off and diving, or, where that cannot work, jumping off and diving */
  r.win = r.walkWin || (r.jump ? r.jump.win : 0);
  /* the ticks the dive itself may start on: after a walk-off every tick up to the last; after a jump only some */
  r.slot = r.walkWin || (r.jump ? r.jump.slot : 0);
  r.how = r.walkWin ? "walk" : r.jump ? "jump" : "none";
  return r;
}

/* every press on the path, moved up to half a beat each way: how many start ticks still play on for 3 beats */
function inputWindows(L, tr) {
  const P = tr.P, out = [], H = TPB;
  for (let t = 1; t < P.length - 3 * TPB; t++) for (const bit of [1, 2]) {
    if (!(P[t] & bit) || (P[t - 1] & bit)) continue;
    let end = t; while (end < P.length && (P[end] & bit)) end++;
    const ok = function (d) {
      const t0 = Math.max(0, t + Math.min(0, d) - 1), start = t + d, stop = Math.max(end, start + 1);
      const inp = function (k) {
        let v = P[k] || 0;
        if (k >= Math.min(t, start) && k < Math.max(end, stop)) v = (v & ~bit) | (k >= start && k < stop ? bit : 0);
        return v;
      };
      return survives(L, tr.st[t0], inp, (t + 3 * TPB) * DX);
    };
    let lo = 0, hi = 0;
    while (lo < H && ok(-(lo + 1))) lo++;
    while (hi < H && ok(hi + 1)) hi++;
    out.push({ t: t, bit: bit, win: lo + hi + 1, x: t * DX });
  }
  return out;
}
function pct(a, p) { const s = a.slice().sort(function (x, y) { return x - y; }); return s.length ? s[Math.floor(p * (s.length - 1))] : 0; }
function median(a) { return pct(a, 0.5); }

module.exports = { track: track, spot: spot, inputWindows: inputWindows, api: api };
if (require.main === module) {
const lo = sel ? sel[0] : 1, hi = sel ? sel[1] : api.LEVELS.length, rows = [];
const head = ["lv", "cell", "obst", "drop", "dist", "how", "leave", "last", "window", "ms", "slot", "hop", "lvl q25", "lvl med", "flat roll", "nudge", "tight"];
let open = 0;
/* the chart cell an overhead obstacle was built at (its box starts 0.6 to 4.6 units into the cell) */
function cellOf(L, o) {
  const ch = OVER[o.v];
  for (let c = Math.floor(o.x0 / 2); c >= Math.floor(o.x0 / 2) - 3; c--) if (L.T[c] === ch && !(ch === "=" && L.T[c - 1] === "=")) return c;
  return Math.floor(o.x0 / 2);
}
for (let n = lo; n <= hi; n++) {
  const L = api.level(n), tr = track(L), bpm = api.LEVELS[n - 1].mu[0], ms = 60000 / bpm / TPB;
  if (!tr) { rows.push([String(n), "UNSOLVED"]); continue; }
  const iw = inputWindows(L, tr), wins = iw.map(function (w) { return w.win; }), med = pct(wins, 0.5), q25 = pct(wins, 0.25);
  /* plain rolls on flat ground: a slide press with no step, pit or zone in the beat before it */
  const flat = iw.filter(function (w) { if (w.bit !== 2 || !tr.st[w.t].gr) return false; const b = L.baseAt(w.x); for (let x = w.x - 4; x <= w.x + 2; x += 0.25) if (L.baseAt(x) !== b) return false; return true; });
  const flatMed = median(flat.map(function (w) { return w.win; }));
  if (process.env.DD_DIST) { const q = function (a) { a = a.slice().sort(function (x, y) { return x - y; }); return a.length + " inputs: " + [0.1, 0.25, 0.5, 0.75].map(function (p) { return a[Math.floor(p * (a.length - 1))]; }).join(" / "); };
    console.log("L" + n, "jumps", q(iw.filter(function (w) { return w.bit === 1; }).map(function (w) { return w.win; })), "| rolls", q(iw.filter(function (w) { return w.bit === 2; }).map(function (w) { return w.win; })), "| flat rolls", q(flat.map(function (w) { return w.win; }))); }
  const edges = [];
  for (let i = 0; i < L.cells; i++) if ("vVY".indexOf(L.T[i]) >= 0) edges.push(2 * i + 2);
  L.objs.forEach(function (o) {
    if (o.k !== "L" || !OVER[o.v] || o.flip) return;
    let e = null; edges.forEach(function (x) { if (x <= o.x0 + 1e-9 && x > o.x0 - AHEAD) e = x; });
    if (e === null) return;
    /* only the first thing after the drop */
    if (L.objs.some(function (p) { return p !== o && p.x1 > e && p.x0 < o.x0 - 1e-9; })) return;
    const r = spot(L, tr, e, o);
    if (!r) return;
    const tight = r.slot < WELL * q25, c = cellOf(L, o), nd = (api.LEVELS[n - 1].nudge || []).find(function (f) { return f[0] === c; });
    if (tight && !nd) open++;
    if (!tight && !all) return;
    rows.push([String(n), String(c) + " " + L.T.slice(Math.floor(e / 2) - 1, c + 1).join(""), OVER[o.v], String(L.baseAt(e - 0.01) - L.baseAt(e + 0.01)),
      (o.x0 - e).toFixed(1), r.how, String(r.how === "jump" ? r.jump.tj : r.tLeave),
      String(r.how === "jump" ? r.jump.last : r.lastWalk), String(r.win), (r.win * ms).toFixed(0), String(r.slot), String(r.hop), String(q25), String(med), flat.length ? String(flatMed) : "-",
      nd ? (nd[2] ? "back " : "front ") + nd[1] : "-", tight ? (nd ? "nudged" : "TIGHT") : ""]);
  });
  if (!sel || hi > lo) process.stderr.write(".");
}
if (!sel || hi > lo) process.stderr.write("\n");
const tab = [head].concat(rows), w = head.map(function (_, c) { return Math.max.apply(null, tab.map(function (r) { return (r[c] || "").length; })); });
tab.forEach(function (r, i) {
  console.log(r.map(function (c, j) { c = c || ""; return j === 1 || j === 5 ? c + " ".repeat(w[j] - c.length) : " ".repeat(w[j] - c.length) + c; }).join("  "));
  if (!i) console.log(w.map(function (x) { return "-".repeat(x); }).join("  "));
});
console.log("\ncell: the obstacle's chart cell, then the chart from the step down to it. window: ticks (96 a beat), ms at the level's tempo." +
  "\nhop: jump ticks that clear it with no dive at all (an obstacle you can jump). lvl q25 / lvl med: the 25th percentile and median window of" +
  "\nevery input on the level's path; flat roll: median of the plain rolls on flat ground (- if none). nudge: the level's nudge at that cell" +
  "\n(back: moved back, front: front trimmed, in units). tight: the slot is under 80 % of lvl q25; TIGHT: and no nudge has made it fairer." +
  "\n\ndrop-dive: " + (open ? open + " tight spot" + (open > 1 ? "s" : "") + " with no nudge" : "ok, every tight spot is nudged"));
process.exit(open ? 1 : 0);
}
