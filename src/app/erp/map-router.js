/* Process map routing, adapted from the BPI builder
   (ProcessCanvas.tsx + workflow.ts, the user's own code).
   Pure geometry: no DOM, no React. A line always enters its target
   through a port on the target's edge, every segment is horizontal
   or vertical, and every edge connects a specific exit port on the
   source to a specific entry port on the target. The route is a
   minimal-turn orthogonal route found by a Dijkstra search over
   the candidate coordinates, minimizing turns first and then length.
   Routing is deterministic: same layout, same path. */

export const DECISION_NODE_W = 220;

export function nodeWidth(n) {
  return n.kind === "gateway-if" ? DECISION_NODE_W : 200;
}

export const PLACEMENT_NODE_HEIGHT = {
  start: 96,
  end: 96,
  task: 103,
  "gateway-if": 88,
  "gateway-or": 120,
  "gateway-and": 88,
  "gateway-merge": 88,
  "sub-process": 75,
};

// The placement point marks the CENTRE of the next box: shift the
// top-left up and left by half the node's width and height, on
// the same 10px grid a drag lands on.
export function placementTopLeft(kind, p) {
  var h = PLACEMENT_NODE_HEIGHT[kind] || 96;
  return {
    x: Math.round((p.x - 100) / 10) * 10,
    y: Math.round((p.y - h / 2) / 10) * 10,
  };
}

export const GATEWAY_LABELS = {
  "gateway-if": "only one path is taken",
  "gateway-or": "OR (Inclusive): one or more paths, optional Default path",
  "gateway-and": "AND (Parallel): all paths, no conditions",
  "gateway-merge": "Merge: branches rejoin, one path out",
};

const ROUTE_CLEARANCE = 12;
const ROUTE_TURN_COST = 10000;
export const STAGE_W = 2400;
export const STAGE_H = 850;
export const EDGE_CORNER_RADIUS = 10;
export const LABEL_OFFSET_PX = 60;

function routeBoxes(nodes, heights) {
  return nodes.map(function (n) {
    var h = heights[n.id] || 74;
    return { id: n.id, left: n.x, top: n.y, right: n.x + nodeWidth(n), bottom: n.y + h };
  });
}

function routeExpanded(b) {
  return { left: b.left - ROUTE_CLEARANCE, top: b.top - ROUTE_CLEARANCE, right: b.right + ROUTE_CLEARANCE, bottom: b.bottom + ROUTE_CLEARANCE };
}

function routeSegmentHitsBox(a, b, box) {
  if (a.y === b.y) {
    if (a.y <= box.top || a.y >= box.bottom) return false;
    var lo = Math.min(a.x, b.x);
    var hi = Math.max(a.x, b.x);
    return Math.min(hi, box.right) - Math.max(lo, box.left) > 0;
  }
  if (a.x === b.x) {
    if (a.x <= box.left || a.x >= box.right) return false;
    var lo2 = Math.min(a.y, b.y);
    var hi2 = Math.max(a.y, b.y);
    return Math.min(hi2, box.bottom) - Math.max(lo2, box.top) > 0;
  }
  return false;
}

