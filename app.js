/* PDF Editor: UI, page model, annotation tools. */
(function () {
'use strict';
var PE = window.PE, PL = window.PDFLib, pdfjsLib = window['pdfjs-dist/build/pdf'];
pdfjsLib.GlobalWorkerOptions.workerSrc = window.PDF_WORKER_SRC || 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
var $ = function (id) { return document.getElementById(id); };
var NS = 'http://www.w3.org/2000/svg';

var S = {
  srcs: {}, pages: [], hist: [], tool: 'tedit', zoom: 1, sel: null, name: 'Sample document',
  uid: 1, sid: 1, oid: 1, stage: [], pendingImg: null, io: null, tab: 'edit',
  style: { stroke: '#d32f2f', fill: '#fff59d', nofill: true, hl: '#ffeb3b', sw: 2, tcolor: '#000000', tfamily: 'helv', tbold: false, titalic: false, tul: false }
};
var dl = null;

/* ---------- small utilities ---------- */
function toast(msg, ms) { var t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('show'); }, ms || 2800); }
function busy(msg) { $('busy-msg').textContent = msg || 'Working…'; $('busy').hidden = false; }
function unbusy() { $('busy').hidden = true; }
function nextId() { return 'o' + (S.oid++); }
function svgEl(tag, attrs, parent) {
  var e = document.createElementNS(NS, tag);
  for (var k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function baseName() { return String(S.name || 'document').replace(/\.pdf$/i, '').replace(/[^A-Za-z0-9 ._-]/g, '').trim() || 'document'; }
function u8ToBase64(u8) {
  var out = [], CH = 0x8000;
  for (var i = 0; i < u8.length; i += CH) out.push(String.fromCharCode.apply(null, u8.subarray(i, i + CH)));
  return btoa(out.join(''));
}
function isNative() { var C = window.Capacitor; return !!(C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.Filesystem); }
async function shareFile(name, data) {
  var C = window.Capacitor, u8 = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  var r = await C.Plugins.Filesystem.writeFile({ path: name.replace(/[^A-Za-z0-9 ._-]/g, '_'), data: u8ToBase64(u8), directory: 'CACHE' });
  if (C.Plugins.Share) await C.Plugins.Share.share({ title: name, dialogTitle: 'Share or send', url: r.uri });
}
async function saveFile(name, data) {
  if (dl) { await dl.save({ filename: name, data: data }); return; }
  if (isNative()) {
    var C = window.Capacitor, u8 = typeof data === 'string' ? new TextEncoder().encode(data) : data, safe = name.replace(/[^A-Za-z0-9 ._-]/g, '_');
    try {
      await C.Plugins.Filesystem.writeFile({ path: 'PDF Editor/' + safe, data: u8ToBase64(u8), directory: 'DOCUMENTS', recursive: true });
      return { saved: 'Documents/PDF Editor/' + safe };
    } catch (e) { console.warn('Direct save failed, sharing instead', e); }
    await shareFile(name, u8);
    return;
  }
  var blob = new Blob([data]), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
async function doSave(name, data) {
  try { var r = await saveFile(name, data); toast(r && r.saved ? 'Saved in ' + r.saved : 'Saved ' + name, r && r.saved ? 6000 : 2800); }
  catch (err) {
    if ((err && err.code === 'declined') || /cancel/i.test((err && err.message) || '')) toast('Save cancelled.');
    else if (err && err.code === 'host_unavailable') toast('This app cannot save files here. Open it in a browser or on a computer.', 5000);
    else { console.error(err); toast('Could not save: ' + ((err && err.message) || 'unknown error'), 4500); }
  }
}
function confirmSheet(msg, ok) {
  return new Promise(function (res) {
    $('sc-msg').textContent = msg; $('sc-ok').textContent = ok || 'Continue'; $('sheet-confirm').hidden = false;
    function done(v) { $('sheet-confirm').hidden = true; $('sc-ok').onclick = $('sc-cancel').onclick = null; res(v); }
    $('sc-ok').onclick = function () { done(true); }; $('sc-cancel').onclick = function () { done(false); };
  });
}
async function okToReplace() { return !S.hist.length || await confirmSheet('This replaces the current document. Unsaved edits will be lost.', 'Replace'); }

/* ---------- history ---------- */
function snapshot() { return S.pages.map(function (p) { return Object.assign({}, p, { objs: p.objs.slice() }); }); }
function pushHist() { S.hist.push(snapshot()); if (S.hist.length > 80) S.hist.shift(); $('undo').disabled = false; }
$('undo').onclick = function () {
  if (!S.hist.length) return;
  S.pages = S.hist.pop(); S.sel = null; $('undo').disabled = !S.hist.length;
  rebuildStage(); if (S.tab === 'pages') renderThumbs(); updateSelUi();
};

/* ---------- loading ---------- */
async function addSource(bytes, name) {
  var id = 's' + (S.sid++), doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  var src = S.srcs[id] = { id: id, name: name, bytes: bytes, doc: doc, cache: {}, text: {} }, arr = [];
  for (var i = 0; i < doc.numPages; i++) {
    var page = await doc.getPage(i + 1); src.cache[i] = page;
    arr.push({ uid: S.uid++, src: id, idx: i, rot: 0, view: page.view.slice(), base: page.rotate || 0, objs: [], removed: [], sel: false });
  }
  return arr;
}
async function openDocument(bytes, name) {
  busy('Opening…');
  try {
    S.srcs = {}; S.pages = await addSource(bytes, name); S.name = name; S.hist = []; S.sel = null;
    $('undo').disabled = true; $('fname').textContent = name; closeSheets(); rebuildStage();
    if (S.tab === 'pages') renderThumbs();
  } catch (err) { console.error(err); toast('Could not open this PDF. If it has a password, remove it first.', 4500); }
  finally { unbusy(); }
}
function blankPage(w, h) { return { uid: S.uid++, src: null, idx: 0, rot: 0, view: [0, 0, w, h], base: 0, blank: { w: w, h: h }, objs: [], removed: [], sel: false }; }
function newDocument(paper, orient, n) {
  var pp = PE.PAPER[paper] || PE.PAPER.A4, w = pp[0], h = pp[1];
  if (orient === 'landscape') { var t = w; w = h; h = t; }
  S.srcs = {}; S.pages = []; for (var i = 0; i < n; i++) S.pages.push(blankPage(w, h));
  S.name = 'New document'; S.hist = []; S.sel = null; $('undo').disabled = true; $('fname').textContent = S.name;
  rebuildStage();
}

/* ---------- viewport / geometry ---------- */
function makeVP(p, scale) {
  var rot = ((p.base || 0) + (p.rot || 0)) % 360, v = p.view, x0 = v[0], y0 = v[1], x1 = v[2], y1 = v[3];
  var w = x1 - x0, h = y1 - y0, odd = rot % 180 !== 0;
  var vp = { scale: scale, rotation: rot, width: (odd ? h : w) * scale, height: (odd ? w : h) * scale };
  vp.convertToViewportPoint = function (x, y) {
    if (rot === 90) return [(y - y0) * scale, (x - x0) * scale];
    if (rot === 180) return [(x1 - x) * scale, (y - y0) * scale];
    if (rot === 270) return [(y1 - y) * scale, (x1 - x) * scale];
    return [(x - x0) * scale, (y1 - y) * scale];
  };
  vp.convertToPdfPoint = function (X, Y) {
    if (rot === 90) return [Y / scale + x0, X / scale + y0];
    if (rot === 180) return [x1 - X / scale, Y / scale + y0];
    if (rot === 270) return [x1 - Y / scale, y1 - X / scale];
    return [X / scale + x0, y1 - Y / scale];
  };
  vp.convertToViewportRectangle = function (r) { var a = vp.convertToViewportPoint(r[0], r[1]), b = vp.convertToViewportPoint(r[2], r[3]); return [a[0], a[1], b[0], b[1]]; };
  return vp;
}
function pdfjsVP(p, page, scale) { return page.getViewport({ scale: scale, rotation: ((p.base || 0) + (p.rot || 0)) % 360 }); }
function V(vp, x, y) { var q = vp.convertToViewportPoint(x, y); return { x: q[0], y: q[1] }; }
function VR(vp, r) {
  var q = vp.convertToViewportRectangle([r.x, r.y, r.x + r.w, r.y + r.h]);
  return { x: Math.min(q[0], q[2]), y: Math.min(q[1], q[3]), w: Math.abs(q[2] - q[0]), h: Math.abs(q[3] - q[1]) };
}
function pdfRectFromView(vp, x0, y0, x1, y1) {
  var a = vp.convertToPdfPoint(x0, y0), b = vp.convertToPdfPoint(x1, y1);
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}
function stageWidth() {
  var base = $('pv').checked ? 360 : Math.max(280, Math.min(820, document.documentElement.clientWidth - 20));
  return base * S.zoom;
}

/* ---------- stage ---------- */
function rebuildStage() {
  var stage = $('stage'); stage.textContent = '';
  if (S.io) S.io.disconnect();
  S.stage = [];
  if (!S.pages.length) { showWelcome(); return; }
  S.io = new IntersectionObserver(function (es) {
    es.forEach(function (en) { if (en.isIntersecting) { var P = S.stage[+en.target.dataset.i]; if (P) renderCanvas(P); } });
  }, { rootMargin: '700px 0px' });
  var w = stageWidth();
  S.pages.forEach(function (p, i) {
    var v1 = makeVP(p, 1), s = w / v1.width, vp = makeVP(p, s);
    var wrap = document.createElement('div'); wrap.className = 'page'; wrap.dataset.i = i;
    wrap.style.width = vp.width + 'px'; wrap.style.height = vp.height + 'px';
    var canvas = document.createElement('canvas');
    var svg = svgEl('svg', { 'class': 'ov', viewBox: '0 0 ' + vp.width + ' ' + vp.height, preserveAspectRatio: 'none' });
    var num = document.createElement('div'); num.className = 'pnum'; num.textContent = (i + 1) + ' / ' + S.pages.length;
    wrap.appendChild(canvas); wrap.appendChild(svg); wrap.appendChild(num); stage.appendChild(wrap);
    var P = { p: p, s: s, vp: vp, w: vp.width, h: vp.height, wrap: wrap, canvas: canvas, svg: svg, rendered: false, items: null };
    S.stage.push(P); attachEvents(P); drawOverlay(P); S.io.observe(wrap);
  });
  $('z-val').textContent = Math.round(S.zoom * 100) + '%';
}
function pageP(uid) { return S.stage.filter(function (P) { return P.p.uid === uid; })[0]; }
function redrawPage(uid) { var P = pageP(uid); if (P) drawOverlay(P); }
function redrawAll() { S.stage.forEach(drawOverlay); }

async function renderCanvas(P) {
  if (P.rendered) return; P.rendered = true;
  if (P.p.blank) { P.canvas.width = 2; P.canvas.height = 2; P.canvas.getContext('2d').fillStyle = '#fff'; P.canvas.getContext('2d').fillRect(0, 0, 2, 2); return; }
  try {
    var page = S.srcs[P.p.src].cache[P.p.idx], dpr = Math.min(window.devicePixelRatio || 1, 2), rv = pdfjsVP(P.p, page, P.s * dpr);
    P.canvas.width = Math.floor(rv.width); P.canvas.height = Math.floor(rv.height);
    await page.render({ canvasContext: P.canvas.getContext('2d'), canvas: P.canvas, viewport: rv }).promise;
    await ensureItems(P);
    if (S.tool === 'vec') await ensureVec(P);
    if (S.tool === 'tedit' || S.tool === 'vec') drawOverlay(P);
  } catch (err) { console.error(err); P.rendered = false; }
}
async function ensureItems(P) {
  if (P.items) return P.items;
  if (P.p.blank) { P.items = []; return P.items; }
  var src = S.srcs[P.p.src], c = src.text[P.p.idx];
  if (!c) {
    var page = src.cache[P.p.idx], tc = await page.getTextContent();
    c = [];
    tc.items.forEach(function (it, k) {
      if (!it.str || !it.str.trim()) return;
      var t = it.transform, st = tc.styles[it.fontName] || {}, ff = String(st.fontFamily || '').toLowerCase();
      var family = /mono|courier/.test(ff) ? 'courier' : (/serif/.test(ff) && !/sans/.test(ff) ? 'times' : 'helv'), bold = false, italic = false;
      try {
        var f = page.commonObjs.get(it.fontName), nm = (f && f.name) || '';
        bold = /bold|black|heavy|semibold/i.test(nm); italic = /italic|oblique/i.test(nm);
        if (/courier|mono/i.test(nm)) family = 'courier';
        else if (/times|serif|georgia|garamond|palatino|roman/i.test(nm) && !/sans/i.test(nm)) family = 'times';
      } catch (e) { /* font not resolved yet */ }
      if (PE.hasTamil(it.str)) family = 'tamil';
      c.push({ key: P.p.idx + ':' + k, s: it.str, x: t[4], y: t[5], w: it.width, size: Math.hypot(t[2], t[3]) || 10, ang: Math.atan2(t[1], t[0]) * 180 / Math.PI, family: family, bold: bold, italic: italic });
    });
    src.text[P.p.idx] = c;
  }
  P.items = c; return c;
}

async function ensureVec(P) {
  if (P.vecGroups !== undefined) return P.vecGroups;
  if (P.p.blank) { P.vecGroups = []; return P.vecGroups; }
  var src = S.srcs[P.p.src]; if (!src.vec) src.vec = {};
  if (!(P.p.idx in src.vec)) {
    try {
      if (!src.lib) src.lib = await PL.PDFDocument.load(src.bytes, { ignoreEncryption: true, updateMetadata: false });
      src.vec[P.p.idx] = PE.vec.extract(PE.vec.parse(PE.vec.contents(src.lib, P.p.idx)));
    } catch (e) { console.warn('shape scan failed', e); src.vec[P.p.idx] = null; }
  }
  P.vecGroups = src.vec[P.p.idx]; return P.vecGroups;
}
function convertGroup(P, g) {
  pushHist(); var p = P.p;
  p.removed = (p.removed || []).concat([{ s: g.s, e: g.e, masks: PE.vec.masks(g) }]);
  var objs = PE.vec.toObjs(g).map(function (o) { return Object.assign({ id: nextId() }, o); });
  p.objs = p.objs.concat(objs);
  setTool('select'); selectObj(p.uid, objs[0].id);
  toast('Now editable. Drag it to move. Drag the blue handle to resize.', 4200);
}

/* ---------- overlay drawing ---------- */
var FAM = { helv: 'Helvetica, Arial, sans-serif', times: '"Times New Roman", Times, serif', courier: '"Courier New", Courier, monospace', tamil: '"Noto Sans Tamil", "Nirmala UI", sans-serif' };
var mctx = document.createElement('canvas').getContext('2d');
function measureCss(str, size, o) {
  mctx.font = (o.italic ? 'italic ' : '') + (o.bold ? 'bold ' : '') + size + 'px ' + FAM[o.family || 'helv'];
  return mctx.measureText(str).width;
}
function relRot(P, ang) { return ((P.vp.rotation - (ang || 0)) % 360 + 360) % 360; }
function imgViewRect(P, o) {
  var c = V(P.vp, o.cx, o.cy), rel = relRot(P, o.ang), odd = rel % 180 !== 0;
  var vw = (odd ? o.h : o.w) * P.s, vh = (odd ? o.w : o.h) * P.s;
  return { x: c.x - vw / 2, y: c.y - vh / 2, w: vw, h: vh };
}
function viewRectOf(P, o) {
  if (o.t === 'img') return imgViewRect(P, o);
  if (o.r) return VR(P.vp, o.r);
  return null;
}
var RESIZABLE = { rect: 1, ell: 1, img: 1, erase: 1, hl: 1 };

function drawOverlay(P) {
  var svg = P.svg, vp = P.vp, s = P.s;
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  (P.p.removed || []).forEach(function (r) {
    r.masks.forEach(function (m) {
      var pts = m.pts.map(function (q) { var v = V(vp, q.x, q.y); return v.x + ',' + v.y; }).join(' ');
      svgEl(m.closed ? 'polygon' : 'polyline', { points: pts, fill: m.filled ? '#fff' : 'none', stroke: '#fff', 'stroke-width': m.lw * s + 3, 'stroke-linejoin': 'round', 'stroke-linecap': 'butt' }, svg);
    });
  });
  if (S.tool === 'vec' && P.vecGroups && S.tab === 'edit') {
    P.vecGroups.filter(function (g) { return !(P.p.removed || []).some(function (r) { return r.s === g.s; }); }).forEach(function (g) {
      g.subs.forEach(function (sb) {
        var pts = sb.pts.map(function (q) { var v = V(vp, q.x, q.y); return v.x + ',' + v.y; }).join(' ');
        svgEl(sb.closed ? 'polygon' : 'polyline', { points: pts, style: 'fill:none;stroke:rgba(15,139,141,.6);stroke-width:5;stroke-linejoin:round' }, svg);
      });
    });
  }
  if (S.tool === 'tedit' && P.items && S.tab === 'edit') {
    P.items.forEach(function (it) {
      var r = VR(vp, PE.itemBox(it.x, it.y, it.w, it.size, it.ang));
      svgEl('rect', { 'class': 'tedit-hint', x: r.x, y: r.y, width: r.w, height: r.h, rx: 2 }, svg);
    });
  }
  P.p.objs.forEach(function (o) {
    var g = svgEl('g', { 'data-id': o.id }, svg);
    drawObj(g, P, o);
  });
  if (S.sel && S.sel.uid === P.p.uid) drawSelection(P);
}
function textNode(parent, P, o, str, x, y, rotAng) {
  var s = P.s, p0 = V(P.vp, x, y), rel = relRot(P, rotAng);
  var t = svgEl('text', {
    x: p0.x, y: p0.y, fill: o.color, 'font-size': o.size * s, 'font-family': FAM[o.family || 'helv'],
    'font-weight': o.bold ? 700 : 400, 'font-style': o.italic ? 'italic' : 'normal',
    'text-decoration': o.ul ? 'underline' : 'none', style: 'white-space:pre', 'xml:space': 'preserve'
  }, parent);
  if (rel) t.setAttribute('transform', 'rotate(' + rel + ' ' + p0.x + ' ' + p0.y + ')');
  String(str).split('\n').forEach(function (ln, i) {
    var ts = svgEl('tspan', { x: p0.x }, t); if (i) ts.setAttribute('dy', o.size * s * PE.LH); ts.textContent = ln || ' ';
  });
  return t;
}
function addHit(g, node) {
  try { var b = node.getBBox(); if (b.width && b.height) g.insertBefore(svgEl('rect', { 'class': 'hitbox', x: b.x, y: b.y, width: b.width, height: b.height, transform: node.getAttribute('transform') || null }), g.firstChild); } catch (e) { /* hidden */ }
}
function drawObj(g, P, o) {
  var vp = P.vp, s = P.s, r;
  switch (o.t) {
    case 'hl': r = VR(vp, o.r); svgEl('rect', { x: r.x, y: r.y, width: r.w, height: r.h, fill: o.color, 'fill-opacity': 0.45, style: 'mix-blend-mode:multiply' }, g); break;
    case 'erase': r = VR(vp, o.r); svgEl('rect', { x: r.x, y: r.y, width: r.w, height: r.h, fill: '#fff' }, g); break;
    case 'rect': case 'ell':
      r = VR(vp, o.r);
      var common = { stroke: o.stroke === 'none' ? 'none' : o.stroke, 'stroke-width': o.sw * s, fill: o.fill && o.fill !== 'none' ? o.fill : 'none' };
      if (o.t === 'rect') { common.x = r.x; common.y = r.y; common.width = r.w; common.height = r.h; svgEl('rect', common, g); }
      else { common.cx = r.x + r.w / 2; common.cy = r.y + r.h / 2; common.rx = r.w / 2; common.ry = r.h / 2; svgEl('ellipse', common, g); }
      if (!common.fill || common.fill === 'none') { /* make interior clickable in select mode */ svgEl('rect', { 'class': 'hitbox', x: r.x, y: r.y, width: r.w, height: r.h, style: 'fill:transparent' }, g); }
      break;
    case 'line': case 'arrow': {
      var a = V(vp, o.a.x, o.a.y), b = V(vp, o.b.x, o.b.y);
      svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: o.stroke, 'stroke-width': o.sw * s, 'stroke-linecap': 'round' }, g);
      svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: 'transparent', 'stroke-width': Math.max(14, o.sw * s + 10) }, g);
      if (o.t === 'arrow') {
        var ang = Math.atan2(b.y - a.y, b.x - a.x), L = Math.max(9, o.sw * 4.5) * s;
        [0.45, -0.45].forEach(function (d) {
          svgEl('line', { x1: b.x, y1: b.y, x2: b.x - L * Math.cos(ang - d), y2: b.y - L * Math.sin(ang - d), stroke: o.stroke, 'stroke-width': o.sw * s, 'stroke-linecap': 'round' }, g);
        });
      }
      break; }
    case 'ink': {
      var pts = o.pts.map(function (q) { var v = V(vp, q.x, q.y); return v.x + ',' + v.y; }).join(' ');
      svgEl('polyline', { points: pts, fill: 'none', stroke: o.stroke, 'stroke-width': o.sw * s, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, g);
      svgEl('polyline', { points: pts, fill: 'none', stroke: 'transparent', 'stroke-width': Math.max(14, o.sw * s + 10) }, g);
      break; }
    case 'text': { var t = textNode(g, P, o, o.str, o.x, o.y, o.ang); addHit(g, t); break; }
    case 'tedit': {
      var bs = Math.max(o.size, o.osize || 0), bx = VR(vp, PE.itemBox(o.x, o.y, Math.max(o.w, o.nw || 0) + 1, bs, o.ang));
      svgEl('rect', { x: bx.x - 1, y: bx.y - 0.5, width: bx.w + 2, height: bx.h + 1, fill: '#fff' }, g);
      textNode(g, P, o, o.str, o.x, o.y, o.ang);
      break; }
    case 'note': {
      r = VR(vp, o.r);
      svgEl('rect', { x: r.x, y: r.y, width: r.w, height: r.h, fill: o.color || '#ffd54f', stroke: '#8a6500', 'stroke-width': 1, rx: 2 }, g);
      [0.3, 0.5, 0.7].forEach(function (f) { svgEl('line', { x1: r.x + r.w * 0.18, y1: r.y + r.h * f, x2: r.x + r.w * 0.82, y2: r.y + r.h * f, stroke: '#735400', 'stroke-width': 1 }, g); });
      break; }
    case 'img': {
      var c = V(vp, o.cx, o.cy), rel = relRot(P, o.ang);
      var im = svgEl('image', { x: c.x - o.w * s / 2, y: c.y - o.h * s / 2, width: o.w * s, height: o.h * s, preserveAspectRatio: 'none' }, g);
      im.setAttributeNS('http://www.w3.org/1999/xlink', 'href', o.url); im.setAttribute('href', o.url);
      if (rel) im.setAttribute('transform', 'rotate(' + rel + ' ' + c.x + ' ' + c.y + ')');
      break; }
  }
}
function drawSelection(P) {
  var o = findObj(P.p, S.sel.id); if (!o) return;
  var g = P.svg.querySelector('[data-id="' + o.id + '"]'); if (!g) return;
  try {
    var b = g.getBBox(), pad = 3;
    svgEl('rect', { 'class': 'sel-box', x: b.x - pad, y: b.y - pad, width: b.width + 2 * pad, height: b.height + 2 * pad, transform: o.t === 'text' || o.t === 'tedit' ? g.querySelector('text').getAttribute('transform') : null, style: 'pointer-events:none' }, g);
  } catch (e) { /* hidden tab */ }
  if (o.t === 'line' || o.t === 'arrow') {
    [['a', o.a], ['b', o.b]].forEach(function (e) {
      var v = V(P.vp, e[1].x, e[1].y);
      svgEl('circle', { 'data-handle': e[0], cx: v.x, cy: v.y, r: 9, fill: '#0f8b8d', stroke: '#fff', 'stroke-width': 1.5 }, P.svg);
    });
  }
  if (RESIZABLE[o.t]) {
    var vr = viewRectOf(P, o);
    if (vr) { var hs = 16; svgEl('rect', { 'data-handle': '1', x: vr.x + vr.w - hs / 2, y: vr.y + vr.h - hs / 2, width: hs, height: hs, rx: 3, fill: '#0f8b8d', stroke: '#fff', 'stroke-width': 1.5 }, P.svg); }
  }
}
function findObj(p, id) { return p.objs.filter(function (o) { return o.id === id; })[0]; }
function pageByUid(uid) { return S.pages.filter(function (p) { return p.uid === uid; })[0]; }

