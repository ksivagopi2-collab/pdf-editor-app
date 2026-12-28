/* Image editor: find the words in a picture (OCR), rewrite them as movable / resizable text objects, resize / crop / rotate the picture. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var IE = window.IE = {};
  var S = {
    base: null, bctx: null, cv: null, ctx: null, ov: null, octx: null, objs: [], sel: null, undo: [],
    words: [], lines: [], gran: 'words', tool: 'tap', zoom: 1, name: 'image', area: null,
    worker: null, workerLang: '', ed: null, ptrs: {}, g: null, fontsReady: null, uid: 1
  };
  var TAMIL_RE = /[\u0B80-\u0BFF]/;
  var FAMILIES = {
    sans: 'Arial, Helvetica, sans-serif', serif: 'Georgia, "Times New Roman", serif',
    mono: '"Courier New", monospace', tamil: 'NotoSansTamilApp, Arial, sans-serif'
  };

  function toast(m, ms) { if (typeof window.toast === 'function') window.toast(m, ms); }
  function hooks() { return window.IEHooks || {}; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function hex(r, g, b) { return '#' + [r, g, b].map(function (v) { v = clamp(Math.round(v), 0, 255); return (v < 16 ? '0' : '') + v.toString(16); }).join(''); }
  function newCanvas(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function copyCanvas(c) { var n = newCanvas(c.width, c.height); n.getContext('2d').drawImage(c, 0, 0); return n; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function familyFor(sel, text) { if (sel === 'auto') return TAMIL_RE.test(text) ? FAMILIES.tamil : FAMILIES.sans; return FAMILIES[sel] || FAMILIES.sans; }

  function loadFonts() {
    if (S.fontsReady) return S.fontsReady;
    S.fontsReady = (async function () {
      try {
        if (!window.FontFace) return;
        var r = new FontFace('NotoSansTamilApp', 'url(tamil-regular.ttf)', { weight: '400' });
        var b = new FontFace('NotoSansTamilApp', 'url(tamil-bold.ttf)', { weight: '700' });
        await Promise.all([r.load(), b.load()]);
        document.fonts.add(r); document.fonts.add(b);
      } catch (e) { console.warn('Tamil font not loaded', e); }
    })();
    return S.fontsReady;
  }

  /* ---------- state / undo ---------- */
  function snapshot() { return { base: S.base, objs: clone(S.objs), sel: S.sel }; }
  function pushUndo(snap) { S.undo.push(snap || snapshot()); if (S.undo.length > 25) S.undo.shift(); updateUi(); }
  function restore(st) {
    var sizeChanged = !S.base || st.base.width !== S.base.width || st.base.height !== S.base.height;
    S.base = st.base; S.bctx = S.base.getContext('2d', { willReadFrequently: true }); S.objs = clone(st.objs); S.sel = st.sel;
    if (sizeChanged) { S.words = []; S.lines = []; S.area = null; mountCanvas(); fit(); }
    render();
  }

  /* ---------- open ---------- */
  IE.open = async function (file) {
    if (!file) return;
    try {
      var url = URL.createObjectURL(file), img = new Image();
      await new Promise(function (res, rej) { img.onload = res; img.onerror = function () { rej(new Error('Not an image')); }; img.src = url; });
      var w = img.naturalWidth, h = img.naturalHeight, max = 6000;
      if (Math.max(w, h) > max) { var k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
      var c = newCanvas(w, h), x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      S.name = (file.name || 'image').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9 ._-]/g, '').trim() || 'image';
      S.base = c; S.bctx = x; S.objs = []; S.sel = null; S.undo = []; S.words = []; S.lines = []; S.area = null;
      mountCanvas();
      $('imged').hidden = false; document.body.classList.add('ie-open');
      setTool('tap'); fit(); render();
      loadFonts();
      toast('Tap "Scan text", then tap a word to rewrite it. Pinch to zoom.', 4500);
    } catch (e) { console.error(e); toast('Could not open that image.', 4000); }
  };
  function mountCanvas() {
    var wrap = $('ie-canvaswrap'); wrap.innerHTML = '';
    S.cv = newCanvas(S.base.width, S.base.height); S.cv.className = 'ie-main'; S.ctx = S.cv.getContext('2d');
    S.ov = newCanvas(S.base.width, S.base.height); S.ov.className = 'ie-ov'; S.ov.style.touchAction = 'none'; S.octx = S.ov.getContext('2d');
    wrap.appendChild(S.cv); wrap.appendChild(S.ov); bindOverlay();
  }
  function fit() {
    var avail = Math.max(200, $('ie-stage').clientWidth - 16);
    S.zoom = Math.min(1, avail / S.base.width); applyZoom();
  }
  function applyZoom() {
    if (!S.cv) return;
    var w = Math.round(S.base.width * S.zoom), h = Math.round(S.base.height * S.zoom);
    [S.cv, S.ov].forEach(function (c) { c.style.width = w + 'px'; c.style.height = h + 'px'; });
    $('ie-zoomlbl').textContent = Math.round(S.zoom * 100) + '%';
  }

  /* ---------- text objects ---------- */
  function setFont(ctx, o, size) {
    ctx.font = (o.italic ? 'italic ' : '') + (o.bold ? 'bold ' : '') + (size || o.size) + 'px ' + familyFor(o.family, o.text);
  }
  function measureObj(o) {
    var c = S.ctx; c.save(); setFont(c, o);
    var lines = String(o.text).split('\n'), w = 0;
    lines.forEach(function (l) { w = Math.max(w, c.measureText(l).width); });
    c.restore();
    var h = o.size * 1.2 * lines.length;
    return { x: o.x, y: o.y - o.size * 0.95, w: Math.max(w, o.size * 0.6), h: Math.max(h, o.size * 1.2) };
  }
  function boxOf(o) {
    if (!o.text && o.useCover && o.cover) return { x: o.cover.x, y: o.cover.y, w: o.cover.w, h: o.cover.h };
    return measureObj(o);
  }
  function drawObj(c, o) {
    if (!o.text) return;
    c.save(); setFont(c, o); c.fillStyle = o.color; c.textBaseline = 'alphabetic';
    String(o.text).split('\n').forEach(function (l, i) {
      var y = o.y + i * o.size * 1.2; c.fillText(l, o.x, y);
      if (o.underline) c.fillRect(o.x, y + o.size * 0.1, c.measureText(l).width, Math.max(1, o.size / 14));
    });
    c.restore();
  }
  function render() {
    if (!S.ctx) return;
    var c = S.ctx; c.drawImage(S.base, 0, 0);
    S.objs.forEach(function (o) { if (o.useCover && o.cover) paintBg(c, o.cover, o.coverAuto ? 'auto' : 'solid', o.coverColor, o.edges); });
    S.objs.forEach(function (o) { drawObj(c, o); });
    drawOverlay(); updateUi();
  }
  function selObj() { for (var i = 0; i < S.objs.length; i++) if (S.objs[i].id === S.sel) return S.objs[i]; return null; }

  /* ---------- overlay ---------- */
  function drawOverlay() {
    if (!S.octx) return;
    var o = S.octx, lw = Math.max(2, 2 / S.zoom);
    o.clearRect(0, 0, S.ov.width, S.ov.height);
    if (S.tool === 'tap') {
      var list = S.gran === 'words' ? S.words : S.lines;
      o.lineWidth = lw; o.strokeStyle = 'rgba(15,139,141,.9)'; o.fillStyle = 'rgba(15,139,141,.12)';
      list.forEach(function (b) { o.fillRect(b.x, b.y, b.w, b.h); o.strokeRect(b.x, b.y, b.w, b.h); });
    }
    var s = selObj();
    if (s) {
      var b = boxOf(s), pad = 3 / S.zoom, hs = 22 / S.zoom;
      o.lineWidth = lw; o.strokeStyle = '#f5a623'; o.setLineDash([lw * 4, lw * 3]);
      o.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2); o.setLineDash([]);
      o.fillStyle = '#f5a623'; o.fillRect(b.x + b.w + pad - hs / 2, b.y + b.h + pad - hs / 2, hs, hs);
      o.strokeStyle = '#fff'; o.lineWidth = Math.max(1, 1.5 / S.zoom); o.strokeRect(b.x + b.w + pad - hs / 2, b.y + b.h + pad - hs / 2, hs, hs);
    }
    if (S.area) {
      o.lineWidth = lw; o.setLineDash([lw * 4, lw * 3]); o.strokeStyle = '#f5a623'; o.fillStyle = 'rgba(245,166,35,.16)';
      o.fillRect(S.area.x, S.area.y, S.area.w, S.area.h); o.strokeRect(S.area.x, S.area.y, S.area.w, S.area.h); o.setLineDash([]);
    }
  }
  function updateUi() {
    $('ie-undo').disabled = !S.undo.length;
    $('ie-gran').textContent = S.gran === 'words' ? 'Words' : 'Lines';
    $('ie-scaninfo').textContent = S.words.length ? (S.words.length + ' words found') : 'No scan yet';
    ['tap', 'area', 'add'].forEach(function (t) { $('ie-t-' + t).setAttribute('aria-pressed', S.tool === t ? 'true' : 'false'); });
    $('ie-areabar').hidden = !S.area;
    $('ie-objbar').hidden = !selObj();
  }
  function setTool(t) { S.tool = t; if (t !== 'area') S.area = null; if (t === 'area') S.sel = null; drawOverlay(); updateUi(); }

  /* ---------- pointer handling: tap / move / resize / pan / pinch / area ---------- */
  function pt(ev) {
    var r = S.ov.getBoundingClientRect();
    return { x: clamp((ev.clientX - r.left) * S.ov.width / r.width, 0, S.ov.width), y: clamp((ev.clientY - r.top) * S.ov.height / r.height, 0, S.ov.height) };
  }
  function pcount() { return Object.keys(S.ptrs).length; }
  function pinchInfo() {
    var k = Object.keys(S.ptrs), a = S.ptrs[k[0]], b = S.ptrs[k[1]];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }
  function hitObj(p) {
    var tol = 8 / S.zoom;
    for (var i = S.objs.length - 1; i >= 0; i--) {
      var b = boxOf(S.objs[i]);
      if (p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol) return S.objs[i];
    }
    return null;
  }
  function onHandle(p) {
    var s = selObj(); if (!s) return false; var b = boxOf(s), tol = 20 / S.zoom;
    return Math.abs(p.x - (b.x + b.w)) <= tol && Math.abs(p.y - (b.y + b.h)) <= tol;
  }
  function nearestWord(p) {
    var list = S.gran === 'words' ? S.words : S.lines, best = null, bd = 1e9, tol = 22 / S.zoom;
    list.forEach(function (b) {
      var dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.h)), d = Math.hypot(dx, dy);
      if (d <= tol && d < bd) { bd = d; best = b; }
    });
    return best;
  }
  function bindOverlay() {
    var ov = S.ov;
    ov.addEventListener('pointerdown', function (ev) {
      try { ov.setPointerCapture(ev.pointerId); } catch (e) { }
      S.ptrs[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
      if (pcount() === 2) { var pi = pinchInfo(), r = ov.getBoundingClientRect(); S.g = { type: 'pinch', d0: pi.d, z0: S.zoom, px: (pi.cx - r.left) / S.zoom, py: (pi.cy - r.top) / S.zoom }; return; }
      if (pcount() > 2) return;
      var p = pt(ev), base = { sx: ev.clientX, sy: ev.clientY, moved: false, p: p };
      if (S.tool === 'area') { S.area = null; S.g = Object.assign(base, { type: 'area', a: p }); drawOverlay(); updateUi(); return; }
      if (S.tool === 'add') { S.g = Object.assign(base, { type: 'tapadd' }); return; }
      if (onHandle(p)) { var s = selObj(), b = boxOf(s); S.g = Object.assign(base, { type: 'resize', o: s, size0: s.size, w0: b.w, x0: b.x, pre: snapshot(), pushed: false }); return; }
      var h = hitObj(p);
      if (h) { S.sel = h.id; drawOverlay(); updateUi(); S.g = Object.assign(base, { type: 'move', o: h, ox: h.x, oy: h.y, pre: snapshot(), pushed: false }); return; }
      var st = $('ie-stage'); S.g = Object.assign(base, { type: 'pan', sl: st.scrollLeft, st: st.scrollTop });
    });
    ov.addEventListener('pointermove', function (ev) {
      if (!S.ptrs[ev.pointerId]) return;
      S.ptrs[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
      var g = S.g; if (!g) return;
      if (g.type === 'pinch') {
        if (pcount() < 2) return;
        var pi = pinchInfo(); S.zoom = clamp(g.z0 * pi.d / g.d0, 0.05, 8); applyZoom();
        var r = ov.getBoundingClientRect(), st = $('ie-stage');
        st.scrollLeft += (r.left + g.px * S.zoom) - pi.cx; st.scrollTop += (r.top + g.py * S.zoom) - pi.cy;
        drawOverlay(); return;
      }
      if (pcount() > 1) return;
      var dxs = ev.clientX - g.sx, dys = ev.clientY - g.sy;
      if (!g.moved && Math.abs(dxs) + Math.abs(dys) > 6) g.moved = true;
      if (!g.moved) return;
      var p = pt(ev);
      if (g.type === 'area') {
        S.area = { x: Math.min(g.a.x, p.x), y: Math.min(g.a.y, p.y), w: Math.abs(p.x - g.a.x), h: Math.abs(p.y - g.a.y) }; drawOverlay();
      } else if (g.type === 'move') {
        if (!g.pushed) { pushUndo(g.pre); g.pushed = true; }
        g.o.x = g.ox + (p.x - g.p.x); g.o.y = g.oy + (p.y - g.p.y); render();
      } else if (g.type === 'resize') {
        if (!g.pushed) { pushUndo(g.pre); g.pushed = true; }
        var nw = Math.max(10, p.x - g.x0); g.o.size = clamp(g.size0 * nw / g.w0, 6, 800); render();
      } else if (g.type === 'pan') {
        var stg = $('ie-stage'); stg.scrollLeft = g.sl - dxs; stg.scrollTop = g.st - dys;
      }
    });
    function end(ev) {
      var had = !!S.ptrs[ev.pointerId]; delete S.ptrs[ev.pointerId];
      var g = S.g; if (!g || !had) return;
      if (g.type === 'pinch') { if (pcount() === 0) S.g = null; return; }
      if (pcount() > 0) return;
      S.g = null;
      if (g.type === 'area') { if (S.area && (S.area.w < 6 || S.area.h < 6)) S.area = null; drawOverlay(); updateUi(); return; }
      if (g.moved) return;
      var p = g.p;
      if (g.type === 'tapadd') { newTextAt(p); return; }
      if (g.type === 'move' || g.type === 'resize') return;
      if (g.type === 'pan') {
        var w = nearestWord(p);
        if (w) { S.sel = null; editWord(w); }
        else { S.sel = null; drawOverlay(); updateUi(); toast(S.words.length ? 'No word near there. Zoom in and tap closer, or use "Select area".' : 'Tap "Scan text" first, or use "Select area".', 3500); }
      }
    }
    ov.addEventListener('pointerup', end);
    ov.addEventListener('pointercancel', function (ev) { delete S.ptrs[ev.pointerId]; if (pcount() === 0) S.g = null; });
  }

  /* ---------- OCR ---------- */
  function abs(p) { return new URL(p, location.href).href; }
  async function getWorker(lang) {
    if (typeof Tesseract === 'undefined') throw new Error('The text scanner is not included in this build.');
    if (S.worker && S.workerLang === lang) return S.worker;
    if (S.worker) { try { await S.worker.terminate(); } catch (e) { } S.worker = null; }
    S.worker = await Tesseract.createWorker(lang, 1, {
      workerPath: abs('lib/tess/worker.min.js'), corePath: abs('lib/tess/core/'), langPath: abs('lib/tess/lang/'),
      workerBlobURL: false, gzip: false, cacheMethod: 'none',
      logger: function (m) { if (m && m.status) $('busy-msg').textContent = 'Scanning… ' + m.status + (m.progress ? ' ' + Math.round(m.progress * 100) + '%' : ''); }
    });
    S.workerLang = lang; return S.worker;
  }
  function box(bb, text, conf) {
    if (!bb) return null; var pad = 2;
    return { x: Math.max(0, bb.x0 - pad), y: Math.max(0, bb.y0 - pad), w: (bb.x1 - bb.x0) + pad * 2, h: (bb.y1 - bb.y0) + pad * 2, text: text, conf: conf };
  }
  IE.scan = async function () {
    if (!S.cv) return;
    var lang = $('ie-lang').value;
    $('busy').hidden = false; $('busy-msg').textContent = 'Preparing the text scanner…';
    try {
      var w = await Promise.race([getWorker(lang), new Promise(function (_, rej) { setTimeout(function () { rej(new Error('The text scanner took too long to start (language data could not be loaded).')); }, 90000); })]);
      $('busy-msg').textContent = 'Scanning…';
      var r = await w.recognize(S.base, {}, { blocks: true }), d = r.data, lines = [];
      if (d.lines && d.lines.length) lines = d.lines;
      else (d.blocks || []).forEach(function (b) { (b.paragraphs || []).forEach(function (p) { (p.lines || []).forEach(function (l) { lines.push(l); }); }); });
      var W = [], L = [];
      lines.forEach(function (l) {
        var t = String(l.text || '').replace(/\s+$/, ''); if (!t.trim()) return;
        var lb = box(l.bbox, t.trim(), l.confidence); if (lb) L.push(lb);
        (l.words || []).forEach(function (wd) { var tt = String(wd.text || '').trim(); if (!tt) return; var b = box(wd.bbox, tt, wd.confidence); if (b) W.push(b); });
      });
      if (!W.length && d.words) d.words.forEach(function (wd) { var b = box(wd.bbox, String(wd.text || '').trim(), wd.confidence); if (b && b.text) W.push(b); });
      S.words = W; S.lines = L; drawOverlay(); updateUi();
      toast(W.length ? 'Found ' + W.length + ' words. Tap one to rewrite it.' : 'No text found. Use "Select area" to choose the text yourself.', 4000);
    } catch (e) {
      console.error(e); toast('Scan failed: ' + ((e && e.message) || e) + ' You can still use "Select area".', 6000);
      if (S.worker) { try { S.worker.terminate(); } catch (x) { } S.worker = null; S.workerLang = ''; }
    } finally { $('busy').hidden = true; }
  };

  /* ---------- background painting + colour guessing (all measured on the untouched base picture) ---------- */
  function strip(ctx, x, y, w, h) {
    var W = ctx.canvas.width, H = ctx.canvas.height;
    x = clamp(Math.round(x), 0, W - 1); y = clamp(Math.round(y), 0, H - 1); w = clamp(Math.round(w), 1, W - x); h = clamp(Math.round(h), 1, H - y);
    var d = ctx.getImageData(x, y, w, h).data, R = [], G = [], B = [];
    for (var i = 0; i < d.length; i += 4) { R.push(d[i]); G.push(d[i + 1]); B.push(d[i + 2]); }
    function med(a) { a.sort(function (p, q) { return p - q; }); return a[a.length >> 1]; }
    return [med(R), med(G), med(B)];
  }
  function edgeColors(ctx, rc) {
    var t = 3, W = ctx.canvas.width, H = ctx.canvas.height;
    var L = strip(ctx, rc.x - t - 1, rc.y, t, rc.h), R = strip(ctx, rc.x + rc.w + 1, rc.y, t, rc.h);
    var T = strip(ctx, rc.x, rc.y - t - 1, rc.w, t), B = strip(ctx, rc.x, rc.y + rc.h + 1, rc.w, t);
    if (rc.x - t - 1 < 0) L = R; if (rc.x + rc.w + t + 1 > W) R = L;
    if (rc.y - t - 1 < 0) T = B; if (rc.y + rc.h + t + 1 > H) B = T;
    return { L: L, R: R, T: T, B: B };
  }
  function avgColor(e) { return [0, 1, 2].map(function (i) { return (e.L[i] + e.R[i] + e.T[i] + e.B[i]) / 4; }); }
  // Finds the tight box around the ink inside rc, the text colour, and how dense the ink is (bold guess).
  function analyse(ctx, rc, bg) {
    var W = ctx.canvas.width, H = ctx.canvas.height;
    var x = clamp(Math.floor(rc.x), 0, W - 1), y = clamp(Math.floor(rc.y), 0, H - 1);
    var w = clamp(Math.ceil(rc.w), 1, W - x), h = clamp(Math.ceil(rc.h), 1, H - y);
    var d = ctx.getImageData(x, y, w, h).data, dist = new Uint16Array(w * h), best = 0, i, j;
    for (j = 0; j < h; j++) for (i = 0; i < w; i++) {
      var o = (j * w + i) * 4, v = Math.abs(d[o] - bg[0]) + Math.abs(d[o + 1] - bg[1]) + Math.abs(d[o + 2] - bg[2]);
      dist[j * w + i] = v; if (v > best) best = v;
    }
    if (best < 90) return { ink: { x: rc.x, y: rc.y, w: rc.w, h: rc.h }, color: ((bg[0] + bg[1] + bg[2]) / 3 > 128 ? [20, 20, 20] : [240, 240, 240]), density: 0.3 };
    var th = Math.max(70, best * 0.45), x0 = w, y0 = h, x1 = -1, y1 = -1, cnt = 0, r = 0, g = 0, b = 0, n = 0;
    for (j = 0; j < h; j++) for (i = 0; i < w; i++) {
      var dd = dist[j * w + i];
      if (dd > th) { cnt++; if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j; }
      if (dd > best * 0.8) { var oo = (j * w + i) * 4; r += d[oo]; g += d[oo + 1]; b += d[oo + 2]; n++; }
    }
    if (x1 < 0) return { ink: { x: rc.x, y: rc.y, w: rc.w, h: rc.h }, color: [20, 20, 20], density: 0.3 };
    var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    return { ink: { x: x + x0, y: y + y0, w: bw, h: bh }, color: n ? [r / n, g / n, b / n] : [20, 20, 20], density: cnt / (bw * bh) };
  }
  function paintBg(ctx, rc, mode, solid, edges) {
    var pad = 2, x = Math.max(0, Math.floor(rc.x - pad)), y = Math.max(0, Math.floor(rc.y - pad));
    var w = Math.min(ctx.canvas.width - x, Math.ceil(rc.w + pad * 2)), h = Math.min(ctx.canvas.height - y, Math.ceil(rc.h + pad * 2));
    if (w < 1 || h < 1) return;
    if (mode === 'solid' || !edges) { ctx.fillStyle = solid || '#ffffff'; ctx.fillRect(x, y, w, h); return; }
    var im = ctx.createImageData(w, h), d = im.data, E = edges;
    for (var j = 0; j < h; j++) {
      var ty = h > 1 ? j / (h - 1) : 0;
      for (var i = 0; i < w; i++) {
        var tx = w > 1 ? i / (w - 1) : 0, o = (j * w + i) * 4;
        for (var c = 0; c < 3; c++) d[o + c] = ((E.L[c] * (1 - tx) + E.R[c] * tx) + (E.T[c] * (1 - ty) + E.B[c] * ty)) / 2;
        d[o + 3] = 255;
      }
    }
    ctx.putImageData(im, x, y);
  }

  /* ---------- creating objects ---------- */
  function newObj(p) {
    return Object.assign({ id: S.uid++, x: 0, y: 0, size: 24, text: '', color: '#141414', family: 'auto', bold: false, italic: false, underline: false,
      cover: null, useCover: false, coverAuto: true, coverColor: '#ffffff', edges: null }, p || {});
  }
  // Rewrite the existing ink inside rc (an OCR word, or an area chosen by the user), keeping its size, weight, colour and place.
  async function editWord(wb) { return startRewrite({ x: wb.x, y: wb.y, w: wb.w, h: wb.h }, wb.text); }
  async function startRewrite(rc, text) {
    await loadFonts();
    var edges = edgeColors(S.bctx, rc), bg = avgColor(edges), a = analyse(S.bctx, rc, bg), ink = a.ink;
    var o = newObj({ text: text, color: hex(a.color[0], a.color[1], a.color[2]), bold: a.density > 0.36, cover: { x: ink.x - 1, y: ink.y - 1, w: ink.w + 2, h: ink.h + 2 },
      useCover: true, coverAuto: true, coverColor: hex(bg[0], bg[1], bg[2]), edges: edgeColors(S.bctx, { x: ink.x - 1, y: ink.y - 1, w: ink.w + 2, h: ink.h + 2 }) });
    // size: make the original text exactly as wide as the original ink
    var c = S.ctx; c.save(); setFont(c, o, 100); var w100 = text ? c.measureText(text).width : 0; c.restore();
    o.size = w100 > 0 ? clamp(ink.w / w100 * 100, 6, 800) : clamp(ink.h / 0.72, 6, 800);
    var hasDesc = /[gjpqyQ,;()\[\]{}|]/.test(text);
    o.x = ink.x; o.y = ink.y + ink.h - (hasDesc ? o.size * 0.21 : 0);
    openEditor(o, true);
  }
  function newTextAt(p) {
    loadFonts().then(function () {
      var size = Math.max(16, Math.round(S.base.width / 22));
      var o = newObj({ x: p.x, y: p.y, size: size, text: 'Text', color: '#141414' });
      openEditor(o, true, true);
    });
  }

  /* ---------- editor sheet ---------- */
  function openEditor(o, isNew, brandNew) {
    S.ed = { pre: snapshot(), backup: isNew ? null : clone(o), isNew: isNew, id: o.id };
    if (isNew) S.objs.push(o);
    S.sel = o.id; fillSheet(o, !!o.cover);
    $('ie-sheet-title').textContent = brandNew ? 'Add text' : 'Edit text';
    $('ie-sheet').hidden = false; render();
    setTimeout(function () { $('ie-tx').focus(); $('ie-tx').select(); }, 60);
  }
  function fillSheet(o, hasCover) {
    $('ie-tx').value = o.text; $('ie-size').value = Math.round(o.size); $('ie-family').value = o.family; $('ie-color').value = o.color;
    $('ie-bold').checked = o.bold; $('ie-italic').checked = o.italic; $('ie-ul').checked = o.underline;
    $('ie-cover').checked = !!o.useCover; $('ie-cover').disabled = !hasCover;
    $('ie-bgauto').checked = o.coverAuto; $('ie-bgcolor').value = o.coverColor; $('ie-bgauto').disabled = !hasCover; $('ie-bgcolor').disabled = !hasCover;
  }
  function liveEdit() {
    var o = selObj(); if (!o || !S.ed) return;
    o.text = $('ie-tx').value; o.size = clamp(+$('ie-size').value || o.size, 4, 999); o.family = $('ie-family').value; o.color = $('ie-color').value;
    o.bold = $('ie-bold').checked; o.italic = $('ie-italic').checked; o.underline = $('ie-ul').checked;
    o.useCover = !!o.cover && $('ie-cover').checked; o.coverAuto = $('ie-bgauto').checked; o.coverColor = $('ie-bgcolor').value;
    render();
  }
  ['ie-tx', 'ie-size', 'ie-color', 'ie-bgcolor', 'ie-bgauto', 'ie-cover', 'ie-family', 'ie-bold', 'ie-italic', 'ie-ul'].forEach(function (id) {
    var el = $(id); el.addEventListener('input', liveEdit); el.addEventListener('change', liveEdit);
  });
  function closeEditor(keep) {
    var E = S.ed; if (!E) return;
    if (keep) { pushUndo(E.pre); dropWordsIn(selObj()); }
    else {
      if (E.isNew) { S.objs = S.objs.filter(function (x) { return x.id !== E.id; }); S.sel = null; }
      else { for (var i = 0; i < S.objs.length; i++) if (S.objs[i].id === E.id) S.objs[i] = E.backup; }
    }
    S.ed = null; $('ie-sheet').hidden = true; render();
  }
  function dropWordsIn(o) {
    if (!o || !o.cover) return; var rc = o.cover;
    function inside(b) { var cx = b.x + b.w / 2, cy = b.y + b.h / 2; return cx >= rc.x && cx <= rc.x + rc.w && cy >= rc.y && cy <= rc.y + rc.h; }
    S.words = S.words.filter(function (b) { return !inside(b); }); S.lines = S.lines.filter(function (b) { return !inside(b); });
  }
  $('ie-apply').onclick = function () { closeEditor(true); };
  $('ie-cancel').onclick = function () { closeEditor(false); };
  $('ie-bigger').onclick = function () { $('ie-size').value = Math.round((+$('ie-size').value || 12) * 1.08 + 1); liveEdit(); };
  $('ie-smaller').onclick = function () { $('ie-size').value = Math.max(4, Math.round((+$('ie-size').value || 12) / 1.08 - 1)); liveEdit(); };

  /* ---------- selected-object bar ---------- */
  $('ie-o-edit').onclick = function () { var o = selObj(); if (o) openEditor(o, false); };
  $('ie-o-big').onclick = function () { var o = selObj(); if (!o) return; pushUndo(); o.size = clamp(o.size * 1.1, 6, 800); render(); };
  $('ie-o-sm').onclick = function () { var o = selObj(); if (!o) return; pushUndo(); o.size = clamp(o.size / 1.1, 6, 800); render(); };
  $('ie-o-dup').onclick = function () {
    var o = selObj(); if (!o) return; pushUndo(); var c = clone(o); c.id = S.uid++; c.cover = null; c.useCover = false; c.edges = null; c.y += o.size * 1.3; S.objs.push(c); S.sel = c.id; render();
  };
  $('ie-o-del').onclick = function () { var o = selObj(); if (!o) return; pushUndo(); S.objs = S.objs.filter(function (x) { return x.id !== o.id; }); S.sel = null; render(); };

  /* ---------- area actions ---------- */
  function bake() {
    if (!S.objs.length) return;
    var c = copyCanvas(S.cv); S.base = c; S.bctx = c.getContext('2d', { willReadFrequently: true }); S.objs = []; S.sel = null;
  }
  $('ie-area-edit').onclick = function () {
    if (!S.area) return; var a = S.area;
    var inside = S.words.filter(function (b) { var cx = b.x + b.w / 2, cy = b.y + b.h / 2; return cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h; });
    inside.sort(function (p, q) { return Math.abs(p.y - q.y) > Math.min(p.h, q.h) / 2 ? p.y - q.y : p.x - q.x; });
    var rc = { x: a.x, y: a.y, w: a.w, h: a.h }; S.area = null; S.tool = 'tap'; updateUi();
    startRewrite(rc, inside.map(function (b) { return b.text; }).join(' '));
  };
  $('ie-area-del').onclick = function () {
    if (!S.area) return; var a = S.area; pushUndo(); bake();
    var nb = copyCanvas(S.base), nx = nb.getContext('2d', { willReadFrequently: true }); paintBg(nx, a, 'auto', null, edgeColors(S.bctx, a));
    S.base = nb; S.bctx = nx; dropWordsIn({ cover: a }); S.area = null; render();
  };
  $('ie-area-crop').onclick = function () {
    if (!S.area) return; var a = S.area, x = Math.round(a.x), y = Math.round(a.y), w = Math.round(a.w), h = Math.round(a.h);
    pushUndo(); bake(); render();
    var c = newCanvas(w, h); c.getContext('2d').drawImage(S.base, x, y, w, h, 0, 0, w, h);
    S.base = c; S.bctx = c.getContext('2d', { willReadFrequently: true }); S.words = []; S.lines = []; S.area = null; mountCanvas(); fit(); render();
    toast('Cropped. Scan the text again to edit words.', 3500);
  };

  /* ---------- resize / rotate / flip (these bake the text into the picture) ---------- */
  var rz = { ratio: 1 };
  function openResize() {
    rz.ratio = S.base.width / S.base.height; $('ie-rw').value = S.base.width; $('ie-rh').value = S.base.height; $('ie-lock').checked = true;
    $('ie-orig').textContent = 'Now: ' + S.base.width + ' × ' + S.base.height + ' px'; $('ie-rz').hidden = false;
  }
  $('ie-rw').addEventListener('input', function () { if ($('ie-lock').checked) $('ie-rh').value = Math.max(1, Math.round($('ie-rw').value / rz.ratio)); });
  $('ie-rh').addEventListener('input', function () { if ($('ie-lock').checked) $('ie-rw').value = Math.max(1, Math.round($('ie-rh').value * rz.ratio)); });
  document.querySelectorAll('[data-pct]').forEach(function (b) {
    b.onclick = function () { var p = +b.dataset.pct / 100; $('ie-rw').value = Math.round(S.base.width * p); $('ie-rh').value = Math.round(S.base.height * p); };
  });
  function resample(src, w, h) {
    var cur = src;
    while (cur.width / 2 >= w && cur.height / 2 >= h) { var half = newCanvas(Math.round(cur.width / 2), Math.round(cur.height / 2)), hx = half.getContext('2d'); hx.imageSmoothingQuality = 'high'; hx.drawImage(cur, 0, 0, half.width, half.height); cur = half; }
    var out = newCanvas(w, h), ox = out.getContext('2d'); ox.imageSmoothingEnabled = true; ox.imageSmoothingQuality = 'high'; ox.drawImage(cur, 0, 0, w, h); return out;
  }
  function replaceBase(c, scaleX, scaleY) {
    S.base = c; S.bctx = c.getContext('2d', { willReadFrequently: true });
    if (scaleX) { S.words.forEach(function (b) { b.x *= scaleX; b.w *= scaleX; b.y *= scaleY; b.h *= scaleY; }); S.lines.forEach(function (b) { b.x *= scaleX; b.w *= scaleX; b.y *= scaleY; b.h *= scaleY; }); }
    else { S.words = []; S.lines = []; }
    S.area = null; mountCanvas(); fit(); render();
  }
  $('ie-rz-ok').onclick = function () {
    var w = Math.round(+$('ie-rw').value), h = Math.round(+$('ie-rh').value);
    if (!(w >= 1 && h >= 1) || w > 12000 || h > 12000) { toast('Enter a width and height between 1 and 12000.', 3500); return; }
    pushUndo(); bake(); render(); var kx = w / S.base.width, ky = h / S.base.height;
    replaceBase(resample(S.base, w, h), kx, ky); $('ie-rz').hidden = true;
  };
  $('ie-rz-cancel').onclick = function () { $('ie-rz').hidden = true; };
  function rotate(dir) {
    pushUndo(); bake(); render(); var c = newCanvas(S.base.height, S.base.width), x = c.getContext('2d');
    x.translate(c.width / 2, c.height / 2); x.rotate(dir * Math.PI / 2); x.drawImage(S.base, -S.base.width / 2, -S.base.height / 2); replaceBase(c);
  }
  function flip() {
    pushUndo(); bake(); render(); var c = newCanvas(S.base.width, S.base.height), x = c.getContext('2d'); x.translate(c.width, 0); x.scale(-1, 1); x.drawImage(S.base, 0, 0); replaceBase(c);
  }

  /* ---------- export ---------- */
  function blobOf(type) { var keep = S.sel; S.sel = null; drawOverlay(); S.sel = keep; return new Promise(function (res) { S.cv.toBlob(res, type, 0.92); }); }
  async function exportAs(type) {
    var ext = type === 'image/png' ? 'png' : 'jpg', b = await blobOf(type);
    $('ie-save-menu').hidden = true;
    if (!b) { toast('Could not create the image.', 3500); return; }
    var u8 = new Uint8Array(await b.arrayBuffer());
    if (hooks().save) await hooks().save(S.name + '-edited.' + ext, u8);
  }
  $('ie-share').onclick = async function () {
    var b = await blobOf('image/png'); $('ie-save-menu').hidden = true; if (!b) return;
    var u8 = new Uint8Array(await b.arrayBuffer()); if (hooks().share) await hooks().share(S.name + '-edited.png', u8);
  };
  $('ie-png').onclick = function () { exportAs('image/png'); };
  $('ie-jpg').onclick = function () { exportAs('image/jpeg'); };
  $('ie-pdf').onclick = async function () {
    var b = await blobOf('image/png'); $('ie-save-menu').hidden = true; if (!b) return;
    if (hooks().toPdf) await hooks().toPdf(new File([b], S.name + '-edited.png', { type: 'image/png' }));
  };

  /* ---------- wiring ---------- */
  $('ie-file').addEventListener('change', function (ev) { var f = ev.target.files && ev.target.files[0]; ev.target.value = ''; if (f) IE.open(f); });
  $('ie-close').onclick = function () {
    if (S.undo.length && !confirm('Close the image editor? Your changes will be lost unless you saved them.')) return;
    $('imged').hidden = true; document.body.classList.remove('ie-open'); S.cv = null; S.objs = []; S.undo = [];
  };
  $('ie-undo').onclick = function () { var st = S.undo.pop(); if (!st) return; restore(st); };
  $('ie-scan').onclick = function () { IE.scan(); };
  $('ie-gran').onclick = function () { S.gran = S.gran === 'words' ? 'lines' : 'words'; drawOverlay(); updateUi(); };
  $('ie-t-tap').onclick = function () { setTool('tap'); };
  $('ie-t-area').onclick = function () { setTool('area'); toast('Drag on the picture to choose an area.', 2800); };
  $('ie-t-add').onclick = function () { setTool('add'); toast('Tap where the new text should go.', 2800); };
  $('ie-resize').onclick = openResize;
  $('ie-rotl').onclick = function () { rotate(-1); };
  $('ie-rotr').onclick = function () { rotate(1); };
  $('ie-flip').onclick = flip;
  function zoomBy(k) { var st = $('ie-stage'), cx = st.clientWidth / 2, cy = st.clientHeight / 2, r = S.ov.getBoundingClientRect(), sr = st.getBoundingClientRect();
    var px = (sr.left + cx - r.left) / S.zoom, py = (sr.top + cy - r.top) / S.zoom; S.zoom = clamp(S.zoom * k, 0.05, 8); applyZoom();
    var r2 = S.ov.getBoundingClientRect(); st.scrollLeft += (r2.left + px * S.zoom) - (sr.left + cx); st.scrollTop += (r2.top + py * S.zoom) - (sr.top + cy); drawOverlay(); }
  $('ie-zin').onclick = function () { zoomBy(1.3); };
  $('ie-zout').onclick = function () { zoomBy(1 / 1.3); };
  $('ie-zfit').onclick = function () { fit(); drawOverlay(); };
  $('ie-save').onclick = function () { $('ie-save-menu').hidden = !$('ie-save-menu').hidden; };
})();