function routeSimplify(points) {
  var out = [];
  for (var i = 0; i < points.length; i++) {
    var p = points[i];
    var last = out[out.length - 1];
    if (last && last.x === p.x && last.y === p.y) continue;
    var prev = out[out.length - 2];
    if (last && prev) {
      var cross = (last.x - prev.x) * (p.y - last.y) - (last.y - prev.y) * (p.x - last.x);
      if (cross === 0) {
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

export function routeMidpoint(points) {
  var total = 0;
  for (var i = 1; i < points.length; i++) total += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
  var walked = 0;
  for (var j = 1; j < points.length; j++) {
    var a = points[j - 1];
    var b = points[j];
    var len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (walked + len >= total / 2) {
      var t = len === 0 ? 0 : (total / 2 - walked) / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    walked += len;
  }
  var last = points[points.length - 1];
  return last || { x: 0, y: 0 };
}

export function routePointAt(points, distance) {
  var total = 0;
  for (var i = 1; i < points.length; i++) total += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
  var target = Math.min(distance, total / 2);
  var walked = 0;
  for (var j = 1; j < points.length; j++) {
    var a = points[j - 1];
    var b = points[j];
    var len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (walked + len >= target) {
      var t = len === 0 ? 0 : (target - walked) / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    walked += len;
  }
  var last = points[points.length - 1];
  return last || { x: 0, y: 0 };
}

export function roundedEdgePath(points, radius) {
  radius = radius == null ? EDGE_CORNER_RADIUS : radius;
  if (points.length === 0) return "";
  if (points.length < 3) return points.map(function (p, i) { return (i === 0 ? "M" : "L") + " " + p.x + " " + p.y; }).join(" ");
  var d = "M " + points[0].x + " " + points[0].y;
  for (var i = 1; i < points.length - 1; i++) {
    var prev = points[i - 1];
    var cur = points[i];
    var next = points[i + 1];
    var lenIn = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    var lenOut = Math.hypot(next.x - cur.x, next.y - cur.y);
    var r = lenIn === 0 || lenOut === 0 ? 0 : Math.max(0, Math.min(radius, lenIn / 2, lenOut / 2));
    if (r === 0) {
      d += " L " + cur.x + " " + cur.y;
      continue;
    }
    var ax = cur.x + ((prev.x - cur.x) / lenIn) * r;
    var ay = cur.y + ((prev.y - cur.y) / lenIn) * r;
    var bx = cur.x + ((next.x - cur.x) / lenOut) * r;
    var by = cur.y + ((next.y - cur.y) / lenOut) * r;
    d += " L " + ax + " " + ay + " Q " + cur.x + " " + cur.y + " " + bx + " " + by;
  }
  var last = points[points.length - 1];
  d += " L " + last.x + " " + last.y;
  return d;
}

var ROUTE_DIRS = [
  { dir: "E", dx: 1, dy: 0 },
  { dir: "S", dx: 0, dy: 1 },
  { dir: "W", dx: -1, dy: 0 },
  { dir: "N", dx: 0, dy: -1 },
];

function routeOpposite(d) {
  return d === "E" ? "W" : d === "W" ? "E" : d === "S" ? "N" : "S";
}

// Minimal-turn router: Dijkstra over (vertex, arrival direction),
// ordered by cost with an insertion-order tiebreak so the result
// is deterministic. No heuristic: the turn-first cost is the whole
// objective. Returns null when no obstacle-free path exists.
function minimalTurnRoute(start, startDir, goal, goalDir, boxes, fromId, toId) {
  var xsSet = {};
  var ysSet = {};
  xsSet[0] = true; xsSet[STAGE_W] = true; xsSet[start.x] = true; xsSet[goal.x] = true;
  ysSet[0] = true; ysSet[STAGE_H] = true; ysSet[start.y] = true; ysSet[goal.y] = true;
  for (var bi = 0; bi < boxes.length; bi++) {
    var b = boxes[bi];
    xsSet[b.left - ROUTE_CLEARANCE] = true;
    xsSet[b.right + ROUTE_CLEARANCE] = true;
    ysSet[b.top - ROUTE_CLEARANCE] = true;
    ysSet[b.bottom + ROUTE_CLEARANCE] = true;
  }
  var xs = Object.keys(xsSet).map(Number).filter(function (x) { return x >= 0 && x <= STAGE_W; }).sort(function (a, b2) { return a - b2; });
  var ys = Object.keys(ysSet).map(Number).filter(function (y) { return y >= 0 && y <= STAGE_H; }).sort(function (a, b2) { return a - b2; });
  var nx = xs.length;
  var xIndex = {};
  var yIndex = {};
  xs.forEach(function (x, i) { xIndex[x] = i; });
  ys.forEach(function (y, i) { yIndex[y] = i; });
  var sx = xIndex[start.x];
  var sy = yIndex[start.y];
  var gx = xIndex[goal.x];
  var gy = yIndex[goal.y];
  if (sx === undefined || sy === undefined || gx === undefined || gy === undefined) return null;

  var expanded = boxes.map(function (bb) {
    var e = routeExpanded(bb);
    e.id = bb.id;
    return e;
  });
  var overlapsExpanded = function (a, b2) {
    return Math.min(a.right, b2.right) - Math.max(a.left, b2.left) > 0 &&
      Math.min(a.bottom, b2.bottom) - Math.max(a.top, b2.top) > 0;
  };
  var fromExpanded = null;
  var toExpanded = null;
  for (var ei = 0; ei < expanded.length; ei++) {
    if (expanded[ei].id === fromId) fromExpanded = expanded[ei];
    if (expanded[ei].id === toId) toExpanded = expanded[ei];
  }
  var transparent = {};
  for (var ti = 0; ti < expanded.length; ti++) {
    var e2 = expanded[ti];
    if (e2.id !== fromId && e2.id !== toId &&
      ((fromExpanded && overlapsExpanded(e2, fromExpanded)) ||
        (toExpanded && overlapsExpanded(e2, toExpanded)))) {
      transparent[e2.id] = true;
    }
  }
  var at = function (ix, iy) { return { x: xs[ix], y: ys[iy] }; };
  var isEndpoint = function (ix, iy) { return (ix === sx && iy === sy) || (ix === gx && iy === gy); };
  var vertexBlocked = function (ix, iy) {
    if (isEndpoint(ix, iy)) return false;
    var p = at(ix, iy);
    for (var k = 0; k < expanded.length; k++) {
      var e3 = expanded[k];
      if (!transparent[e3.id] && p.x > e3.left && p.x < e3.right && p.y > e3.top && p.y < e3.bottom) return true;
    }
    return false;
  };
  var stepBlocked = function (ax, ay, bx, by) {
    var a = at(ax, ay);
    var b2 = at(bx, by);
    var skipFrom = ax === sx && ay === sy;
    var skipTo = bx === gx && by === gy;
    for (var k = 0; k < expanded.length; k++) {
      var e3 = expanded[k];
      if (!transparent[e3.id] && (!skipFrom || e3.id !== fromId) && (!skipTo || e3.id !== toId) && routeSegmentHitsBox(a, b2, e3)) return true;
    }
    return false;
  };
  var dirIndex = function (d) { return d === "E" ? 0 : d === "S" ? 1 : d === "W" ? 2 : 3; };
  var stateKey = function (ix, iy, d) { return (iy * nx + ix) * 4 + dirIndex(d); };
  var costOf = function (turns, length) { return turns * ROUTE_TURN_COST + length; };
  var neighborsOf = function (ix, iy) {
    var out = [];
    for (var di = 0; di < ROUTE_DIRS.length; di++) {
      var d = ROUTE_DIRS[di];
      if (d.dir === goalDir) {
        var onLine = d.dx !== 0 ? ys[iy] === goal.y : xs[ix] === goal.x;
        var beyond = d.dx !== 0 ? (d.dx > 0 ? goal.x > xs[ix] : goal.x < xs[ix]) : d.dy > 0 ? goal.y > ys[iy] : goal.y < ys[iy];
        if (onLine && beyond) {
          var gix = d.dx !== 0 ? gx : ix;
          var giy = d.dy !== 0 ? gy : iy;
          if (!stepBlocked(ix, iy, gix, giy)) {
            out.push({ ix: gix, iy: giy, dir: d.dir });
            continue;
          }
        }
      }
      var cx = ix;
      var cy = iy;
      for (;;) {
        var nx2 = cx + d.dx;
        var ny2 = cy + d.dy;
        if (nx2 < 0 || nx2 >= nx || ny2 < 0 || ny2 >= ys.length) break;
        if (stepBlocked(ix, iy, nx2, ny2)) break;
        if (vertexBlocked(nx2, ny2)) { cx = nx2; cy = ny2; continue; }
        out.push({ ix: nx2, iy: ny2, dir: d.dir });
        break;
      }
    }
    return out;
  };
  var heap = [];
  var seq = 0;
  var push = function (e) {
    heap.push(e);
    var i = heap.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (heap[parent].cost < heap[i].cost || (heap[parent].cost === heap[i].cost && heap[parent].seq <= heap[i].seq)) break;
      var tmp = heap[parent];
      heap[parent] = heap[i];
      heap[i] = tmp;
      i = parent;
    }
  };
  var pop = function () {
    var top = heap[0];
    var last = heap.pop();
    if (heap.length > 0 && last !== undefined) {
      heap[0] = last;
      var i = 0;
      for (;;) {
        var left = i * 2 + 1;
        var right = left + 1;
        var smallest = i;
        if (left < heap.length && (heap[left].cost < heap[smallest].cost || (heap[left].cost === heap[smallest].cost && heap[left].seq < heap[smallest].seq))) smallest = left;
        if (right < heap.length && (heap[right].cost < heap[smallest].cost || (heap[right].cost === heap[smallest].cost && heap[right].seq < heap[smallest].seq))) smallest = right;
        if (smallest === i) break;
        var tmp2 = heap[smallest];
        heap[smallest] = heap[i];
        heap[i] = tmp2;
        i = smallest;
      }
    }
    return top;
  };
  var best = {};
  var cameFrom = {};
  var seed = null;
  var seedNbs = neighborsOf(sx, sy);
  for (var si = 0; si < seedNbs.length; si++) if (seedNbs[si].dir === startDir) { seed = seedNbs[si]; break; }
  if (!seed) return null;
  if (seed.ix === gx && seed.iy === gy && startDir !== goalDir) return null;
  var firstLen = Math.abs(xs[seed.ix] - xs[sx]) + Math.abs(ys[seed.iy] - ys[sy]);
  var firstKey = stateKey(seed.ix, seed.iy, startDir);
  best[firstKey] = costOf(0, firstLen);
  push({ cost: costOf(0, firstLen), seq: seq++, key: firstKey, ix: seed.ix, iy: seed.iy, dir: startDir, turns: 0, length: firstLen });
  while (heap.length > 0) {
    var cur = pop();
    if (!cur) break;
    if (cur.cost > (best[cur.key] == null ? Infinity : best[cur.key])) continue;
    if (cur.ix === gx && cur.iy === gy) {
      var pts = [at(gx, gy)];
      var k = cur.key;
      while (k !== undefined) {
        var prev = cameFrom[k];
        if (!prev) break;
        pts.push(at(prev.ix, prev.iy));
        k = prev.key;
      }
      pts.reverse();
      return routeSimplify([start].concat(pts));
    }
    var nbs = neighborsOf(cur.ix, cur.iy);
    for (var ni = 0; ni < nbs.length; ni++) {
      var nb = nbs[ni];
      if (nb.dir === routeOpposite(cur.dir)) continue;
      var isGoal = nb.ix === gx && nb.iy === gy;
      if (isGoal && nb.dir !== goalDir) continue;
      var stepLen = Math.abs(xs[nb.ix] - xs[cur.ix]) + Math.abs(ys[nb.iy] - ys[cur.iy]);
      var turns = cur.turns + (nb.dir === cur.dir ? 0 : 1);
      var length = cur.length + stepLen;
      var cost = costOf(turns, length);
      var nkey = stateKey(nb.ix, nb.iy, nb.dir);
      if (cost >= (best[nkey] == null ? Infinity : best[nkey])) continue;
      best[nkey] = cost;
      cameFrom[nkey] = { key: cur.key, ix: cur.ix, iy: cur.iy, dir: cur.dir };
      push({ cost: cost, seq: seq++, key: nkey, ix: nb.ix, iy: nb.iy, dir: nb.dir, turns: turns, length: length });
    }
  }
  return null;
}

export function backEdgeIds(edges) {
  var incoming = {};
  var adjacency = {};
  var nodes = {};
  for (var i = 0; i < edges.length; i++) {
    var e = edges[i];
    nodes[e.from] = true;
    nodes[e.to] = true;
    incoming[e.to] = (incoming[e.to] || 0) + 1;
    (adjacency[e.from] = adjacency[e.from] || []).push(e.to);
  }
  var dist = {};
  var queue = [];
  for (var n in nodes) {
    if ((incoming[n] || 0) === 0) {
      dist[n] = 0;
      queue.push(n);
    }
  }
  for (var qi = 0; qi < queue.length; qi++) {
    var cur = queue[qi];
    var d = dist[cur];
    var nexts = adjacency[cur] || [];
    for (var j = 0; j < nexts.length; j++) {
      if (dist[nexts[j]] === undefined) {
        dist[nexts[j]] = d + 1;
        queue.push(nexts[j]);
      }
    }
  }
  var back = {};
  for (var k = 0; k < edges.length; k++) {
    var e2 = edges[k];
    var df = dist[e2.from];
    var dt = dist[e2.to];
    if (df !== undefined && dt !== undefined && dt < df) back[e2.id] = true;
  }
  return back;
}

// A map is branched when any node is a gateway or a sub-process,
// when any node has more than one outgoing edge, or when any edge
// is a loop-back. A branched map is hand-placed: lining it up
// would flatten the branches into one straight row, so Align
// leaves it exactly as it is.
export function isBranchedMap(nodes, edges) {
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].kind.indexOf("gateway") === 0 || nodes[i].kind === "sub-process") return true;
  }
  var outCount = {};
  for (var j = 0; j < edges.length; j++) outCount[edges[j].from] = (outCount[edges[j].from] || 0) + 1;
  for (var k in outCount) if (outCount[k] > 1) return true;
  var back = backEdgeIds(edges);
  for (var b in back) return true;
  return false;
}

// Linear-align positions: Start, then the tasks in step order,
// then any gateways, then anything else, then End, all on the
// same middle so the lines run perfectly horizontal.
export var ALIGN_ROW_MIDDLE = 430;
export function alignRowPositions(nodes, stepOrder, heights) {
  var start = null;
  var ends = [];
  var gateways = [];
  var others = [];
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n.kind === "start") start = n;
    else if (n.kind === "end") ends.push(n);
    else if (n.kind.indexOf("gateway") === 0) gateways.push(n);
    else if (!n.stepId) others.push(n);
  }
  var tasks = [];
  for (var j = 0; j < stepOrder.length; j++) {
    for (var k = 0; k < nodes.length; k++) {
      if (nodes[k].stepId === stepOrder[j]) { tasks.push(nodes[k]); break; }
    }
  }
  var ordered = [];
  if (start) ordered.push(start);
  ordered = ordered.concat(tasks, gateways, others, ends);
  var spacing = Math.max(210, Math.min(230, (2200 - 60) / Math.max(1, ordered.length - 1)));
  var out = {};
  for (var m = 0; m < ordered.length; m++) {
    var nn = ordered[m];
    out[nn.id] = { x: 60 + m * spacing, y: ALIGN_ROW_MIDDLE - (heights[nn.id] || 96) / 2 };
  }
  return out;
}