function setObjs(p, fn) { p.objs = fn(p.objs.slice()); }
function addObjs(P, list) {
  pushHist();
  P.p.objs = P.p.objs.concat(list);
  drawOverlay(P);
}
function replaceObj(p, o) { p.objs = p.objs.map(function (x) { return x.id === o.id ? o : x; }); }

/* ---------- pointer / tap handling ---------- */
var DRAG = { hl: 1, ul: 1, st: 1, rect: 1, ell: 1, line: 1, arrow: 1, ink: 1, img: 1, replace: 1, erase: 1 };
var TAP = { tedit: 1, text: 1, note: 1, vec: 1 };
function evPt(P, ev) {
  var b = P.svg.getBoundingClientRect(), cx = (ev.clientX - b.left) * (P.w / b.width), cy = (ev.clientY - b.top) * (P.h / b.height);
  var q = P.vp.convertToPdfPoint(cx, cy);
  return { cx: cx, cy: cy, x: q[0], y: q[1] };
}
function attachEvents(P) {
  var svg = P.svg;
  svg.addEventListener('pointerdown', function (ev) { onDown(P, ev); });
  svg.addEventListener('pointermove', function (ev) { onMove(P, ev); });
  svg.addEventListener('pointerup', function (ev) { onUp(P, ev); });
  svg.addEventListener('pointercancel', function () { cancelDrag(P); });
  svg.addEventListener('click', function (ev) { onTap(P, ev); });
}
function cancelDrag(P) { if (S.drag) { removeTmp(S.drag.P); } S.drag = null; S.move = null; }
function removeTmp(P) { var t = P.svg.querySelectorAll('.tmp'); for (var i = 0; i < t.length; i++) t[i].remove(); }

