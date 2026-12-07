/* Vector shapes inside the original PDF: find them, turn them into editable objects, remove the originals on save. */
(function () {
'use strict';
var PE = window.PE = window.PE || {};
var PL = window.PDFLib;
var V = PE.vec = {};

/* ---------- read page content ---------- */
function bytesToStr(u8) {
  var out = [], CH = 8192;
  for (var i = 0; i < u8.length; i += CH) out.push(String.fromCharCode.apply(null, u8.subarray(i, i + CH)));
  return out.join('');
}
V.contents = function (lib, idx) {
  var page = lib.getPage(idx), c = page.node.Contents();
  if (!c) return '';
  var list = c instanceof PL.PDFArray ? c.asArray().map(function (r) { return lib.context.lookup(r); }) : [c], parts = [];
  list.forEach(function (s) {
    if (!s) return;
    var u8 = s instanceof PL.PDFRawStream ? PL.decodePDFRawStream(s).decode() : s.getContents();
    parts.push(bytesToStr(u8));
  });
  return parts.join('\n');
};

/* ---------- tokenizer ---------- */
var DELIM = ' \t\r\n\f\0()<>[]{}/%';
function isDelim(ch) { return DELIM.indexOf(ch) >= 0; }
V.parse = function (str) {
  var ops = [], args = [], argStart = -1, i = 0, n = str.length;
  function skipString(j) { var d = 0; for (; j < n; j++) { var c = str[j]; if (c === '\\') { j++; continue; } if (c === '(') d++; else if (c === ')') { d--; if (d === 0) return j + 1; } } return n; }
  function skipArray(j) { var d = 0; for (; j < n; j++) { var c = str[j]; if (c === '(') { j = skipString(j) - 1; continue; } if (c === '[') d++; else if (c === ']') { d--; if (d === 0) return j + 1; } } return n; }
  function skipDict(j) { var d = 0; for (; j < n; j++) { var c = str[j]; if (c === '(') { j = skipString(j) - 1; continue; } if (c === '<' && str[j + 1] === '<') { d++; j++; } else if (c === '>' && str[j + 1] === '>') { d--; j++; if (d === 0) return j + 1; } } return n; }
  while (i < n) {
    var ch = str[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0') { i++; continue; }
    if (ch === '%') { while (i < n && str[i] !== '\n' && str[i] !== '\r') i++; continue; }
    if (argStart < 0) argStart = i;
    var s0 = i, tok;
    if (ch === '(') { i = skipString(i); args.push(str.slice(s0, i)); continue; }
    if (ch === '[') { i = skipArray(i); args.push(str.slice(s0, i)); continue; }
    if (ch === '<') {
      if (str[i + 1] === '<') i = skipDict(i); else { i = str.indexOf('>', i); i = i < 0 ? n : i + 1; }
      args.push(str.slice(s0, i)); continue;
    }
    if (ch === '/') { i++; while (i < n && !isDelim(str[i])) i++; args.push(str.slice(s0, i)); continue; }
    if (ch === ']' || ch === '>' || ch === ')' || ch === '{' || ch === '}') { i++; continue; }
    while (i < n && !isDelim(str[i])) i++;
    tok = str.slice(s0, i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) { args.push(tok); continue; }
    if (tok === 'BI') {
      var m = /\sID[\s]/.exec(str.slice(i, i + 4000000)); var idPos = m ? i + m.index + m[0].length : n;
      var re = /\sEI(?=[\s]|$)/g; re.lastIndex = idPos; var e = re.exec(str); i = e ? e.index + e[0].length : n;
      ops.push({ op: 'BI', args: [], start: argStart, end: i }); args = []; argStart = -1; continue;
    }
    if (tok === 'true' || tok === 'false' || tok === 'null') { args.push(tok); continue; }
    ops.push({ op: tok, args: args, start: argStart, end: i }); args = []; argStart = -1;
  }
  return ops;
};

/* ---------- shapes ---------- */
function mul(a, b) {
  return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
}
function tp(m, x, y) { return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };}
function hex2(v) { v = Math.max(0, Math.min(1, v)); var h = Math.round(v * 255).toString(16); return h.length < 2 ? '0' + h : h; }
function rgbHex(r, g, b) { return '#' + hex2(r) + hex2(g) + hex2(b); }
function colorFrom(a) {
  var v = a.map(parseFloat);
  if (v.some(isNaN)) return null;
  if (v.length === 1) return rgbHex(v[0], v[0], v[0]);
  if (v.length === 3) return rgbHex(v[0], v[1], v[2]);
  if (v.length === 4) return rgbHex((1 - v[0]) * (1 - v[3]), (1 - v[1]) * (1 - v[3]), (1 - v[2]) * (1 - v[3]));
  return null;
}
var PAINT = { S: [1, 0, 0], s: [1, 0, 1], f: [0, 1, 0], F: [0, 1, 0], 'f*': [0, 1, 0], B: [1, 1, 0], 'B*': [1, 1, 0], b: [1, 1, 1], 'b*': [1, 1, 1], n: [0, 0, 0] };

V.extract = function (ops) {
  var ctm = [1, 0, 0, 1, 0, 0], stack = [], stroke = '#000000', fill = '#000000', lw = 1;
  var groups = [], subs = null, sub = null, startIdx = -1, clip = false, curve = false;
  function begin(idx) { if (startIdx < 0) { startIdx = idx; subs = []; sub = null; clip = false; curve = false; } }
  function endPath(idx, op) {
    var pa = PAINT[op];
    if (subs) subs = subs.filter(function (s) { return s.pts.length >= 2; });
    if (startIdx >= 0 && subs && !clip && op !== 'n' && !curve && subs.length) {
      var sc = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) || 1;
      groups.push({
        s: startIdx, e: idx, subs: subs,
        stroke: pa[0] ? stroke : 'none', fill: pa[1] ? fill : 'none', lw: Math.max(0.1, lw * sc),
        closeAll: !!pa[2]
      });
    }
    startIdx = -1; subs = null; sub = null; clip = false; curve = false;
  }
  for (var i = 0; i < ops.length; i++) {
    var o = ops[i], a = o.args, op = o.op;
    switch (op) {
      case 'q': stack.push({ ctm: ctm.slice(), stroke: stroke, fill: fill, lw: lw }); break;
      case 'Q': if (stack.length) { var st = stack.pop(); ctm = st.ctm; stroke = st.stroke; fill = st.fill; lw = st.lw; } break;
      case 'cm': if (a.length === 6) ctm = mul(a.map(parseFloat), ctm); break;
      case 'w': lw = parseFloat(a[0]) || 0; break;
      case 'RG': case 'G': case 'K': stroke = colorFrom(a) || stroke; break;
      case 'rg': case 'g': case 'k': fill = colorFrom(a) || fill; break;
      case 'SC': case 'SCN': { if (a.every(function (x) { return /^[+-]?[\d.]+$/.test(x); })) stroke = colorFrom(a) || stroke; break; }
      case 'sc': case 'scn': { if (a.every(function (x) { return /^[+-]?[\d.]+$/.test(x); })) fill = colorFrom(a) || fill; break; }
      case 'm': begin(i); sub = { pts: [tp(ctm, +a[0], +a[1])], closed: false, rect: false }; subs.push(sub); break;
      case 'l': begin(i); if (sub) sub.pts.push(tp(ctm, +a[0], +a[1])); else curve = true; break;
      case 'c': case 'v': case 'y': begin(i); curve = true; break;
      case 'h': begin(i); if (sub) sub.closed = true; break;
      case 're': {
        begin(i); var x = +a[0], y = +a[1], w = +a[2], h = +a[3];
        sub = { pts: [tp(ctm, x, y), tp(ctm, x + w, y), tp(ctm, x + w, y + h), tp(ctm, x, y + h)], closed: true, rect: true }; subs.push(sub); break; }
      case 'W': case 'W*': if (startIdx >= 0) clip = true; break;
      default:
        if (PAINT[op]) endPath(i, op);
    }
  }
  groups.forEach(function (g) {
    g.subs.forEach(function (s) { if (g.closeAll) s.closed = true; });
    var xs = [], ys = [];
    g.subs.forEach(function (s) { s.pts.forEach(function (p) { xs.push(p.x); ys.push(p.y); }); });
    g.bbox = { x0: Math.min.apply(null, xs), y0: Math.min.apply(null, ys), x1: Math.max.apply(null, xs), y1: Math.max.apply(null, ys) };
    g.subs.forEach(function (s) {
      var p = s.pts;
      if (!s.rect && s.closed && p.length === 5 && Math.abs(p[0].x - p[4].x) < 1e-6 && Math.abs(p[0].y - p[4].y) < 1e-6) { p = s.pts = p.slice(0, 4); }
      var isRect = p.length === 4 && s.closed && ((Math.abs(p[0].y - p[1].y) < 1e-3 && Math.abs(p[1].x - p[2].x) < 1e-3 && Math.abs(p[2].y - p[3].y) < 1e-3 && Math.abs(p[3].x - p[0].x) < 1e-3) ||
        (Math.abs(p[0].x - p[1].x) < 1e-3 && Math.abs(p[1].y - p[2].y) < 1e-3 && Math.abs(p[2].x - p[3].x) < 1e-3 && Math.abs(p[3].y - p[0].y) < 1e-3));
      if (isRect) { s.rect = true; s.axis = true; } else s.axis = false;
    });
  });
  return groups;
};

/* ---------- hit test ---------- */
function segDist(p, a, b) {
  var dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy, t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
V.hit = function (groups, pt, tol, pageArea) {
  var best = null, bd = Infinity, ba = Infinity;
  groups.forEach(function (g) {
    var d = Infinity, area = (g.bbox.x1 - g.bbox.x0) * (g.bbox.y1 - g.bbox.y0);
    g.subs.forEach(function (s) {
      var p = s.pts;
      for (var i = 1; i < p.length; i++) d = Math.min(d, segDist(pt, p[i - 1], p[i]));
      if (s.closed && !s.rect) d = Math.min(d, segDist(pt, p[p.length - 1], p[0]));
      if (s.rect) d = Math.min(d, segDist(pt, p[3], p[0]));
      if (g.fill !== 'none' && s.axis && area < pageArea * 0.7) {
        var x0 = Math.min(p[0].x, p[2].x), x1 = Math.max(p[0].x, p[2].x), y0 = Math.min(p[0].y, p[2].y), y1 = Math.max(p[0].y, p[2].y);
        if (pt.x >= x0 && pt.x <= x1 && pt.y >= y0 && pt.y <= y1) d = Math.min(d, 0.5 * tol);
      }
    });
    if (d <= tol && (d < bd - 1e-6 || (Math.abs(d - bd) < 1e-6 && area < ba))) { best = g; bd = d; ba = area; }
  });
  return best;
};

/* ---------- convert to editable objects ---------- */
V.toObjs = function (g) {
  var out = [];
  g.subs.forEach(function (s) {
    var p = s.pts, stroke = g.stroke, sw = g.lw;
    if (s.axis) {
      var x0 = Math.min(p[0].x, p[2].x), y0 = Math.min(p[0].y, p[2].y);
      out.push({ t: 'rect', r: { x: x0, y: y0, w: Math.abs(p[2].x - p[0].x), h: Math.abs(p[2].y - p[0].y) }, stroke: stroke, fill: g.fill, sw: sw });
    } else if (p.length === 2 && !s.closed) {
      out.push({ t: 'line', a: { x: p[0].x, y: p[0].y }, b: { x: p[1].x, y: p[1].y }, stroke: stroke === 'none' ? g.fill : stroke, sw: sw });
    } else {
      var pts = p.map(function (q) { return { x: q.x, y: q.y }; });
      if (s.closed) pts.push({ x: p[0].x, y: p[0].y });
      out.push({ t: 'ink', pts: pts, stroke: stroke === 'none' ? g.fill : stroke, sw: sw });
    }
  });
  return out;
};
V.masks = function (g) {
  return g.subs.map(function (s) { return { pts: s.pts.map(function (q) { return { x: q.x, y: q.y }; }), closed: s.closed, lw: g.lw, filled: g.fill !== 'none' }; });
};

/* ---------- remove ranges from a content string ---------- */
V.cut = function (str, ops, ranges) {
  var cuts = ranges.map(function (r) { return [ops[r.s].start, ops[r.e].end]; }).sort(function (a, b) { return a[0] - b[0]; });
  var out = [], pos = 0;
  cuts.forEach(function (c) { if (c[0] >= pos) { out.push(str.slice(pos, c[0])); out.push('\n'); pos = c[1]; } });
  out.push(str.slice(pos));
  return out.join('');
};
V.strToBytes = function (s) { var u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };

/* apply removals to a copied page (before drawing anything else) */
V.removeFrom = function (outDoc, pg, lib, idx, ranges) {
  var str = V.contents(lib, idx), ops = V.parse(str);
  var ok = ranges.filter(function (r) { return ops[r.s] && ops[r.e]; });
  if (!ok.length) return;
  var bytes = V.strToBytes(V.cut(str, ops, ok));
  pg.node.set(PL.PDFName.of('Contents'), outDoc.context.register(outDoc.context.flateStream(bytes)));
};
})();