// The point of a port on a node box, and the direction a line
// leaves (outward) or arrives (inward) through it.
function routePortPoint(box, port) {
  if (port === "left") return { x: box.left, y: (box.top + box.bottom) / 2 };
  if (port === "right") return { x: box.right, y: (box.top + box.bottom) / 2 };
  if (port === "top") return { x: (box.left + box.right) / 2, y: box.top };
  return { x: (box.left + box.right) / 2, y: box.bottom };
}
function portOutDir(port) {
  return port === "left" ? "W" : port === "right" ? "E" : port === "top" ? "N" : "S";
}
function portInDir(port) {
  return routeOpposite(portOutDir(port));
}

export function minimalTurnCost(points) {
  var length = 0;
  var turns = 0;
  for (var i = 1; i < points.length; i++) {
    length += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
    if (i > 1) {
      var prevDx = Math.sign(points[i - 1].x - points[i - 2].x);
      var prevDy = Math.sign(points[i - 1].y - points[i - 2].y);
      var dx = Math.sign(points[i].x - points[i - 1].x);
      var dy = Math.sign(points[i].y - points[i - 1].y);
      if (dx !== prevDx || dy !== prevDy) turns++;
    }
  }
  return turns * ROUTE_TURN_COST + length;
}

function routeForPorts(from, to, fromPort, toPort, fromH, toH, boxes) {
  var fromBox = { id: from.id, left: from.x, top: from.y, right: from.x + nodeWidth(from), bottom: from.y + fromH };
  var toBox = { id: to.id, left: to.x, top: to.y, right: to.x + nodeWidth(to), bottom: to.y + toH };
  return minimalTurnRoute(
    routePortPoint(fromBox, fromPort),
    portOutDir(fromPort),
    routePortPoint(toBox, toPort),
    portInDir(toPort),
    boxes,
    from.id,
    to.id
  );
}