function onDown(P, ev) {
  if (ev.button > 0) return;
  if (S.tool === 'select') {
    var h = ev.target.closest && ev.target.closest('[data-handle]');
    if (h && S.sel && S.sel.uid === P.p.uid) {
      var ob = findObj(P.p, S.sel.id), hv = h.getAttribute('data-handle');
      S.move = (hv === 'a' || hv === 'b') ? { P: P, mode: 'end', which: hv, o0: ob, moved: false } : { P: P, mode: 'resize', o0: ob, vr0: viewRectOf(P, ob), moved: false };
      P.svg.setPointerCapture(ev.pointerId); ev.preventDefault(); return;
    }
    var g = ev.target.closest && ev.target.closest('[data-id]');
    if (g) {
      var o = findObj(P.p, g.getAttribute('data-id'));
      if (o) {
        selectObj(P.p.uid, o.id);
        S.move = { P: P, mode: 'move', o0: o, start: evPt(P, ev), moved: false, cx0: ev.clientX, cy0: ev.clientY };
        P.svg.setPointerCapture(ev.pointerId); ev.preventDefault();
      }
    } else if (S.sel) selectObj(null);
    return;
  }
  if (!DRAG[S.tool]) return;
  if (S.tool === 'img' && !S.pendingImg) { toast('Choose an image first.'); $('addimg').click(); return; }
  ev.preventDefault(); P.svg.setPointerCapture(ev.pointerId);
  var pt = evPt(P, ev);
  S.drag = { P: P, a: pt, b: pt, pts: [pt], el: null };
}
function onMove(P, ev) {
  if (S.move && S.move.P === P) {
    var m = S.move, pt = evPt(P, ev);
    if (m.mode === 'move') {
      if (!m.moved) { if (Math.hypot(ev.clientX - m.cx0, ev.clientY - m.cy0) < 4) return; m.moved = true; pushHist(); }
      var n = translateObj(m.o0, pt.x - m.start.x, pt.y - m.start.y);
      replaceObj(P.p, n); drawOverlay(P);
    } else if (m.mode === 'end') {
      if (!m.moved) { m.moved = true; pushHist(); }
      var ne = Object.assign({}, m.o0); ne[m.which] = { x: pt.x, y: pt.y };
      replaceObj(P.p, ne); drawOverlay(P);
    } else {
      if (!m.moved) { m.moved = true; pushHist(); }
      var vr = m.vr0, nw = Math.max(10, pt.cx - vr.x), nh = Math.max(10, pt.cy - vr.y), n2;
      if (m.o0.t === 'img') {
        var rel = relRot(P, m.o0.ang), odd = rel % 180 !== 0, c = P.vp.convertToPdfPoint(vr.x + nw / 2, vr.y + nh / 2);
        n2 = Object.assign({}, m.o0, { cx: c[0], cy: c[1], w: (odd ? nh : nw) / P.s, h: (odd ? nw : nh) / P.s });
      } else n2 = Object.assign({}, m.o0, { r: pdfRectFromView(P.vp, vr.x, vr.y, vr.x + nw, vr.y + nh) });
      replaceObj(P.p, n2); drawOverlay(P);
    }
    return;
  }
  var d = S.drag; if (!d || d.P !== P) return;
  var q = evPt(P, ev); d.b = q;
  removeTmp(P);
  var t = S.tool;
  if (t === 'ink') {
    var last = d.pts[d.pts.length - 1];
    if (Math.hypot(q.cx - last.cx, q.cy - last.cy) > 1.5) d.pts.push(q);
    svgEl('polyline', { 'class': 'tmp', points: d.pts.map(function (z) { return z.cx + ',' + z.cy; }).join(' '), fill: 'none', stroke: S.style.stroke, 'stroke-width': S.style.sw * P.s, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: 'fill:none' }, P.svg);
  } else if (t === 'line' || t === 'arrow') {
    svgEl('line', { 'class': 'tmp', x1: d.a.cx, y1: d.a.cy, x2: q.cx, y2: q.cy, stroke: S.style.stroke, 'stroke-width': Math.max(1.5, S.style.sw * P.s), style: 'fill:none;stroke-dasharray:none' }, P.svg);
  } else {
    svgEl('rect', { 'class': 'tmp', x: Math.min(d.a.cx, q.cx), y: Math.min(d.a.cy, q.cy), width: Math.abs(q.cx - d.a.cx), height: Math.abs(q.cy - d.a.cy) }, P.svg);
  }
}
async function onUp(P, ev) {
  if (S.move && S.move.P === P) { S.move = null; updateSelUi(); return; }
  var d = S.drag; if (!d || d.P !== P) return;
  S.drag = null; removeTmp(P);
  var q = evPt(P, ev), a = d.a, t = S.tool, dist = Math.hypot(q.cx - a.cx, q.cy - a.cy), st = S.style;
  var vr = { x: Math.min(a.cx, q.cx), y: Math.min(a.cy, q.cy), w: Math.abs(q.cx - a.cx), h: Math.abs(q.cy - a.cy) };
  var pr = pdfRectFromView(P.vp, vr.x, vr.y, vr.x + vr.w, vr.y + vr.h);
  if (t === 'rect' || t === 'ell') {
    if (vr.w < 5 || vr.h < 5) return;
    addObjs(P, [{ id: nextId(), t: t, r: pr, stroke: st.stroke, fill: st.nofill ? 'none' : st.fill, sw: st.sw }]);
  } else if (t === 'line' || t === 'arrow') {
    if (dist < 6) return;
    addObjs(P, [{ id: nextId(), t: t, a: { x: a.x, y: a.y }, b: { x: q.x, y: q.y }, stroke: st.stroke, sw: st.sw }]);
  } else if (t === 'ink') {
    if (d.pts.length < 2) return;
    addObjs(P, [{ id: nextId(), t: 'ink', pts: d.pts.map(function (z) { return { x: z.x, y: z.y }; }), stroke: st.stroke, sw: st.sw }]);
  } else if (t === 'erase') {
    if (vr.w < 5 || vr.h < 5) return;
    addObjs(P, [{ id: nextId(), t: 'erase', r: pr }]);
  } else if (t === 'replace') {
    if (vr.w < 14 || vr.h < 14) return;
    S.region = { P: P, r: pr, vr: vr }; openSheet('sheet-region');
  } else if (t === 'hl' || t === 'ul' || t === 'st') {
    await ensureItems(P);
    var hits = [];
    if (dist < 6) { var it = itemAt(P, q); if (it) hits.push(it); }
    else {
      hits = P.items.filter(function (it) {
        var b = PE.itemBox(it.x, it.y, it.w, it.size, it.ang);
        return b.x < pr.x + pr.w && b.x + b.w > pr.x && b.y < pr.y + pr.h && b.y + b.h > pr.y;
      });
    }
    var objs = [];
    if (hits.length) {
      hits.forEach(function (it) {
        var b = PE.itemBox(it.x, it.y, it.w, it.size, it.ang);
        if (t === 'hl') objs.push({ id: nextId(), t: 'hl', r: b, color: st.hl });
        else {
          var rad = it.ang * Math.PI / 180, dx = Math.cos(rad), dy = Math.sin(rad), ux = -dy, uy = dx, off = t === 'ul' ? -0.12 * it.size : 0.3 * it.size;
          var A = { x: it.x + ux * off, y: it.y + uy * off };
          objs.push({ id: nextId(), t: 'line', a: A, b: { x: A.x + dx * it.w, y: A.y + dy * it.w }, stroke: st.stroke, sw: Math.max(1, it.size / 14) });
        }
      });
    } else if (dist >= 6 && vr.w > 6 && vr.h > 4) {
      if (t === 'hl') objs.push({ id: nextId(), t: 'hl', r: pr, color: st.hl });
      else { var yy = pr.y + pr.h * (t === 'ul' ? 0.12 : 0.5); objs.push({ id: nextId(), t: 'line', a: { x: pr.x, y: yy }, b: { x: pr.x + pr.w, y: yy }, stroke: st.stroke, sw: st.sw }); }
    }
    if (objs.length) addObjs(P, objs); else toast('Tap on text, or drag over an area.');
  } else if (t === 'img') {
    placeImage(P, dist < 8 ? null : vr, q);
  }
}
function itemAt(P, pt) {
  var best = null;
  (P.items || []).forEach(function (it) {
    var b = PE.itemBox(it.x, it.y, it.w, it.size, it.ang), pad = 2 / P.s;
    if (pt.x >= b.x - pad && pt.x <= b.x + b.w + pad && pt.y >= b.y - pad && pt.y <= b.y + b.h + pad) { if (!best || it.size < best.size) best = it; }
  });
  return best;
}
function translateObj(o, dx, dy) {
  var n = Object.assign({}, o);
  if (o.r) n.r = { x: o.r.x + dx, y: o.r.y + dy, w: o.r.w, h: o.r.h };
  if (o.a) { n.a = { x: o.a.x + dx, y: o.a.y + dy }; n.b = { x: o.b.x + dx, y: o.b.y + dy }; }
  if (o.pts) n.pts = o.pts.map(function (q) { return { x: q.x + dx, y: q.y + dy }; });
  if (o.t === 'text' || o.t === 'tedit') { n.x = o.x + dx; n.y = o.y + dy; }
  if (o.t === 'img') { n.cx = o.cx + dx; n.cy = o.cy + dy; }
  return n;
}

