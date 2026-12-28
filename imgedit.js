/* Image editor: scan the words in a picture (OCR), rewrite them, change their size, resize / crop / rotate the picture. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var IE = window.IE = {};
  var S = { cv: null, ctx: null, ov: null, octx: null, undo: [], words: [], lines: [], gran: 'words', tool: 'tap', zoom: 1,
    name: 'image', area: null, worker: null, workerLang: '', ed: null, drag: null, fontsReady: null };
  var TAMIL_RE = /[\u0B80-\u0BFF]/;

  function toast(m, ms) { if (typeof window.toast === 'function') window.toast(m, ms); }
  function hooks() { return window.IEHooks || {}; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function hex(r, g, b) { return '#' + [r, g, b].map(function (v) { v = clamp(Math.round(v), 0, 255); return (v < 16 ? '0' : '') + v.toString(16); }).join(''); }
  function unhex(h) { var n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function newCanvas(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function copyCanvas(c) { var n = newCanvas(c.width, c.height); n.getContext('2d').drawImage(c, 0, 0); return n; }

  /* ---------- fonts (Tamil) ---------- */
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
  var FAMILIES = {
    sans: 'Arial, Helvetica, sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"Courier New", monospace',
    tamil: 'NotoSansTamilApp, Arial, sans-serif'
  };
  function familyFor(sel, text) { if (sel === 'auto') return TAMIL_RE.test(text) ? FAMILIES.tamil : FAMILIES.sans; return FAMILIES[sel] || FAMILIES.sans; }

  /* ---------- opening ---------- */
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
      setCanvas(c); S.undo = []; S.words = []; S.lines = []; S.area = null;
      $('imged').hidden = false; document.body.classList.add('ie-open');
      setTool('tap'); fit(); drawOverlay(); updateUi();
      loadFonts();
      toast('Tap "Scan text" to find the words, or use "Select area".', 4200);
    } catch (e) { console.error(e); toast('Could not open that image.', 4000); }
  };
  function setCanvas(c) {
    S.cv = c; S.ctx = c.getContext('2d', { willReadFrequently: true });
    var stage = $('ie-canvaswrap'); stage.innerHTML = '';
    c.className = 'ie-main'; stage.appendChild(c);
    S.ov = newCanvas(c.width, c.height); S.ov.className = 'ie-ov'; stage.appendChild(S.ov); S.octx = S.ov.getContext('2d');
    bindOverlay(); applyZoom();
  }
  function fit() {
    var wrap = $('ie-stage'), avail = Math.max(200, wrap.clientWidth - 16);
    S.zoom = Math.min(1, avail / S.cv.width); applyZoom();
  }
  function applyZoom() {
    if (!S.cv) return;
    var w = Math.round(S.cv.width * S.zoom), h = Math.round(S.cv.height * S.zoom);
    [S.cv, S.ov].forEach(function (c) { c.style.width = w + 'px'; c.style.height = h + 'px'; });
    $('ie-zoomlbl').textContent = Math.round(S.zoom * 100) + '%';
  }
  function pushUndo() { S.undo.push(copyCanvas(S.cv)); if (S.undo.length > 8) S.undo.shift(); updateUi(); }
  function updateUi() {
    $('ie-undo').disabled = !S.undo.length;
    $('ie-gran').textContent = S.gran === 'words' ? 'Words' : 'Lines';
    $('ie-scaninfo').textContent = S.words.length ? (S.words.length + ' words found') : 'No scan yet';
    ['tap', 'area', 'add'].forEach(function (t) { $('ie-t-' + t).setAttribute('aria-pressed', S.tool === t ? 'true' : 'false'); });
    $('ie-areabar').hidden = !S.area;
  }
  function setTool(t) { S.tool = t; if (t !== 'area') S.area = null; S.ov && (S.ov.style.touchAction = t === 'area' ? 'none' : 'auto'); drawOverlay(); updateUi(); }

  /* ---------- overlay: boxes + selection ---------- */
  function drawOverlay() {
    if (!S.octx) return;
    var o = S.octx, lw = Math.max(2, 2 / S.zoom);
    o.clearRect(0, 0, S.ov.width, S.ov.height);
    if (S.tool === 'tap') {
      var list = S.gran === 'words' ? S.words : S.lines;
      o.lineWidth = lw; o.strokeStyle = 'rgba(15,139,141,.95)'; o.fillStyle = 'rgba(15,139,141,.14)';
      list.forEach(function (b) { o.fillRect(b.x, b.y, b.w, b.h); o.strokeRect(b.x, b.y, b.w, b.h); });
    }
    if (S.area) {
      o.lineWidth = lw; o.setLineDash([lw * 4, lw * 3]); o.strokeStyle = '#f5a623'; o.fillStyle = 'rgba(245,166,35,.16)';
      o.fillRect(S.area.x, S.area.y, S.area.w, S.area.h); o.strokeRect(S.area.x, S.area.y, S.area.w, S.area.h); o.setLineDash([]);
    }
  }
  function pt(ev) {
    var r = S.ov.getBoundingClientRect();
    return { x: clamp((ev.clientX - r.left) * S.ov.width / r.width, 0, S.ov.width), y: clamp((ev.clientY - r.top) * S.ov.height / r.height, 0, S.ov.height) };
  }
  function bindOverlay() {
    var ov = S.ov, down = null;
    ov.addEventListener('pointerdown', function (ev) {
      down = { p: pt(ev), sx: ev.clientX, sy: ev.clientY, moved: false };
      if (S.tool === 'area') { try { ov.setPointerCapture(ev.pointerId); } catch (e) { } S.area = null; }
    });
    ov.addEventListener('pointermove', function (ev) {
      if (!down) return;
      if (Math.abs(ev.clientX - down.sx) + Math.abs(ev.clientY - down.sy) > 8) down.moved = true;
      if (S.tool === 'area' && down.moved) {
        var p = pt(ev), a = down.p;
        S.area = { x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), w: Math.abs(p.x - a.x), h: Math.abs(p.y - a.y) };
        drawOverlay();
      }
    });
    function end(ev) {
      if (!down) return; var d = down; down = null;
      if (S.tool === 'area') { if (S.area && (S.area.w < 6 || S.area.h < 6)) S.area = null; drawOverlay(); updateUi(); return; }
      if (d.moved) return;
      var p = pt(ev);
      if (S.tool === 'add') { openEditor({ x: p.x, y: p.y, w: Math.min(S.cv.width * 0.5, 600), h: Math.max(30, Math.round(S.cv.height * 0.05)) }, '', true); return; }
      var list = S.gran === 'words' ? S.words : S.lines, hit = null;
      list.forEach(function (b) { if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h && (!hit || b.w * b.h < hit.w * hit.h)) hit = b; });
      if (hit) openEditor({ x: hit.x, y: hit.y, w: hit.w, h: hit.h }, hit.text, false);
      else toast(S.words.length ? 'No word here. Use "Select area" to choose it yourself.' : 'Tap "Scan text" first, or use "Select area".', 3200);
    }
    ov.addEventListener('pointerup', end);
    ov.addEventListener('pointercancel', function () { down = null; });
  }

  /* ---------- OCR ---------- */
  function abs(p) { return new URL(p, location.href).href; }
  async function getWorker(lang) {
    if (typeof Tesseract === 'undefined') throw new Error('The text scanner is not included in this build.');
    if (S.worker && S.workerLang === lang) return S.worker;
    if (S.worker) { try { await S.worker.terminate(); } catch (e) { } S.worker = null; }
    S.worker = await Tesseract.createWorker(lang, 1, {
      workerPath: abs('lib/tess/worker.min.js'), corePath: abs('lib/tess/core/'), langPath: abs('lib/tess/lang/'),
      workerBlobURL: false, gzip: true,
      logger: function (m) { if (m && m.status) $('busy-msg').textContent = 'Scanning… ' + m.status + (m.progress ? ' ' + Math.round(m.progress * 100) + '%' : ''); }
    });
    S.workerLang = lang; return S.worker;
  }
  function box(bb, text, conf) {
    if (!bb) return null; var x0 = bb.x0, y0 = bb.y0, x1 = bb.x1, y1 = bb.y1;
    var pad = 2; return { x: Math.max(0, x0 - pad), y: Math.max(0, y0 - pad), w: (x1 - x0) + pad * 2, h: (y1 - y0) + pad * 2, text: text, conf: conf };
  }
  IE.scan = async function () {
    if (!S.cv) return;
    var lang = $('ie-lang').value;
    $('busy').hidden = false; $('busy-msg').textContent = 'Preparing the text scanner…';
    try {
      var w = await getWorker(lang);
      $('busy-msg').textContent = 'Scanning…';
      var r = await w.recognize(S.cv, {}, { blocks: true }), d = r.data, lines = [];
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
      toast(W.length ? 'Found ' + W.length + ' words. Tap one to edit it.' : 'No text found. Use "Select area" to choose the text yourself.', 4000);
    } catch (e) {
      console.error(e); toast('Scan failed: ' + ((e && e.message) || e) + ' You can still use "Select area".', 6000);
    } finally { $('busy').hidden = true; }
  };

  /* ---------- background painting + colours ---------- */
  function strip(ctx, x, y, w, h) {
    var W = ctx.canvas.width, H = ctx.canvas.height;
    x = clamp(Math.round(x), 0, W - 1); y = clamp(Math.round(y), 0, H - 1); w = clamp(Math.round(w), 1, W - x); h = clamp(Math.round(h), 1, H - y);
    var d = ctx.getImageData(x, y, w, h).data, r = 0, g = 0, b = 0, n = d.length / 4;
    for (var i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    return [r / n, g / n, b / n];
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
  function guessTextColor(ctx, rc, bg) {
    var x = clamp(Math.round(rc.x), 0, ctx.canvas.width - 1), y = clamp(Math.round(rc.y), 0, ctx.canvas.height - 1);
    var w = clamp(Math.round(rc.w), 1, ctx.canvas.width - x), h = clamp(Math.round(rc.h), 1, ctx.canvas.height - y);
    var d = ctx.getImageData(x, y, w, h).data, best = 0, arr = [];
    for (var i = 0; i < d.length; i += 4) {
      var dist = Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]);
      arr.push([dist, d[i], d[i + 1], d[i + 2]]); if (dist > best) best = dist;
    }
    if (best < 90) return (bg[0] + bg[1] + bg[2]) / 3 > 128 ? [20, 20, 20] : [240, 240, 240];
    var r = 0, g = 0, b = 0, n = 0;
    arr.forEach(function (a) { if (a[0] > best * 0.7) { r += a[1]; g += a[2]; b += a[3]; n++; } });
    return [r / n, g / n, b / n];
  }
  function paintBg(ctx, rc, mode, solid, edges) {
    var pad = 2, x = Math.max(0, Math.floor(rc.x - pad)), y = Math.max(0, Math.floor(rc.y - pad));
    var w = Math.min(ctx.canvas.width - x, Math.ceil(rc.w + pad * 2)), h = Math.min(ctx.canvas.height - y, Math.ceil(rc.h + pad * 2));
    if (w < 1 || h < 1) return;
    if (mode === 'solid') { ctx.fillStyle = solid; ctx.fillRect(x, y, w, h); return; }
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

  /* ---------- text drawing ---------- */
  function drawText(ctx, rc, o) {
    var lines = String(o.text).split('\n'), size = o.size, fam = familyFor(o.family, o.text);
    var style = (o.italic ? 'italic ' : '') + (o.bold ? 'bold ' : '');
    ctx.save(); ctx.font = style + size + 'px ' + fam;
    if (o.fit) {
      var mx = 0; lines.forEach(function (l) { mx = Math.max(mx, ctx.measureText(l).width); });
      if (mx > rc.w && mx > 0) { size = Math.max(6, size * rc.w / mx); ctx.font = style + size + 'px ' + fam; }
    }
    ctx.fillStyle = o.color; ctx.textBaseline = 'alphabetic';
    var lh = size * 1.2, total = lh * lines.length, top = lines.length === 1 ? rc.y + (rc.h - size) / 2 : rc.y;
    lines.forEach(function (l, i) {
      var w = ctx.measureText(l).width, x = rc.x;
      if (o.align === 'center') x = rc.x + (rc.w - w) / 2; else if (o.align === 'right') x = rc.x + rc.w - w;
      var base = top + size * 0.82 + i * lh; ctx.fillText(l, x, base);
      if (o.underline) { ctx.fillRect(x, base + size * 0.1, w, Math.max(1, size / 14)); }
    });
    ctx.restore();
  }

  /* ---------- editor sheet ---------- */
  async function openEditor(rc, text, isNew) {
    await loadFonts();
    var snap = copyCanvas(S.cv), edges = edgeColors(S.ctx, rc), bg = avgColor(edges);
    var tc = isNew ? [20, 20, 20] : guessTextColor(S.ctx, rc, bg);
    S.ed = { rc: rc, snap: snap, edges: edges, isNew: isNew };
    $('ie-tx').value = text;
    $('ie-size').value = Math.max(8, Math.round(isNew ? rc.h * 0.7 : rc.h * 0.78));
    $('ie-color').value = hex(tc[0], tc[1], tc[2]);
    $('ie-bgcolor').value = hex(bg[0], bg[1], bg[2]);
    $('ie-bgauto').checked = true; $('ie-cover').checked = !isNew; $('ie-fit').checked = !isNew;
    $('ie-family').value = 'auto'; $('ie-bold').checked = false; $('ie-italic').checked = false; $('ie-ul').checked = false; $('ie-align').value = 'left';
    $('ie-sheet').hidden = false; $('ie-sheet-title').textContent = isNew ? 'Add text' : 'Edit text';
    $('ie-delete').hidden = isNew; preview();
    setTimeout(function () { $('ie-tx').focus(); $('ie-tx').select(); }, 50);
  }
  function edOpts() {
    return { text: $('ie-tx').value, size: Math.max(4, +$('ie-size').value || 12), color: $('ie-color').value, family: $('ie-family').value,
      bold: $('ie-bold').checked, italic: $('ie-italic').checked, underline: $('ie-ul').checked, align: $('ie-align').value, fit: $('ie-fit').checked };
  }
  function preview(deleteOnly) {
    var E = S.ed; if (!E) return;
    S.ctx.drawImage(E.snap, 0, 0);
    if ($('ie-cover').checked || deleteOnly) paintBg(S.ctx, E.rc, $('ie-bgauto').checked ? 'auto' : 'solid', $('ie-bgcolor').value, E.edges);
    if (!deleteOnly && $('ie-tx').value) drawText(S.ctx, E.rc, edOpts());
  }
  function closeEditor(keep) {
    var E = S.ed; if (!E) return;
    if (!keep) S.ctx.drawImage(E.snap, 0, 0);
    else { S.undo.push(E.snap); if (S.undo.length > 8) S.undo.shift(); dropBoxesIn(E.rc); }
    S.ed = null; $('ie-sheet').hidden = true; S.area = null; drawOverlay(); updateUi();
  }
  function dropBoxesIn(rc) {
    function inside(b) { var cx = b.x + b.w / 2, cy = b.y + b.h / 2; return cx >= rc.x && cx <= rc.x + rc.w && cy >= rc.y && cy <= rc.y + rc.h; }
    S.words = S.words.filter(function (b) { return !inside(b); }); S.lines = S.lines.filter(function (b) { return !inside(b); });
  }
  ['ie-tx', 'ie-size', 'ie-color', 'ie-bgcolor', 'ie-bgauto', 'ie-cover', 'ie-fit', 'ie-family', 'ie-bold', 'ie-italic', 'ie-ul', 'ie-align'].forEach(function (id) {
    var el = $(id); if (!el) return; el.addEventListener('input', function () { preview(); }); el.addEventListener('change', function () { preview(); });
  });
  $('ie-apply').onclick = function () { closeEditor(true); };
  $('ie-cancel').onclick = function () { closeEditor(false); };
  $('ie-delete').onclick = function () { $('ie-tx').value = ''; $('ie-cover').checked = true; preview(true); closeEditor(true); };
  $('ie-bigger').onclick = function () { $('ie-size').value = Math.round((+$('ie-size').value || 12) * 1.1 + 1); preview(); };
  $('ie-smaller').onclick = function () { $('ie-size').value = Math.max(4, Math.round((+$('ie-size').value || 12) / 1.1 - 1)); preview(); };

  /* ---------- area actions ---------- */
  $('ie-area-edit').onclick = function () {
    if (!S.area) return; var a = S.area;
    var inside = S.words.filter(function (b) { var cx = b.x + b.w / 2, cy = b.y + b.h / 2; return cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h; });
    inside.sort(function (p, q) { return Math.abs(p.y - q.y) > Math.min(p.h, q.h) / 2 ? p.y - q.y : p.x - q.x; });
    openEditor({ x: a.x, y: a.y, w: a.w, h: a.h }, inside.map(function (b) { return b.text; }).join(' '), false);
  };
  $('ie-area-del').onclick = function () {
    if (!S.area) return; var a = S.area; pushUndo();
    paintBg(S.ctx, a, 'auto', null, edgeColors(S.ctx, a)); dropBoxesIn(a); S.area = null; drawOverlay(); updateUi();
  };
  $('ie-area-crop').onclick = function () {
    if (!S.area) return; var a = S.area, x = Math.round(a.x), y = Math.round(a.y), w = Math.round(a.w), h = Math.round(a.h);
    pushUndo(); var c = newCanvas(w, h); c.getContext('2d').drawImage(S.cv, x, y, w, h, 0, 0, w, h);
    S.words = []; S.lines = []; S.area = null; setCanvas(c); fit(); drawOverlay(); updateUi(); toast('Cropped. Scan the text again to edit words.', 3500);
  };

  /* ---------- resize / rotate ---------- */
  var rz = { lock: true, ratio: 1 };
  function openResize() {
    rz.ratio = S.cv.width / S.cv.height; $('ie-rw').value = S.cv.width; $('ie-rh').value = S.cv.height; $('ie-lock').checked = true;
    $('ie-orig').textContent = 'Now: ' + S.cv.width + ' × ' + S.cv.height + ' px'; $('ie-rz').hidden = false;
  }
  $('ie-rw').addEventListener('input', function () { if ($('ie-lock').checked) $('ie-rh').value = Math.max(1, Math.round($('ie-rw').value / rz.ratio)); });
  $('ie-rh').addEventListener('input', function () { if ($('ie-lock').checked) $('ie-rw').value = Math.max(1, Math.round($('ie-rh').value * rz.ratio)); });
  document.querySelectorAll('[data-pct]').forEach(function (b) {
    b.onclick = function () { var p = +b.dataset.pct / 100; $('ie-rw').value = Math.round(S.cv.width * p); $('ie-rh').value = Math.round(S.cv.height * p); };
  });
  function resample(src, w, h) {
    var cur = src;
    while (cur.width / 2 >= w && cur.height / 2 >= h) { var half = newCanvas(Math.round(cur.width / 2), Math.round(cur.height / 2)), hx = half.getContext('2d'); hx.imageSmoothingQuality = 'high'; hx.drawImage(cur, 0, 0, half.width, half.height); cur = half; }
    var out = newCanvas(w, h), ox = out.getContext('2d'); ox.imageSmoothingEnabled = true; ox.imageSmoothingQuality = 'high'; ox.drawImage(cur, 0, 0, w, h); return out;
  }
  $('ie-rz-ok').onclick = function () {
    var w = Math.round(+$('ie-rw').value), h = Math.round(+$('ie-rh').value);
    if (!(w >= 1 && h >= 1) || w > 12000 || h > 12000) { toast('Enter a width and height between 1 and 12000.', 3500); return; }
    pushUndo(); var kx = w / S.cv.width, ky = h / S.cv.height, c = resample(S.cv, w, h);
    S.words.forEach(function (b) { b.x *= kx; b.w *= kx; b.y *= ky; b.h *= ky; }); S.lines.forEach(function (b) { b.x *= kx; b.w *= kx; b.y *= ky; b.h *= ky; });
    S.area = null; setCanvas(c); fit(); drawOverlay(); updateUi(); $('ie-rz').hidden = true;
  };
  $('ie-rz-cancel').onclick = function () { $('ie-rz').hidden = true; };
  function rotate(dir) {
    pushUndo(); var c = newCanvas(S.cv.height, S.cv.width), x = c.getContext('2d');
    x.translate(c.width / 2, c.height / 2); x.rotate(dir * Math.PI / 2); x.drawImage(S.cv, -S.cv.width / 2, -S.cv.height / 2);
    S.words = []; S.lines = []; S.area = null; setCanvas(c); fit(); drawOverlay(); updateUi();
  }
  function flip() {
    pushUndo(); var c = newCanvas(S.cv.width, S.cv.height), x = c.getContext('2d'); x.translate(c.width, 0); x.scale(-1, 1); x.drawImage(S.cv, 0, 0);
    S.words = []; S.lines = []; S.area = null; setCanvas(c); applyZoom(); drawOverlay(); updateUi();
  }

  /* ---------- export ---------- */
  function blobOf(type) { return new Promise(function (res) { S.cv.toBlob(res, type, 0.92); }); }
  async function exportAs(type) {
    var ext = type === 'image/png' ? 'png' : 'jpg', b = await blobOf(type);
    if (!b) { toast('Could not create the image.', 3500); return; }
    var u8 = new Uint8Array(await b.arrayBuffer());
    if (hooks().save) await hooks().save(S.name + '-edited.' + ext, u8);
  }
  $('ie-png').onclick = function () { exportAs('image/png'); };
  $('ie-jpg').onclick = function () { exportAs('image/jpeg'); };
  $('ie-pdf').onclick = async function () {
    var b = await blobOf('image/png'); if (!b) return;
    if (hooks().toPdf) { $('ie-save-menu').hidden = true; await hooks().toPdf(new File([b], S.name + '-edited.png', { type: 'image/png' })); }
  };

  /* ---------- wiring ---------- */
  $('ie-file').addEventListener('change', function (ev) { var f = ev.target.files && ev.target.files[0]; ev.target.value = ''; if (f) IE.open(f); });
  $('ie-close').onclick = function () {
    if (S.undo.length && !confirm('Close the image editor? Your changes will be lost unless you saved them.')) return;
    $('imged').hidden = true; document.body.classList.remove('ie-open'); S.cv = null;
  };
  $('ie-undo').onclick = function () {
    var c = S.undo.pop(); if (!c) return;
    if (c.width !== S.cv.width || c.height !== S.cv.height) { S.words = []; S.lines = []; setCanvas(c); fit(); } else { S.ctx.drawImage(c, 0, 0); }
    drawOverlay(); updateUi();
  };
  $('ie-scan').onclick = function () { IE.scan(); };
  $('ie-gran').onclick = function () { S.gran = S.gran === 'words' ? 'lines' : 'words'; drawOverlay(); updateUi(); };
  $('ie-t-tap').onclick = function () { setTool('tap'); };
  $('ie-t-area').onclick = function () { setTool('area'); toast('Drag on the picture to choose an area.', 2800); };
  $('ie-t-add').onclick = function () { setTool('add'); toast('Tap where the new text should go.', 2800); };
  $('ie-resize').onclick = openResize;
  $('ie-rotl').onclick = function () { rotate(-1); };
  $('ie-rotr').onclick = function () { rotate(1); };
  $('ie-flip').onclick = flip;
  $('ie-zin').onclick = function () { S.zoom = Math.min(6, S.zoom * 1.25); applyZoom(); drawOverlay(); };
  $('ie-zout').onclick = function () { S.zoom = Math.max(0.05, S.zoom / 1.25); applyZoom(); drawOverlay(); };
  $('ie-zfit').onclick = function () { fit(); drawOverlay(); };
  $('ie-save').onclick = function () { $('ie-save-menu').hidden = !$('ie-save-menu').hidden; };
})();