function forwardEntryPort(from, to, fromH, toH) {
  var rowsOverlap = to.y < from.y + fromH && from.y < to.y + toH;
  var targetBelow = to.y >= from.y + fromH;
  if (rowsOverlap) return to.x + nodeWidth(to) / 2 >= from.x + nodeWidth(from) / 2 ? "left" : "right";
  if (targetBelow) return "top";
  return "bottom";
}

function fallbackElbow(from, to, exit, entry, fromH, toH) {
  var fromBox = { id: from.id, left: from.x, top: from.y, right: from.x + nodeWidth(from), bottom: from.y + fromH };
  var toBox = { id: to.id, left: to.x, top: to.y, right: to.x + nodeWidth(to), bottom: to.y + toH };
  var start = routePortPoint(fromBox, exit);
  var goal = routePortPoint(toBox, entry);
  var out = portOutDir(exit);
  var into = portInDir(entry);
  var outHorizontal = out === "E" || out === "W";
  var inHorizontal = into === "E" || into === "W";
  if (outHorizontal && !inHorizontal) {
    return routeSimplify([start, { x: goal.x, y: start.y }, goal]);
  }
  if (!outHorizontal && inHorizontal) {
    return routeSimplify([start, { x: start.x, y: goal.y }, goal]);
  }
  if (outHorizontal && inHorizontal) {
    var midX = Math.round((start.x + goal.x) / 2);
    return routeSimplify([start, { x: midX, y: start.y }, { x: midX, y: goal.y }, goal]);
  }
  var midY = Math.round((start.y + goal.y) / 2);
  return routeSimplify([start, { x: start.x, y: midY }, { x: goal.x, y: midY }, goal]);
}