async function onTap(P, ev) {
  if (S.suppressTap) return;
  var t = S.tool; if (!TAP[t]) return;
  var pt = evPt(P, ev);
  if (t === 'tedit') {
    await ensureItems(P); var it = itemAt(P, pt);
    if (it) openTextSheet({ mode: 'tedit', P: P, it: it }); else toast('Tap on a piece of text. Scanned pages have no editable text.');
  } else if (t === 'text') {
    var base = Math.max(10, Math.min(48, Math.round(Math.abs(P.p.view[2] - P.p.view[0]) / 42)));
    openTextSheet({ mode: 'new', P: P, pt: pt, size: base });
  } else if (t === 'vec') {
    if (P.p.blank) { toast('This page is blank. There is nothing to convert.'); return; }
    var groups = await ensureVec(P);
    if (!groups) { toast('The drawings on this page cannot be converted.', 3600); return; }
    var avail = groups.filter(function (g) { return !(P.p.removed || []).some(function (r) { return r.s === g.s; }); });
    var area = Math.abs((P.p.view[2] - P.p.view[0]) * (P.p.view[3] - P.p.view[1]));
    var hit = PE.vec.hit(avail, pt, 9 / P.s, area);
    if (!hit) { toast('Tap right on the edge of a line or box.'); return; }
    convertGroup(P, hit);
  } else if (t === 'note') {
    var ex = P.p.objs.filter(function (o) { return o.t === 'note' && pt.x >= o.r.x && pt.x <= o.r.x + o.r.w && pt.y >= o.r.y && pt.y <= o.r.y + o.r.h; })[0];
    if (ex) openNoteSheet({ P: P, obj: ex });
    else {
      var r = pdfRectFromView(P.vp, pt.cx, pt.cy, pt.cx + 24, pt.cy + 24);
      openNoteSheet({ P: P, obj: null, r: r });
    }
  }
}

/* ---------- selection ---------- */
function selectObj(uid, id) {
  var old = S.sel; S.sel = uid ? { uid: uid, id: id } : null;
  if (old) redrawPage(old.uid);
  if (S.sel) {
    redrawPage(S.sel.uid);
    var o = findObj(pageByUid(S.sel.uid), id);
    if (o) {
      var c = o.t === 'hl' ? o.color : (o.t === 'text' || o.t === 'tedit') ? o.color : o.stroke;
      if (c && c !== 'none') { $('pc').value = c; }
    }
  }
  updateSelUi();
}
function updateSelUi() { $('sel-actions').hidden = !S.sel; if (S.sel) { var o = findObj(pageByUid(S.sel.uid) || { objs: [] }, S.sel.id); $('a-edit').hidden = !(o && (o.t === 'text' || o.t === 'note' || o.t === 'tedit')); } }
function selObj() { if (!S.sel) return null; var p = pageByUid(S.sel.uid); return p ? { p: p, o: findObj(p, S.sel.id) } : null; }
$('a-del').onclick = deleteSel;
function deleteSel() {
  var s = selObj(); if (!s || !s.o) return;
  pushHist(); s.p.objs = s.p.objs.filter(function (x) { return x.id !== s.o.id; });
  S.sel = null; redrawPage(s.p.uid); updateSelUi();
}
$('a-dup').onclick = function () {
  var s = selObj(); if (!s || !s.o) return;
  pushHist(); var n = translateObj(s.o, 14, -14); n.id = nextId(); s.p.objs = s.p.objs.concat([n]);
  S.sel = { uid: s.p.uid, id: n.id }; redrawPage(s.p.uid);
};
$('a-edit').onclick = function () {
  var s = selObj(); if (!s || !s.o) return; var P = pageP(s.p.uid);
  if (s.o.t === 'note') openNoteSheet({ P: P, obj: s.o });
  else if (s.o.t === 'text') openTextSheet({ mode: 'edit', P: P, obj: s.o });
  else if (s.o.t === 'tedit') ensureItems(P).then(function () { var it = P.items.filter(function (i) { return i.key === s.o.key; })[0]; if (it) openTextSheet({ mode: 'tedit', P: P, it: it }); });
};
document.addEventListener('keydown', function (e) {
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && !/INPUT|TEXTAREA|SELECT/.test((e.target.tagName || ''))) { e.preventDefault(); deleteSel(); }
});
function modSel(fn) {
  var s = selObj(); if (!s || !s.o) return;
  pushHist(); replaceObj(s.p, fn(Object.assign({}, s.o))); redrawPage(s.p.uid);
}
$('pc').oninput = function () {
  S.style.stroke = this.value; var v = this.value;
  modSel(function (o) { if (o.t === 'text' || o.t === 'tedit') o.color = v; else if (o.t === 'hl') o.color = v; else if (o.t === 'note') o.color = v; else if (o.stroke !== undefined) o.stroke = v; return o; });
};
$('pf').oninput = function () { S.style.fill = this.value; $('pnf').checked = false; S.style.nofill = false; var v = this.value; modSel(function (o) { if (o.t === 'rect' || o.t === 'ell') o.fill = v; return o; }); };
$('pnf').onchange = function () { S.style.nofill = this.checked; var c = this.checked; modSel(function (o) { if (o.t === 'rect' || o.t === 'ell') o.fill = c ? 'none' : S.style.fill; return o; }); };
$('phl').oninput = function () { S.style.hl = this.value; var v = this.value; modSel(function (o) { if (o.t === 'hl') o.color = v; return o; }); };
$('pw').onchange = function () { S.style.sw = +this.value; var v = +this.value; modSel(function (o) { if (o.sw !== undefined) o.sw = v; return o; }); };