// The drop port for a port drag: the port of the target nearest
// the source's centre, i.e. the port facing the source.
export function resolveDropPort(from, to, fromH, toH) {
  var fc = { x: from.x + nodeWidth(from) / 2, y: from.y + fromH / 2 };
  var toBox = { id: to.id, left: to.x, top: to.y, right: to.x + nodeWidth(to), bottom: to.y + toH };
  var ports = ["left", "right", "top", "bottom"];
  var best = "left";
  var bestD = Infinity;
  for (var i = 0; i < ports.length; i++) {
    var pt = routePortPoint(toBox, ports[i]);
    var d = Math.hypot(pt.x - fc.x, pt.y - fc.y);
    if (d < bestD) {
      bestD = d;
      best = ports[i];
    }
  }
  return best;
}

// Port selection when the router must pick: the pair whose
// minimal-turn path is shortest and cleanest.
export function chooseEdgePorts(from, to, fromH, toH, nodes, heights, isLoopBack) {
  var boxes = routeBoxes(nodes, heights);
  var fromMidY = from.y + fromH / 2;
  var toMidY = to.y + toH / 2;
  var fromCx = from.x + nodeWidth(from) / 2;
  var toCx = to.x + nodeWidth(to) / 2;
  var rowsOverlap = to.y < from.y + fromH && from.y < to.y + toH;
  var targetBelow = to.y >= from.y + fromH;
  var targetAbove = to.y + toH <= from.y;
  var sideToward = toCx >= fromCx ? "right" : "left";
  var sideEntry = sideToward === "right" ? "left" : "right";
  if (!isLoopBack) {
    var exit;
    var entry;
    if (rowsOverlap) {
      exit = sideToward;
      entry = sideEntry;
    } else if (targetBelow) {
      exit = "bottom";
      entry = "top";
    } else if (targetAbove) {
      var aligned = toCx >= from.x && toCx <= from.x + nodeWidth(from);
      exit = aligned ? "top" : sideToward;
      entry = "bottom";
    } else {
      exit = sideToward;
      entry = sideEntry;
    }
    return { fromPort: exit, toPort: entry, points: routeForPorts(from, to, exit, entry, fromH, toH, boxes) };
  }
  var horizontalGap =
    to.x + nodeWidth(to) <= from.x
      ? from.x - (to.x + nodeWidth(to))
      : to.x >= from.x + nodeWidth(from)
        ? to.x - (from.x + nodeWidth(from))
        : 0;
  var levelAndClose = Math.abs(fromMidY - toMidY) <= 120 && horizontalGap <= 400;
  var preferred = levelAndClose ? "side" : "bottom";
  var candidates = [
    { name: "side", fromPort: sideToward, toPort: sideEntry, penalty: preferred === "side" ? 0 : 200 },
    { name: "bottom", fromPort: "top", toPort: "bottom", penalty: preferred === "bottom" ? 0 : 200 },
    { name: "top", fromPort: "top", toPort: "top", penalty: 400 },
  ];
  var best = null;
  var bestScore = Infinity;
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    var pts = routeForPorts(from, to, c.fromPort, c.toPort, fromH, toH, boxes);
    if (!pts) continue;
    /* A loop-back whose "side" route is a single straight segment
       runs exactly on top of the forward line between the same two
       boxes (adjacent nodes on one row): invisible, and its + / x
       would sit on the forward line's. Skip it so the loop takes
       the below/above route and reads as a revision loop. */
    if (c.name === "side" && pts.length <= 2) continue;
    var score = minimalTurnCost(pts) + c.penalty;
    if (score < bestScore) {
      bestScore = score;
      best = { fromPort: c.fromPort, toPort: c.toPort, points: pts };
    }
  }
  if (best) return best;
  var pref = null;
  for (var j = 0; j < candidates.length; j++) if (candidates[j].name === preferred) pref = candidates[j];
  pref = pref || candidates[1];
  return { fromPort: pref.fromPort, toPort: pref.toPort, points: null };
}

// The ports for a decision branch edge, by geometry: the branch
// task above the diamond leaves the diamond's top port and enters
// the task's left port; the branch below leaves the bottom port
// and enters the left port. Null when the source is not a
// decision, or the branch task is level with the diamond.
function decisionBranchPorts(from, to, fromH, toH) {
  if (from.kind !== "gateway-if") return null;
  var fromMidY = from.y + fromH / 2;
  var toMidY = to.y + toH / 2;
  if (toMidY < fromMidY - 20) return { fromPort: "top", toPort: "left" };
  if (toMidY > fromMidY + 20) return { fromPort: "bottom", toPort: "left" };
  return null;
}

// Route one edge: a stored port pair is honored (a user-drawn
// connection); a stored exit port alone is honored on a forward
// edge; otherwise the router picks both by proximity. Falls back
// to a direct elbow when no obstacle-free path exists. Decision
// branch edges are the exception: their ports come from geometry.
// A loop-back ignores stored ports too: honoring the dragged ports
// would draw the loop as a stub retracing the forward line, so old
// saved loops re-route visibly without touching the stored record.
export function routeEdgePoints(from, to, fromPort, toPort, fromH, toH, nodes, heights, isLoopBack) {
  var loopBack = isLoopBack === true;
  var boxes = routeBoxes(nodes, heights);
  var points = null;
  var exit;
  var entry;
  var branch = decisionBranchPorts(from, to, fromH, toH);
  if (branch) {
    exit = branch.fromPort;
    entry = branch.toPort;
    points = routeForPorts(from, to, exit, entry, fromH, toH, boxes);
  } else if (fromPort !== undefined && toPort !== undefined && !loopBack) {
    exit = fromPort;
    entry = toPort;
    points = routeForPorts(from, to, exit, entry, fromH, toH, boxes);
  } else if (fromPort !== undefined && !loopBack) {
    exit = fromPort;
    entry = forwardEntryPort(from, to, fromH, toH);
    points = routeForPorts(from, to, exit, entry, fromH, toH, boxes);
  } else {
    var chosen = chooseEdgePorts(from, to, fromH, toH, nodes, heights, loopBack);
    exit = chosen.fromPort;
    entry = chosen.toPort;
    points = chosen.points;
  }
  if (!points) {
    points = fallbackElbow(from, to, exit, entry, fromH, toH);
  }
  return { points: points, mid: routeMidpoint(points), labelPoint: routePointAt(points, LABEL_OFFSET_PX), loopBack: loopBack };
}

// No-overlap lane separation: lines may cross and may run
// parallel, but they never share a collinear segment, so two
// lines never sit on top of each other for a stretch.
var LANE_GAP = 8;
var LANE_DELTAS = [8, -8, 16, -16, 24, -24, 32, -32];
var LANE_FAN_STUB = 20;

function laneSegmentLength(a, b) {
  return Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
}

function laneOverlap(a1, a2, b1, b2) {
  if (a1.y === a2.y && b1.y === b2.y && a1.y === b1.y) {
    return Math.min(Math.max(a1.x, a2.x), Math.max(b1.x, b2.x)) - Math.max(Math.min(a1.x, a2.x), Math.min(b1.x, b2.x));
  }
  if (a1.x === a2.x && b1.x === b2.x && a1.x === b1.x) {
    return Math.min(Math.max(a1.y, a2.y), Math.max(b1.y, b2.y)) - Math.max(Math.min(a1.y, a2.y), Math.min(b1.y, b2.y));
  }
  return 0;
}

function laneIsFanOverlap(routes, ai, aSeg, bi, bSeg, overlap) {
  if (overlap <= 0 || overlap > LANE_FAN_STUB) return false;
  var a = routes[ai];
  var b = routes[bi];
  var aPts = a.points;
  var bPts = b.points;
  if (aSeg === 0 && bSeg === 0 && a.fromId === b.fromId) {
    var p = aPts[0];
    return p.x === bPts[0].x && p.y === bPts[0].y;
  }
  if (aSeg === aPts.length - 2 && bSeg === bPts.length - 2 && a.toId === b.toId) {
    var p2 = aPts[aPts.length - 1];
    return p2.x === bPts[bPts.length - 1].x && p2.y === bPts[bPts.length - 1].y;
  }
  return false;
}

function laneFindOverlap(routes, skip) {
  for (var i = 0; i < routes.length; i++) {
    for (var j = i + 1; j < routes.length; j++) {
      var aPts = routes[i].points;
      var bPts = routes[j].points;
      for (var s = 1; s < aPts.length; s++) {
        for (var t = 1; t < bPts.length; t++) {
          var ov = laneOverlap(aPts[s - 1], aPts[s], bPts[t - 1], bPts[t]);
          if (ov > 0 && !laneIsFanOverlap(routes, i, s - 1, j, t - 1, ov)) {
            if (skip && skip[((i + ":" + (s - 1)) + ":" + j + ":" + (t - 1))]) continue;
            return { a: i, aSeg: s - 1, b: j, bSeg: t - 1, overlap: ov };
          }
        }
      }
    }
  }
  return null;
}

function lanePointsClear(points, boxes, fromId, toId) {
  for (var i = 1; i < points.length; i++) {
    for (var k = 0; k < boxes.length; k++) {
      var box = boxes[k];
      if (i === 1 && box.id === fromId) continue;
      if (i === points.length - 1 && box.id === toId) continue;
      if (routeSegmentHitsBox(points[i - 1], points[i], routeExpanded(box))) return false;
    }
  }
  return true;
}