/* ---------- images ---------- */
$('addimg').onchange = async function (ev) {
  var f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  try {
    var im = await PE.imageToEmbeddable(f);
    im.url = URL.createObjectURL(new Blob([im.bytes], { type: im.type === 'png' ? 'image/png' : 'image/jpeg' }));
    S.pendingImg = im; setTool('img');
    $('hint').textContent = 'Drag a box on the page to place the image, or tap to place it at normal size.';
  } catch (err) { console.error(err); toast('Could not read that image. Try a PNG or JPG.', 3600); }
};
function placeImage(P, vr, q) {
  var im = S.pendingImg; if (!im) return;
  var asp = im.w / im.h, vw, vh, cx, cy;
  if (vr) {
    var sc = Math.min(vr.w / im.w, vr.h / im.h); vw = im.w * sc; vh = im.h * sc; cx = vr.x + vr.w / 2; cy = vr.y + vr.h / 2;
  } else {
    vw = Math.min(P.w * 0.4, im.w * 0.75 * P.s); vh = vw / asp; cx = q.cx + vw / 2; cy = q.cy + vh / 2;
    cx = Math.min(cx, P.w - vw / 2); cy = Math.min(cy, P.h - vh / 2);
  }
  var c = P.vp.convertToPdfPoint(cx, cy);
  var o = { id: nextId(), t: 'img', cx: c[0], cy: c[1], w: vw / P.s, h: vh / P.s, ang: P.vp.rotation, bytes: im.bytes, type: im.type, url: im.url };
  addObjs(P, [o]); S.pendingImg = null; setTool('select'); selectObj(P.p.uid, o.id);
}
$('imgfile').onchange = async function (ev) {
  var f = ev.target.files[0]; ev.target.value = ''; var R = S.region; if (!f || !R) return;
  try {
    var im = await PE.imageToEmbeddable(f), url = URL.createObjectURL(new Blob([im.bytes], { type: im.type === 'png' ? 'image/png' : 'image/jpeg' }));
    var vr = R.vr, sc = Math.min(vr.w / im.w, vr.h / im.h), vw = im.w * sc, vh = im.h * sc, c = R.P.vp.convertToPdfPoint(vr.x + vr.w / 2, vr.y + vr.h / 2);
    addObjs(R.P, [{ id: nextId(), t: 'erase', r: R.r }, { id: nextId(), t: 'img', cx: c[0], cy: c[1], w: vw / R.P.s, h: vh / R.P.s, ang: R.P.vp.rotation, bytes: im.bytes, type: im.type, url: url }]);
    closeSheets();
  } catch (err) { console.error(err); toast('Could not read that image. Try a PNG or JPG.', 3600); }
};
$('r-erase').onclick = function () { var R = S.region; if (!R) return; addObjs(R.P, [{ id: nextId(), t: 'erase', r: R.r }]); closeSheets(); };
$('r-cancel').onclick = closeSheets;

/* ---------- sheets ---------- */
function openSheet(id) { closeSheets(true); $(id).hidden = false; }
function closeSheets(keep) {
  ['sheet-text', 'sheet-note', 'sheet-region', 'sheet-sign'].forEach(function (i) { $(i).hidden = true; });
  if (!keep) { S.T = null; S.N = null; S.region = null; }
}
var T = null;
function openTextSheet(c) {
  T = S.T = c; var st = S.style, f;
  if (c.mode === 'tedit') {
    var ex = c.P.p.objs.filter(function (o) { return o.t === 'tedit' && o.key === c.it.key; })[0];
    f = ex ? { str: ex.str, size: ex.size, family: ex.family, bold: ex.bold, italic: ex.italic, ul: ex.ul, color: ex.color } :
      { str: c.it.s, size: Math.round(c.it.size * 10) / 10, family: c.it.family, bold: c.it.bold, italic: c.it.italic, ul: false, color: '#000000' };
    $('orig').textContent = 'Original: ' + c.it.s; $('t-restore').hidden = !ex; $('t-del').hidden = true; $('st-h').textContent = 'Correct text';
  } else if (c.mode === 'edit') {
    var o = c.obj; f = { str: o.str, size: o.size, family: o.family, bold: o.bold, italic: o.italic, ul: o.ul, color: o.color };
    $('orig').textContent = ''; $('t-restore').hidden = true; $('t-del').hidden = false; $('st-h').textContent = 'Edit text';
  } else {
    f = { str: '', size: c.size, family: st.tfamily, bold: st.tbold, italic: st.titalic, ul: st.tul, color: st.tcolor };
    $('orig').textContent = ''; $('t-restore').hidden = true; $('t-del').hidden = true; $('st-h').textContent = 'Add text';
  }
  $('tx').value = f.str; $('tf').value = f.family; $('ts').value = f.size; $('tc').value = f.color;
  setTog('tb', f.bold); setTog('ti', f.italic); setTog('tu', f.ul);
  $('tx').rows = c.mode === 'tedit' ? 2 : 4;
  openSheet('sheet-text'); S.T = c;
  setTimeout(function () { $('tx').focus(); if (c.mode === 'tedit') $('tx').select(); }, 40);
}
function setTog(id, v) { $(id).setAttribute('aria-pressed', v ? 'true' : 'false'); }
function getTog(id) { return $(id).getAttribute('aria-pressed') === 'true'; }
['tb', 'ti', 'tu'].forEach(function (id) { $(id).onclick = function () { setTog(id, !getTog(id)); }; });
$('t-cancel').onclick = closeSheets;
$('t-del').onclick = function () {
  var c = S.T; if (!c || !c.obj) return; pushHist(); c.P.p.objs = c.P.p.objs.filter(function (x) { return x.id !== c.obj.id; }); S.sel = null; drawOverlay(c.P); closeSheets(); updateSelUi();
};
$('t-restore').onclick = function () {
  var c = S.T; if (!c) return; pushHist(); c.P.p.objs = c.P.p.objs.filter(function (x) { return !(x.t === 'tedit' && x.key === c.it.key); }); drawOverlay(c.P); closeSheets();
};
$('t-apply').onclick = function () {
  var c = S.T; if (!c) return;
  var f = { str: $('tx').value, size: Math.max(4, +$('ts').value || 12), family: $('tf').value, bold: getTog('tb'), italic: getTog('ti'), ul: getTog('tu'), color: $('tc').value };
  var P = c.P, p = P.p;
  S.style.tfamily = f.family; S.style.tbold = f.bold; S.style.titalic = f.italic; S.style.tul = f.ul; S.style.tcolor = f.color;
  if (c.mode === 'tedit') {
    var it = c.it, same = f.str === it.s && f.family === it.family && f.bold === it.bold && f.italic === it.italic && !f.ul && f.color === '#000000' && Math.abs(f.size - it.size) < 0.06;
    pushHist();
    p.objs = p.objs.filter(function (x) { return !(x.t === 'tedit' && x.key === it.key); });
    if (!same) {
      var o = { id: nextId(), t: 'tedit', key: it.key, x: it.x, y: it.y, w: it.w, osize: it.size, ang: it.ang, str: f.str, size: f.size, family: f.family, bold: f.bold, italic: f.italic, ul: f.ul, color: f.color };
      o.nw = measureCss(f.str, f.size, f); p.objs.push(o);
    }
    drawOverlay(P);
  } else if (c.mode === 'edit') {
    pushHist(); replaceObj(p, Object.assign({}, c.obj, f)); drawOverlay(P);
  } else {
    if (!f.str.trim()) { closeSheets(); return; }
    var bp = P.vp.convertToViewportPoint(c.pt.x, c.pt.y), org = P.vp.convertToPdfPoint(bp[0], bp[1] + f.size * P.s * 0.85);
    pushHist();
    var n = Object.assign({ id: nextId(), t: 'text', x: org[0], y: org[1], ang: P.vp.rotation }, f);
    p.objs = p.objs.concat([n]); drawOverlay(P);
  }
  closeSheets();
};
$('tx').addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheets(); if (e.key === 'Enter' && S.T && S.T.mode === 'tedit' && !e.shiftKey) { e.preventDefault(); $('t-apply').click(); } });

function openNoteSheet(c) {
  S.N = c; $('nt').value = c.obj ? c.obj.text : ''; $('nc').value = c.obj ? (c.obj.color || '#ffd54f') : '#ffd54f';
  $('n-del').hidden = !c.obj; openSheet('sheet-note'); S.N = c; setTimeout(function () { $('nt').focus(); }, 40);
}
$('n-cancel').onclick = closeSheets;
$('n-del').onclick = function () { var c = S.N; if (!c || !c.obj) return; pushHist(); c.P.p.objs = c.P.p.objs.filter(function (x) { return x.id !== c.obj.id; }); drawOverlay(c.P); closeSheets(); };
$('n-apply').onclick = function () {
  var c = S.N; if (!c) return; var txt = $('nt').value, col = $('nc').value;
  pushHist();
  if (c.obj) replaceObj(c.P.p, Object.assign({}, c.obj, { text: txt, color: col }));
  else c.P.p.objs = c.P.p.objs.concat([{ id: nextId(), t: 'note', r: c.r, text: txt, color: col }]);
  drawOverlay(c.P); closeSheets();
};

/* ---------- signature ---------- */
var SG = { ink: '#111111', down: false, last: null, ready: false };
function sigCtx() { return $('sigpad').getContext('2d'); }
function sigSetup() {
  var cv = $('sigpad'), w = Math.max(240, Math.min(560, document.documentElement.clientWidth - 28)), h = 170, d = 2;
  var keep = SG.ready ? cv.toDataURL() : null;
  cv.width = w * d; cv.height = h * d; cv.style.width = w + 'px'; cv.style.height = h + 'px';
  var c = sigCtx(); c.setTransform(d, 0, 0, d, 0, 0); c.lineCap = 'round'; c.lineJoin = 'round'; c.lineWidth = 2.8;
  SG.w = w; SG.h = h; SG.ready = true;
  return keep;
}
function drawDataUrl(url) {
  return new Promise(function (res) { var im = new Image(); im.onload = function () { var c = sigCtx(), s = Math.min(SG.w / im.width, SG.h / im.height); c.drawImage(im, (SG.w - im.width * s) / 2, (SG.h - im.height * s) / 2, im.width * s, im.height * s); res(); }; im.onerror = res; im.src = url; });
}
async function openSignSheet() {
  openSheet('sheet-sign'); sigSetup();
  var saved = null; try { saved = localStorage.getItem('pe.sig'); } catch (e) { saved = null; }
  if (saved) await drawDataUrl(saved);
}
(function () {
  var cv = $('sigpad');
  function pos(ev) { var b = cv.getBoundingClientRect(); return { x: (ev.clientX - b.left) * (SG.w / b.width), y: (ev.clientY - b.top) * (SG.h / b.height) }; }
  cv.addEventListener('pointerdown', function (ev) { SG.down = true; SG.last = pos(ev); cv.setPointerCapture(ev.pointerId); var c = sigCtx(); c.strokeStyle = SG.ink; c.fillStyle = SG.ink; c.beginPath(); c.arc(SG.last.x, SG.last.y, 1.4, 0, 6.3); c.fill(); c.beginPath(); c.moveTo(SG.last.x, SG.last.y); ev.preventDefault(); });
  cv.addEventListener('pointermove', function (ev) {
    if (!SG.down) return; var p = pos(ev), c = sigCtx(), mx = (SG.last.x + p.x) / 2, my = (SG.last.y + p.y) / 2;
    c.strokeStyle = SG.ink; c.quadraticCurveTo(SG.last.x, SG.last.y, mx, my); c.stroke(); c.beginPath(); c.moveTo(mx, my); SG.last = p;
  });
  function end() { SG.down = false; }
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
})();
function setPen(k) { SG.ink = k ? '#111111' : '#1a3fb0'; $('sg-k').setAttribute('aria-pressed', k ? 'true' : 'false'); $('sg-b').setAttribute('aria-pressed', k ? 'false' : 'true'); }
$('sg-k').onclick = function () { setPen(true); };
$('sg-b').onclick = function () { setPen(false); };
$('sg-clear').onclick = function () { var c = sigCtx(); c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, $('sigpad').width, $('sigpad').height); c.restore(); try { localStorage.removeItem('pe.sig'); } catch (e) { /* ignore */ } };
$('sg-cancel').onclick = function () { closeSheets(); setTool('select'); };
$('sigphoto').onchange = async function (ev) {
  var f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  try {
    var bmp = await createImageBitmap(f), tmp = document.createElement('canvas'), s = Math.min(1, 900 / bmp.width);
    tmp.width = Math.round(bmp.width * s); tmp.height = Math.round(bmp.height * s);
    var t = tmp.getContext('2d'); t.drawImage(bmp, 0, 0, tmp.width, tmp.height);
    var id = t.getImageData(0, 0, tmp.width, tmp.height), d = id.data;
    for (var i = 0; i < d.length; i += 4) {
      var lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (lum > 185) d[i + 3] = 0; else { d[i] = 17; d[i + 1] = 17; d[i + 2] = 17; d[i + 3] = 255; }
    }
    t.putImageData(id, 0, 0);
    var c = sigCtx(); c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, $('sigpad').width, $('sigpad').height); c.restore();
    var k = Math.min(SG.w / tmp.width, SG.h / tmp.height); c.drawImage(tmp, (SG.w - tmp.width * k) / 2, (SG.h - tmp.height * k) / 2, tmp.width * k, tmp.height * k);
  } catch (err) { console.error(err); toast('Could not read that photo.', 3200); }
};
$('sg-place').onclick = async function () {
  var cv = $('sigpad'), c = cv.getContext('2d'), W = cv.width, H = cv.height, d = c.getImageData(0, 0, W, H).data, x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) { toast('Draw your signature first.'); return; }
  var pad = 6; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  var out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  var blob = await new Promise(function (res) { out.toBlob(res, 'image/png'); });
  var bytes = new Uint8Array(await blob.arrayBuffer());
  if ($('sg-save').checked) { try { localStorage.setItem('pe.sig', cv.toDataURL('image/png')); } catch (e) { /* storage unavailable */ } }
  S.pendingImg = { bytes: bytes, type: 'png', w: out.width, h: out.height, url: URL.createObjectURL(blob) };
  closeSheets(); setTool('img');
  $('hint').textContent = 'Tap the page where the signature goes, or drag a box. You can resize it afterwards.';
};

/* ---------- tools ---------- */
var TOOLS = [
  ['hand', 'Scroll', 'Scroll the document. Pick another tool to edit.'],
  ['select', 'Select', 'Tap an object to select it. Drag to move. Drag the blue corner to resize.'],
  ['tedit', 'Edit text', 'Tap any text to correct it.'],
  ['vec', 'Edit shapes', 'Tap the edge of a line or box that is already in the PDF to make it editable.'],
  ['text', 'Add text', 'Tap where you want the text.'],
  ['hl', 'Highlight', 'Tap a word, or drag over text to highlight it.'],
  ['ul', 'Underline', 'Tap a word, or drag over text to underline it.'],
  ['st', 'Strike', 'Tap a word, or drag over text to strike it through.'],
  ['note', 'Sticky note', 'Tap to add a note. Tap a note to edit it.'],
  ['rect', 'Rectangle', 'Drag to draw a rectangle.'],
  ['ell', 'Ellipse', 'Drag to draw an ellipse.'],
  ['line', 'Line', 'Drag to draw a line.'],
  ['arrow', 'Arrow', 'Drag to draw an arrow.'],
  ['ink', 'Draw', 'Draw freehand with your finger.'],
  ['sign', 'Signature', 'Draw or import your signature, then place it on the page.'],
  ['img', 'Image', 'Choose an image, then drag a box to place it.'],
  ['replace', 'Replace diagram', 'Drag a box around a diagram, then replace or erase it.'],
  ['erase', 'Erase', 'Drag a box to cover an area with white.']
];
TOOLS.forEach(function (t) {
  var b = document.createElement('button'); b.type = 'button'; b.id = 'tool-' + t[0]; b.textContent = t[1]; b.setAttribute('aria-pressed', 'false');
  b.onclick = function () { setTool(t[0]); }; $('ribbon').appendChild(b);
});
function setTool(t) {
  S.tool = t; closeSheets();
  if (t !== 'select' && S.sel) { var u = S.sel.uid; S.sel = null; redrawPage(u); updateSelUi(); }
  TOOLS.forEach(function (x) { $('tool-' + x[0]).setAttribute('aria-pressed', x[0] === t ? 'true' : 'false'); });
  document.body.className = 'tool-' + t + ' ' + (DRAG[t] || t === 'select' ? 'drag-tools' : TAP[t] ? 'tap-tools' : '');
  $('hint').textContent = (TOOLS.filter(function (x) { return x[0] === t; })[0] || [0, 0, ''])[2];
  if (t === 'img' && !S.pendingImg) $('addimg').click();
  if (t === 'sign') openSignSheet();
  redrawAll();
  if (t === 'vec') S.stage.forEach(function (P) { if (P.rendered) ensureVec(P).then(function () { drawOverlay(P); }); });
}

/* ---------- reading / edit mode ---------- */
S.editMode = false;
function setEditMode(on) {
  S.editMode = on; $('edit-toggle').setAttribute('aria-pressed', on ? 'true' : 'false');
  $('edit-bars').hidden = !(on && S.tab === 'edit');
  if (on) { if (S.tool === 'hand') setTool('select'); } else setTool('hand');
  $('top').classList.remove('away');
}
$('edit-toggle').onclick = function () { setEditMode(!S.editMode); };
var lastY = 0;
window.addEventListener('scroll', function () {
  var y = window.scrollY || 0, d = y - lastY, top = $('top');
  if (Math.abs(d) < 8) return;
  var typing = /INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || '');
  if (y < 40 || d < 0) top.classList.remove('away');
  else if (!typing && !document.querySelector('.sheet:not([hidden])')) top.classList.add('away');
  lastY = y;
}, { passive: true });