function laneOverlapTotalsForEdge(routes, edgeIdx) {
  var out = {};
  var pts = routes[edgeIdx].points;
  for (var j = 0; j < routes.length; j++) {
    if (j === edgeIdx) continue;
    var q = routes[j].points;
    var total = 0;
    for (var s = 1; s < pts.length; s++) {
      for (var t = 1; t < q.length; t++) {
        var ov = laneOverlap(pts[s - 1], pts[s], q[t - 1], q[t]);
        if (ov > 0 && !laneIsFanOverlap(routes, edgeIdx, s - 1, j, t - 1, ov)) total += ov;
      }
    }
    if (total > 0) out[j] = total;
  }
  return out;
}

function laneTryShift(routes, edgeIdx, segIdx, otherIdx, otherSeg, delta, boxes) {
  var route = routes[edgeIdx];
  var pts = route.points;
  if (pts.length < 2 || segIdx < 0 || segIdx > pts.length - 2) return null;
  var a = pts[segIdx];
  var b = pts[segIdx + 1];
  var horizontal = a.y === b.y;
  if (!horizontal && a.x !== b.x) return null;
  var next;
  if (segIdx > 0 && segIdx < pts.length - 2) {
    next = pts.map(function (p) { return { x: p.x, y: p.y }; });
    if (horizontal) {
      next[segIdx].y += delta;
      next[segIdx + 1].y += delta;
    } else {
      next[segIdx].x += delta;
      next[segIdx + 1].x += delta;
    }
  } else if (segIdx === 0) {
    if (laneSegmentLength(a, b) <= LANE_FAN_STUB + 8) return null;
    if (pts.length === 2) {
      if (horizontal) {
        var sign = b.x > a.x ? 1 : -1;
        next = [
          { x: a.x, y: a.y },
          { x: a.x + sign * LANE_FAN_STUB, y: a.y },
          { x: a.x + sign * LANE_FAN_STUB, y: a.y + delta },
          { x: b.x - sign * LANE_FAN_STUB, y: a.y + delta },
          { x: b.x - sign * LANE_FAN_STUB, y: b.y },
          { x: b.x, y: b.y },
        ];
      } else {
        var sign2 = b.y > a.y ? 1 : -1;
        next = [
          { x: a.x, y: a.y },
          { x: a.x, y: a.y + sign2 * LANE_FAN_STUB },
          { x: a.x + delta, y: a.y + sign2 * LANE_FAN_STUB },
          { x: a.x + delta, y: b.y - sign2 * LANE_FAN_STUB },
          { x: b.x, y: b.y - sign2 * LANE_FAN_STUB },
          { x: b.x, y: b.y },
        ];
      }
    } else if (horizontal) {
      var sign3 = b.x > a.x ? 1 : -1;
      next = [
        { x: a.x, y: a.y },
        { x: a.x + sign3 * LANE_FAN_STUB, y: a.y },
        { x: a.x + sign3 * LANE_FAN_STUB, y: a.y + delta },
        { x: b.x, y: b.y + delta },
      ].concat(pts.slice(2).map(function (p) { return { x: p.x, y: p.y }; }));
    } else {
      var sign4 = b.y > a.y ? 1 : -1;
      next = [
        { x: a.x, y: a.y },
        { x: a.x, y: a.y + sign4 * LANE_FAN_STUB },
        { x: a.x + delta, y: a.y + sign4 * LANE_FAN_STUB },
        { x: a.x + delta, y: b.y },
      ].concat(pts.slice(2).map(function (p) { return { x: p.x, y: p.y }; }));
    }
  } else {
    var last = pts[pts.length - 1];
    var prev = pts[pts.length - 2];
    if (laneSegmentLength(prev, last) <= LANE_FAN_STUB + 8) return null;
    if (horizontal) {
      var sign5 = last.x > prev.x ? 1 : -1;
      next = pts.slice(0, pts.length - 2).map(function (p) { return { x: p.x, y: p.y }; }).concat([
        { x: prev.x, y: prev.y + delta },
        { x: last.x - sign5 * LANE_FAN_STUB, y: prev.y + delta },
        { x: last.x - sign5 * LANE_FAN_STUB, y: last.y },
        { x: last.x, y: last.y },
      ]);
    } else {
      var sign6 = last.y > prev.y ? 1 : -1;
      next = pts.slice(0, pts.length - 2).map(function (p) { return { x: p.x, y: p.y }; }).concat([
        { x: prev.x + delta, y: prev.y },
        { x: prev.x + delta, y: last.y - sign6 * LANE_FAN_STUB },
        { x: last.x, y: last.y - sign6 * LANE_FAN_STUB },
        { x: last.x, y: last.y },
      ]);
    }
  }
  for (var i = 0; i < next.length; i++) {
    if (next[i].x < 0 || next[i].x > STAGE_W || next[i].y < 0 || next[i].y > STAGE_H) return null;
  }
  for (var j = 1; j < next.length; j++) {
    if (laneSegmentLength(next[j - 1], next[j]) === 0) return null;
    if (next[j - 1].x !== next[j].x && next[j - 1].y !== next[j].y) return null;
  }
  if (!lanePointsClear(next, boxes, route.fromId, route.toId)) return null;
  var trial = routes.map(function (r, idx) { return idx === edgeIdx ? { id: r.id, fromId: r.fromId, toId: r.toId, points: next, loopBack: r.loopBack } : r; });
  var before = laneOverlapTotalsForEdge(routes, edgeIdx);
  var after = laneOverlapTotalsForEdge(trial, edgeIdx);
  if ((after[otherIdx] || 0) >= (before[otherIdx] || 0)) return null;
  for (var k in after) {
    if (Number(k) === otherIdx) continue;
    if (after[k] > (before[k] || 0)) return null;
  }
  return next;
}