/* ---------- tabs / zoom ---------- */
function showTab(name) {
  S.tab = name;
  ['edit', 'pages', 'convert', 'more'].forEach(function (n) {
    $('tab-' + n).hidden = n !== name; $('tb-' + n).setAttribute('aria-selected', n === name ? 'true' : 'false');
  });
  $('edit-bars').hidden = !(name === 'edit' && S.editMode); $('edit-toggle').hidden = name !== 'edit'; $('zoombar').hidden = name !== 'edit';
  $('top').classList.remove('away'); closeSheets();
  if (name === 'pages') renderThumbs();
  if (name === 'edit') redrawAll();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.bottomnav button').forEach(function (b) { b.onclick = function () { showTab(b.dataset.tab); }; });
function setZoom(z) { S.zoom = Math.max(0.5, Math.min(3, Math.round(z * 100) / 100)); rebuildStage(); }
$('z-in').onclick = function () { setZoom(S.zoom + 0.25); };
$('z-out').onclick = function () { setZoom(S.zoom - 0.25); };
$('pv').onchange = function () { rebuildStage(); };
var rz; window.addEventListener('resize', function () { clearTimeout(rz); rz = setTimeout(function () { if (!$('pv').checked && S.tab === 'edit') rebuildStage(); }, 300); });

/* ---------- pages tab ---------- */
function targets() { var s = S.pages.filter(function (p) { return p.sel; }); return s.length ? s : S.pages; }
function selectedPages() { return S.pages.filter(function (p) { return p.sel; }); }
var thumbToken = 0;
async function renderThumbs() {
  var box = $('thumbs'), tok = ++thumbToken; box.textContent = '';
  var multi = Object.keys(S.srcs).length > 1;
  for (var i = 0; i < S.pages.length; i++) {
    var p = S.pages[i], card = document.createElement('div'); card.className = 'thumb' + (p.sel ? ' sel' : ''); card.setAttribute('role', 'button'); card.tabIndex = 0;
    card.setAttribute('aria-pressed', p.sel ? 'true' : 'false'); card.setAttribute('aria-label', 'Page ' + (i + 1));
    var c = document.createElement('canvas'), n = document.createElement('div'); n.className = 'n'; n.textContent = 'Page ' + (i + 1);
    card.appendChild(c); card.appendChild(n);
    if (multi && p.src) { var t = document.createElement('div'); t.className = 't'; t.textContent = S.srcs[p.src].name; card.appendChild(t); }
    (function (pp, cc) {
      var tgl = function () { pp.sel = !pp.sel; cc.className = 'thumb' + (pp.sel ? ' sel' : ''); cc.setAttribute('aria-pressed', pp.sel ? 'true' : 'false'); };
      cc.onclick = tgl; cc.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tgl(); } };
    })(p, card);
    box.appendChild(card);
    var v1 = makeVP(p, 1), sc = 104 / v1.width, vp = makeVP(p, sc);
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    if (!p.blank) { try { var pj = S.srcs[p.src].cache[p.idx]; await pj.render({ canvasContext: ctx, canvas: c, viewport: pdfjsVP(p, pj, sc) }).promise; } catch (e) { /* ignore */ } }
    if (tok !== thumbToken) return;
  }
}
function afterPageOp() { S.sel = null; updateSelUi(); rebuildStage(); renderThumbs(); }
$('pg-all').onclick = function () { S.pages.forEach(function (p) { p.sel = true; }); renderThumbs(); };
$('pg-none').onclick = function () { S.pages.forEach(function (p) { p.sel = false; }); renderThumbs(); };
$('rangeBtn').onclick = function () {
  var r = PE.parseRanges($('rangeTxt').value, S.pages.length);
  if (!r.ok || !r.pages.length) { toast('Use page numbers like 1-3, 5.'); return; }
  S.pages.forEach(function (p, i) { p.sel = r.pages.indexOf(i + 1) >= 0; }); renderThumbs();
};
function rotate(d) { pushHist(); targets().forEach(function (p) { p.rot = ((p.rot + d) % 360 + 360) % 360; }); afterPageOp(); }
$('pg-rl').onclick = function () { rotate(-90); };
$('pg-rr').onclick = function () { rotate(90); };
$('pg-del').onclick = async function () {
  var sel = selectedPages(); if (!sel.length) { toast('Select the pages to delete first.'); return; }
  if (sel.length >= S.pages.length) { toast('A PDF needs at least one page.'); return; }
  pushHist(); S.pages = S.pages.filter(function (p) { return !p.sel; }); afterPageOp();
};
$('pg-dup').onclick = function () {
  var sel = selectedPages(); if (!sel.length) { toast('Select the pages to duplicate first.'); return; }
  pushHist(); var out = [];
  S.pages.forEach(function (p) { out.push(p); if (p.sel) { var c = Object.assign({}, p, { uid: S.uid++, sel: false, objs: p.objs.map(function (o) { return Object.assign({}, o, { id: nextId() }); }) }); out.push(c); } });
  S.pages = out; afterPageOp();
};
function movePages(dir) {
  var sel = selectedPages(); if (!sel.length) { toast('Select the pages to move first.'); return; }
  pushHist(); var a = S.pages.slice(), n = a.length, i;
  if (dir < 0) { for (i = 1; i < n; i++) if (a[i].sel && !a[i - 1].sel) { var t = a[i]; a[i] = a[i - 1]; a[i - 1] = t; } }
  else { for (i = n - 2; i >= 0; i--) if (a[i].sel && !a[i + 1].sel) { var t2 = a[i]; a[i] = a[i + 1]; a[i + 1] = t2; } }
  S.pages = a; afterPageOp();
}
$('pg-up').onclick = function () { movePages(-1); };
$('pg-dn').onclick = function () { movePages(1); };
$('addfile').onchange = async function (ev) {
  var files = Array.prototype.slice.call(ev.target.files); ev.target.value = ''; if (!files.length) return;
  busy('Adding pages…');
  try {
    pushHist();
    for (var i = 0; i < files.length; i++) { var bytes = new Uint8Array(await files[i].arrayBuffer()); S.pages = S.pages.concat(await addSource(bytes, files[i].name)); }
    afterPageOp(); toast('Added ' + files.length + (files.length > 1 ? ' files.' : ' file.'));
  } catch (err) { console.error(err); S.hist.pop(); toast('Could not add that PDF.', 3500); }
  finally { unbusy(); }
};
$('bl-add').onclick = function () {
  var pp = PE.PAPER[$('bl-paper').value] || PE.PAPER.A4, w = pp[0], h = pp[1]; if ($('bl-orient').value === 'landscape') { var t = w; w = h; h = t; }
  pushHist(); var idx = -1; S.pages.forEach(function (p, i) { if (p.sel) idx = i; });
  S.pages.splice(idx < 0 ? S.pages.length : idx + 1, 0, blankPage(w, h)); S.pages = S.pages.slice(); afterPageOp();
};

/* output options */
function readOpts() {
  var wmText = $('wm-text').value.trim();
  return {
    size: $('size').value, orient: $('orient').value, fit: $('fit').value, margin: Math.max(0, +$('margin').value || 0),
    customW: Math.max(20, +$('cw').value || 210), customH: Math.max(20, +$('ch').value || 297),
    deco: {
      wm: wmText ? { text: wmText, size: +$('wm-size').value || 60, angle: +$('wm-angle').value || 0, opacity: (+$('wm-op').value || 25) / 100, color: $('wm-color').value } : null,
      num: { on: $('pn-on').checked, format: $('pn-fmt').value || 'Page {n} of {t}', pos: $('pn-pos').value, size: +$('pn-size').value || 10 },
      header: $('hd-text').value, footer: $('ft-text').value
    },
    meta: { title: $('md-title').value.trim(), author: $('md-author').value.trim() }
  };
}
function srcBytesMap() { var m = {}; Object.keys(S.srcs).forEach(function (k) { m[k] = { bytes: S.srcs[k].bytes }; }); return m; }
async function build(list, noOutput) {
  var o = readOpts(); if (noOutput) { o.size = 'orig'; }
  return await PE.buildPdf(list, srcBytesMap(), o);
}
$('size').onchange = function () { $('custom-row').hidden = this.value !== 'custom'; };

$('save').onclick = async function () {
  if (!S.pages.length) return;
  busy('Preparing PDF…');
  try { var bytes = await build(S.pages); unbusy(); await doSave(baseName() + '-edited.pdf', bytes); }
  catch (err) { unbusy(); console.error(err); toast('Could not build the PDF: ' + (err && err.message || 'unknown error'), 5000); }
};
$('sp-extract').onclick = async function () {
  var sel = selectedPages(); if (!sel.length) { toast('Select the pages to extract first.'); return; }
  busy('Extracting…');
  try { var b = await build(sel); unbusy(); await doSave(baseName() + '-extract.pdf', b); } catch (e) { unbusy(); console.error(e); toast('Could not extract: ' + e.message, 4500); }
};
async function splitGroups(groups) {
  busy('Splitting…');
  try {
    var files = [];
    for (var i = 0; i < groups.length; i++) { files.push({ name: baseName() + '-part-' + String(i + 1).padStart(2, '0') + '.pdf', bytes: await build(groups[i]) }); }
    var z = await PE.zip(files); unbusy(); await doSave(baseName() + '-split.zip', z);
  } catch (e) { unbusy(); console.error(e); toast('Could not split: ' + e.message, 4500); }
}
$('sp-each').onclick = function () { splitGroups(S.pages.map(function (p) { return [p]; })); };
$('sp-nbtn').onclick = function () {
  var n = Math.max(1, Math.floor(+$('sp-n').value || 1)), g = [];
  for (var i = 0; i < S.pages.length; i += n) g.push(S.pages.slice(i, i + n));
  splitGroups(g);
};
$('sp-rbtn').onclick = function () {
  var parts = $('sp-ranges').value.split(/[;|]/).map(function (x) { return x.trim(); }).filter(Boolean), g = [], bad = false;
  parts.forEach(function (pt) { var r = PE.parseRanges(pt, S.pages.length); if (!r.ok || !r.pages.length) { bad = true; return; } r.pages.sort(function (a, b) { return a - b; }); g.push(r.pages.map(function (i) { return S.pages[i - 1]; })); });
  if (bad || !g.length) { toast('Use ranges like 1-3; 4-6; 7.'); return; }
  splitGroups(g);
};