function laneSeparate(routes, boxes) {
  var pts = routes.map(function (r) { return r.points.map(function (p) { return { x: p.x, y: p.y }; }); });
  var live = routes.map(function (r, i) { return { id: r.id, fromId: r.fromId, toId: r.toId, points: pts[i], loopBack: r.loopBack }; });
  for (var iter = 0; iter < 200; iter++) {
    var skipped = {};
    var progress = false;
    for (;;) {
      var ov = laneFindOverlap(live, skipped);
      if (!ov) break;
      var applied = false;
      var order = [ov.b, ov.a];
      for (var oi = 0; oi < order.length; oi++) {
        var ei = order[oi];
        var seg = ei === ov.b ? ov.bSeg : ov.aSeg;
        var other = ei === ov.b ? ov.a : ov.b;
        var otherSeg = ei === ov.b ? ov.aSeg : ov.bSeg;
        for (var di = 0; di < LANE_DELTAS.length; di++) {
          var next = laneTryShift(live, ei, seg, other, otherSeg, LANE_DELTAS[di], boxes);
          if (next) {
            live[ei].points = next;
            applied = true;
            break;
          }
        }
        if (applied) break;
      }
      if (applied) progress = true;
      else skipped[ov.a + ":" + ov.aSeg + ":" + ov.b + ":" + ov.bSeg] = true;
    }
    if (!progress) break;
  }
  return live.map(function (r) { return r.points; });
}

// Route a whole map at once, with no-overlap lane separation
// across edges. A single edge on its own comes back unchanged.
export function routeAllEdges(edges, nodes, heights) {
  var byId = {};
  for (var i = 0; i < nodes.length; i++) byId[nodes[i].id] = nodes[i];
  var height = function (n) { return heights[n.id] || 74; };
  var backEdges = backEdgeIds(edges);
  var singles = [];
  var routed = [];
  for (var j = 0; j < edges.length; j++) {
    var edge = edges[j];
    var from = byId[edge.from];
    var to = byId[edge.to];
    if (!from || !to) continue;
    var one = routeEdgePoints(from, to, edge.fromPort, edge.toPort, height(from), height(to), nodes, heights, !!backEdges[edge.id]);
    singles.push({ id: edge.id, fromId: edge.from, toId: edge.to, points: one.points, loopBack: one.loopBack });
    routed.push({ id: edge.id, points: one.points, mid: one.mid, labelPoint: one.labelPoint, loopBack: one.loopBack });
  }
  if (singles.length < 2) return routed;
  var boxes = routeBoxes(nodes, heights);
  var separated = laneSeparate(singles, boxes);
  return routed.map(function (r, idx) {
    return { id: r.id, points: separated[idx], mid: routeMidpoint(separated[idx]), labelPoint: routePointAt(separated[idx], LABEL_OFFSET_PX), loopBack: r.loopBack };
  });
}

// Y centre snap for a node drag: given the dragged node's top Y
// and its height, plus the other nodes' tops and heights, return
// the top Y that puts the dragged node's vertical centre exactly
// on another node's centre, or null when no centre is within the
// band (12px).
export function snapDragCenterY(ny, draggedH, others, bandPx) {
  bandPx = bandPx == null ? 12 : bandPx;
  var center = ny + draggedH / 2;
  for (var i = 0; i < others.length; i++) {
    var o = others[i];
    var otherCenter = o.y + o.h / 2;
    if (Math.abs(center - otherCenter) <= bandPx) return otherCenter - draggedH / 2;
  }
  return null;
}

// Drop-target resolution for a port drag: the nearest node to the
// release point, excluding the source, or null.
export function resolveDropTarget(p, nodes, heights, fromId, snapPx) {
  snapPx = snapPx == null ? 60 : snapPx;
  var best = null;
  var bestDist = Infinity;
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n.id === fromId) continue;
    var h = heights[n.id] || 74;
    var dx = p.x < n.x ? n.x - p.x : p.x > n.x + nodeWidth(n) ? p.x - (n.x + nodeWidth(n)) : 0;
    var dy = p.y < n.y ? n.y - p.y : p.y > n.y + h ? p.y - (n.y + h) : 0;
    var dist = Math.hypot(dx, dy);
    if (dist <= snapPx && dist < bestDist) {
      bestDist = dist;
      best = n.id;
    }
  }
  return best;
}

// Clamp a floating menu's top-left so it stays inside the
// viewport, 8px clear of every edge.
export function clampContextMenuPosition(sx, sy, menuW, menuH, vw, vh) {
  return {
    left: Math.max(8, Math.min(sx, Math.max(8, vw - menuW - 8))),
    top: Math.max(8, Math.min(sy, Math.max(8, vh - menuH - 8))),
  };
}