/* ---------- file open ---------- */
$('file').onchange = async function (ev) {
  var f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  if (!(await okToReplace())) return;
  await openDocument(new Uint8Array(await f.arrayBuffer()), f.name); showTab('edit');
};
$('sample').onclick = async function () { if (!(await okToReplace())) return; await loadSample(); showTab('edit'); };

/* ---------- convert tab ---------- */
$('nw-go').onclick = async function () {
  if (!(await okToReplace())) return;
  newDocument($('nw-paper').value, $('nw-orient').value, Math.max(1, Math.min(100, +$('nw-n').value || 1))); showTab('edit'); setTool('text');
};
$('wd-file').onchange = async function (ev) {
  var f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  if (!(await okToReplace())) return;
  busy('Converting Word to PDF…');
  try {
    var bytes = await PE.docxToPdf(await f.arrayBuffer(), $('wd-paper').value, 'portrait');
    unbusy(); await openDocument(new Uint8Array(bytes), f.name.replace(/\.docx$/i, '') + '.pdf'); showTab('edit'); toast('Converted. You can edit it now.');
  } catch (err) { unbusy(); console.error(err); toast('Could not convert this Word file: ' + (err && err.message || ''), 5000); }
};
$('im-file').onchange = async function (ev) {
  var files = Array.prototype.slice.call(ev.target.files); ev.target.value = ''; if (!files.length) return;
  if (!(await okToReplace())) return;
  busy('Creating PDF…');
  try {
    var bytes = await PE.imagesToPdf(files, $('im-paper').value, 'auto', $('im-mode').value);
    unbusy(); await openDocument(new Uint8Array(bytes), 'images.pdf'); showTab('edit');
  } catch (err) { unbusy(); console.error(err); toast('Could not read one of the images.', 4000); }
};
$('cv-docx').onclick = async function () {
  busy('Converting to Word…');
  try {
    var pdf = await build(S.pages), out = await PE.pdfToDocx(pdf, function (i, n) { $('busy-msg').textContent = 'Converting page ' + i + ' of ' + n + '…'; });
    unbusy(); await doSave(baseName() + '.docx', out);
  } catch (e) { unbusy(); console.error(e); toast('Could not convert: ' + e.message, 4500); }
};
$('cv-img').onclick = async function () {
  busy('Rendering pages…');
  try {
    var pdf = await build(S.pages), fmt = $('cv-fmt').value;
    var files = await PE.pdfToImages(pdf, fmt, +$('cv-scale').value, function (i, n) { $('busy-msg').textContent = 'Rendering page ' + i + ' of ' + n + '…'; });
    unbusy();
    if (files.length === 1) await doSave(baseName() + '.' + fmt, files[0].bytes);
    else await doSave(baseName() + '-images.zip', await PE.zip(files));
  } catch (e) { unbusy(); console.error(e); toast('Could not convert: ' + e.message, 4500); }
};
$('cv-txt').onclick = async function () {
  busy('Reading text…');
  try {
    var pdf = await build(S.pages), txt = await PE.pdfToText(pdf); unbusy();
    if (!txt.trim()) { toast('No text found. Scanned pages need OCR.', 4000); return; }
    await doSave(baseName() + '.txt', txt);
  } catch (e) { unbusy(); console.error(e); toast('Could not read text: ' + e.message, 4500); }
};

/* ---------- sample ---------- */
async function makeSample() {
  var D = PL.PDFDocument, rgb = PL.rgb, doc = await D.create(), pool = new PE.Pool(doc);
  var pg = doc.addPage([595, 842]), ink = rgb(.08, .12, .17);
  async function T(s, x, y, size, o) { return PE.drawText(pool, pg, s, x, y, size, Object.assign({ family: 'helv', color: ink }, o || {})); }
  await T('Site Inspection Report', 50, 780, 24, { bold: true });
  await T('Prepared for the project team. This is a sample document.', 50, 752, 12);
  var lines = ['The crew will recieve the revised drawings on Monday.', 'Please confirm the measurments before work begins.', 'All pipes must be tested at 6 bar before handover.'];
  for (var i = 0; i < lines.length; i++) await T(lines[i], 50, 710 - i * 20, 12);
  try { await T('தமிழ் எடிட்டிங் சோதனை', 50, 640, 14, { family: 'tamil' }); } catch (e) { console.warn('Tamil sample skipped', e); }
  await T('Figure 1: Flow diagram', 50, 600, 12, { bold: true });
  [[60, 500], [230, 500], [400, 500]].forEach(function (b, i) {
    pg.drawRectangle({ x: b[0], y: b[1], width: 110, height: 50, borderColor: ink, borderWidth: 1.5 });
  });
  await T('Tank', 94, 520, 12); await T('Pump', 264, 520, 12); await T('Outlet', 434, 520, 12);
  [[170, 525, 230, 525], [340, 525, 400, 525]].forEach(function (l) {
    pg.drawLine({ start: { x: l[0], y: l[1] }, end: { x: l[2], y: l[3] }, thickness: 1.5, color: ink });
    pg.drawLine({ start: { x: l[2], y: l[3] }, end: { x: l[2] - 7, y: l[3] + 4 }, thickness: 1.5, color: ink });
    pg.drawLine({ start: { x: l[2], y: l[3] }, end: { x: l[2] - 7, y: l[3] - 4 }, thickness: 1.5, color: ink });
  });
  return await doc.save();
}
async function loadSample() { busy('Loading sample…'); try { await openDocument(await makeSample(), 'Sample document'); } finally { unbusy(); } }

/* ---------- welcome screen ---------- */
function showWelcome() {
  var st = $('stage');
  st.innerHTML = '<div class="welcome"><div class="wlogo">PDF</div><h2>PDF Editor</h2><p>Read, edit, sign and convert your PDFs.</p>' +
    '<button class="wbtn primary" id="w-open">Open a PDF</button>' +
    '<button class="wbtn" id="w-new">Create a new PDF</button>' +
    '<button class="wbtn" id="w-img">Edit an image</button>' +
    '<button class="wbtn" id="w-sample">Try a sample document</button></div>';
  $('w-open').onclick = function () { $('file').click(); };
  $('w-new').onclick = function () { newDocument('A4', 'portrait', 1); showTab('edit'); setTool('text'); };
  $('w-img').onclick = function () { $('ie-file').click(); };
  $('w-sample').onclick = function () { loadSample().catch(function (e) { toast('Could not load the sample: ' + (e && e.message || e)); }); };
}
/* ---------- setup ---------- */
function fillPapers() {
  ['bl-paper', 'nw-paper', 'wd-paper', 'im-paper'].forEach(function (id) {
    Object.keys(PE.PAPER).forEach(function (k) { var o = document.createElement('option'); o.value = k; o.textContent = k; if (k === 'A4') o.selected = true; $(id).appendChild(o); });
  });
  var sz = $('size');
  [['orig', 'Original']].concat(Object.keys(PE.PAPER).map(function (k) { return [k, k]; })).concat([['pfit', 'Phone, fit width'], ['custom', 'Custom (mm)']]).forEach(function (a) {
    var o = document.createElement('option'); o.value = a[0]; o.textContent = a[1]; sz.appendChild(o);
  });
}
fillPapers();
window.IEHooks = {
  save: doSave,
  share: async function (name, u8) { try { if (isNative()) await shareFile(name, u8); else await saveFile(name, u8); } catch (e) { toast('Could not share: ' + ((e && e.message) || e), 4000); } },
  toPdf: async function (file) {
    if (!(await okToReplace())) return;
    busy('Creating PDF…');
    try {
      var bytes = await PE.imagesToPdf([file], 'A4', 'auto', 'fit');
      unbusy(); $('imged').hidden = true; document.body.classList.remove('ie-open');
      await openDocument(new Uint8Array(bytes), baseNameOf(file.name) + '.pdf'); showTab('edit');
    } catch (err) { unbusy(); console.error(err); toast('Could not create the PDF.', 4000); }
  }
};
function baseNameOf(n) { return String(n || 'image').replace(/\.[^.]+$/, ''); }
(async function () {
  try { dl = (window.claude && window.claude.use) ? await window.claude.use('downloads') : null; } catch (e) { dl = null; }
  setTool('hand');
  showWelcome();
})();
/* ---------- update check (Android app only) ---------- */
async function checkUpdate() {
  var C = window.Capacitor;
  if (!(C && C.isNativePlatform && C.isNativePlatform())) return;
  try {
    var v = await (await fetch('version.json', { cache: 'no-store' })).json();
    if (!v.repo || !v.build) return;
    var r = await (await fetch('https://api.github.com/repos/' + v.repo + '/releases/latest')).json();
    var latest = parseInt(String(r.tag_name || '').replace(/\D/g, ''), 10);
    if (!(latest > v.build)) return;
    var skip = ''; try { skip = localStorage.getItem('pe.skip') || ''; } catch (e) { skip = ''; }
    if (skip === String(latest)) return;
    var asset = (r.assets || []).filter(function (x) { return /\.apk$/i.test(x.name); })[0];
    if (!asset) return;
    var yes = await confirmSheet('A new version of PDF Editor is available. Download it now? Open the downloaded file to update. Your saved signature stays.', 'Download');
    if (!yes) { try { localStorage.setItem('pe.skip', String(latest)); } catch (e) { /* ignore */ } return; }
    if (C.Plugins && C.Plugins.Browser) await C.Plugins.Browser.open({ url: asset.browser_download_url });
    else window.open(asset.browser_download_url, '_system');
  } catch (e) { /* offline or no release yet */ }
}
setTimeout(checkUpdate, 4000);
window.__PE_STATE = S;
})();
