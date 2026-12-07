/* Export engine: builds PDFs from the page model using pdf-lib. */
(function () {
'use strict';
var PE = window.PE = window.PE || {};
var PL = window.PDFLib;
var MM = 72 / 25.4;

PE.PAPER = {
  A0: [2384, 3370], A1: [1684, 2384], A2: [1191, 1684], A3: [842, 1191], A4: [595, 842],
  A5: [420, 595], A6: [298, 420], B4: [709, 1001], B5: [499, 709],
  Letter: [612, 792], Legal: [612, 1008], Tabloid: [792, 1224],
  'Phone 9:16': [360, 640], 'Phone 9:19.5': [360, 780]
};
PE.MM = MM;

/* ---------- fonts ---------- */
var fontBytes = null;
PE.loadFonts = async function () {
  if (fontBytes) return fontBytes;
  var r = await fetch('tamil-regular.ttf'), b = await fetch('tamil-bold.ttf');
  if (!r.ok || !b.ok) throw new Error('Tamil font file could not be loaded');
  fontBytes = { regular: new Uint8Array(await r.arrayBuffer()), bold: new Uint8Array(await b.arrayBuffer()) };
  return fontBytes;
};
PE.setFontBytes = function (fb) { fontBytes = fb; };

var STD = {
  helv: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  courier: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique']
};

function Pool(doc) { this.doc = doc; this.cache = {}; this.fk = false; }
Pool.prototype.get = async function (kind, family, bold, italic) {
  var key = kind === 'T' ? 'T' + (bold ? 'b' : 'r') : family + (bold ? 'b' : '') + (italic ? 'i' : '');
  if (this.cache[key]) return this.cache[key];
  var f;
  if (kind === 'T') {
    if (!this.fk) { this.doc.registerFontkit(window.fontkit); this.fk = true; }
    var fb = await PE.loadFonts();
    f = await this.doc.embedFont(bold ? fb.bold : fb.regular, { subset: true });
  } else {
    var set = STD[family] || STD.helv;
    f = await this.doc.embedFont(PL.StandardFonts[set[bold && italic ? 3 : bold ? 1 : italic ? 2 : 0]]);
  }
  this.cache[key] = f;
  return f;
};
PE.Pool = Pool;

var STDRE = /^[\x20-\x7E\xA0-\xFF‘’“”–—•…€]$/;
var TAMILLATIN = { 0x2013: 1, 0x2014: 1, 0x2018: 1, 0x2019: 1, 0x201C: 1, 0x201D: 1, 0x2022: 1, 0x2026: 1 };
function cls(ch, fam) {
  var c = ch.codePointAt(0);
  if ((c >= 0xB80 && c <= 0xBFF) || c === 0x200C || c === 0x200D || c === 0x20B9) return 'T';
  if (fam === 'tamil' && ((c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF) || TAMILLATIN[c])) return 'T';
  if (STDRE.test(ch)) return 'S';
  return 'T';
}
PE.splitScript = function (str, fam) {
  var segs = [], chars = Array.from(str);
  chars.forEach(function (ch) {
    var space = ch === ' ' || ch === ' ';
    var k = space && segs.length ? segs[segs.length - 1].k : cls(ch, fam);
    if (segs.length && segs[segs.length - 1].k === k) segs[segs.length - 1].s += ch;
    else segs.push({ k: k, s: ch });
  });
  return segs;
};
PE.hasTamil = function (s) { return /[஀-௿]/.test(s); };

PE.hexToRgb = function (h) {
  h = (h || '#000000').replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  var n = parseInt(h, 16);
  if (isNaN(n)) n = 0;
  return PL.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/* Draw one line of text, handling Tamil/Latin runs. Returns width. */
PE.drawText = async function (pool, pg, str, x, y, size, o) {
  o = o || {};
  var ang = o.ang || 0, rad = ang * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
  var segs = PE.splitScript(str, o.family), cx = 0, color = o.color || PL.rgb(0, 0, 0);
  for (var i = 0; i < segs.length; i++) {
    var f = await pool.get(segs[i].k, o.family || 'helv', o.bold, o.italic);
    var t = segs[i].s, w = f.widthOfTextAtSize(t, size);
    if (t.trim() || o.ul) {
      var opt = { x: x + c * cx, y: y + s * cx, size: size, font: f, color: color };
      if (ang) opt.rotate = PL.degrees(ang);
      if (t.trim()) pg.drawText(t, opt);
      if (o.ul) {
        var sx = x + c * cx + s * size * 0.12, sy = y + s * cx - c * size * 0.12;
        pg.drawLine({ start: { x: sx, y: sy }, end: { x: sx + c * w, y: sy + s * w }, thickness: Math.max(0.5, size / 16), color: color });
      }
    }
    cx += w;
  }
  return cx;
};
PE.measure = async function (pool, str, size, o) {
  o = o || {};
  var segs = PE.splitScript(str, o.family), w = 0;
  for (var i = 0; i < segs.length; i++) {
    var f = await pool.get(segs[i].k, o.family || 'helv', o.bold, o.italic);
    w += f.widthOfTextAtSize(segs[i].s, size);
  }
  return w;
};

/* ---------- geometry helpers (user space) ---------- */
PE.itemBox = function (x, y, w, size, ang) {
  var rad = (ang || 0) * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
  var d = { x: c, y: s }, u = { x: -s, y: c };
  var pts = [[-0.22 * size, 0], [0.95 * size, 0], [-0.22 * size, w], [0.95 * size, w]].map(function (a) {
    return { x: x + u.x * a[0] + d.x * a[1], y: y + u.y * a[0] + d.y * a[1] };
  });
  var xs = pts.map(function (p) { return p.x; }), ys = pts.map(function (p) { return p.y; });
  var x0 = Math.min.apply(null, xs), y0 = Math.min.apply(null, ys);
  return { x: x0, y: y0, w: Math.max.apply(null, xs) - x0, h: Math.max.apply(null, ys) - y0 };
};
PE.LH = 1.25;

/* ---------- apply annotation objects ---------- */
async function applyObjs(out, pg, p, pool, o) {
  var imgCache = {};
  for (var k = 0; k < p.objs.length; k++) {
    var ob = p.objs[k], rgb;
    switch (ob.t) {
      case 'hl':
        pg.drawRectangle({ x: ob.r.x, y: ob.r.y, width: ob.r.w, height: ob.r.h, color: PE.hexToRgb(ob.color), opacity: 0.45, blendMode: PL.BlendMode.Multiply, borderWidth: 0 });
        break;
      case 'erase':
        pg.drawRectangle({ x: ob.r.x, y: ob.r.y, width: ob.r.w, height: ob.r.h, color: PL.rgb(1, 1, 1), borderWidth: 0 });
        break;
      case 'rect': {
        var ro = { x: ob.r.x, y: ob.r.y, width: ob.r.w, height: ob.r.h, borderWidth: ob.stroke === 'none' ? 0 : ob.sw };
        if (ob.stroke !== 'none') ro.borderColor = PE.hexToRgb(ob.stroke);
        if (ob.fill && ob.fill !== 'none') ro.color = PE.hexToRgb(ob.fill);
        pg.drawRectangle(ro);
        break; }
      case 'ell': {
        var eo = { x: ob.r.x + ob.r.w / 2, y: ob.r.y + ob.r.h / 2, xScale: ob.r.w / 2, yScale: ob.r.h / 2, borderWidth: ob.stroke === 'none' ? 0 : ob.sw };
        if (ob.stroke !== 'none') eo.borderColor = PE.hexToRgb(ob.stroke);
        if (ob.fill && ob.fill !== 'none') eo.color = PE.hexToRgb(ob.fill);
        pg.drawEllipse(eo);
        break; }
      case 'line':
      case 'arrow': {
        var col = PE.hexToRgb(ob.stroke);
        pg.drawLine({ start: ob.a, end: ob.b, thickness: ob.sw, color: col });
        if (ob.t === 'arrow') {
          var a = Math.atan2(ob.b.y - ob.a.y, ob.b.x - ob.a.x), L = Math.max(9, ob.sw * 4.5);
          [0.45, -0.45].forEach(function (d) {
            pg.drawLine({ start: ob.b, end: { x: ob.b.x - L * Math.cos(a - d), y: ob.b.y - L * Math.sin(a - d) }, thickness: ob.sw, color: col });
          });
        }
        break; }
      case 'ink': {
        var ic = PE.hexToRgb(ob.stroke);
        for (var i = 1; i < ob.pts.length; i++) {
          pg.drawLine({ start: ob.pts[i - 1], end: ob.pts[i], thickness: ob.sw, color: ic, lineCap: PL.LineCapStyle.Round });
        }
        break; }
      case 'text': {
        var lines = String(ob.str).split('\n'), rad = (ob.ang || 0) * Math.PI / 180;
        for (var li = 0; li < lines.length; li++) {
          var off = li * ob.size * PE.LH;
          await PE.drawText(pool, pg, lines[li], ob.x + Math.sin(rad) * off, ob.y - Math.cos(rad) * off, ob.size,
            { family: ob.family, bold: ob.bold, italic: ob.italic, ul: ob.ul, ang: ob.ang, color: PE.hexToRgb(ob.color) });
        }
        break; }
      case 'tedit': {
        var nw = await PE.measure(pool, ob.str, ob.size, ob);
        var bx = PE.itemBox(ob.x, ob.y, Math.max(ob.w, nw) + 1, Math.max(ob.size, ob.osize || 0), ob.ang);
        pg.drawRectangle({ x: bx.x - 1, y: bx.y - 0.5, width: bx.w + 2, height: bx.h + 1, color: PL.rgb(1, 1, 1), borderWidth: 0 });
        if (ob.str.trim()) {
          await PE.drawText(pool, pg, ob.str, ob.x, ob.y, ob.size,
            { family: ob.family, bold: ob.bold, italic: ob.italic, ul: ob.ul, ang: ob.ang, color: PE.hexToRgb(ob.color) });
        }
        break; }
      case 'img': {
        var im = imgCache[ob.id];
        if (!im) { im = ob.type === 'png' ? await out.embedPng(ob.bytes) : await out.embedJpg(ob.bytes); imgCache[ob.id] = im; }
        var ar = (ob.ang || 0) * Math.PI / 180, ca = Math.cos(ar), sa = Math.sin(ar);
        var ox = ob.cx - (ob.w / 2) * ca + (ob.h / 2) * sa, oy = ob.cy - (ob.w / 2) * sa - (ob.h / 2) * ca;
        var io = { x: ox, y: oy, width: ob.w, height: ob.h };
        if (ob.ang) io.rotate = PL.degrees(ob.ang);
        pg.drawImage(im, io);
        break; }
      case 'note': {
        if (o.resize) {
          pg.drawRectangle({ x: ob.r.x, y: ob.r.y, width: ob.r.w, height: ob.r.h, color: PE.hexToRgb(ob.color || '#ffd54f'), borderColor: PL.rgb(0.6, 0.45, 0), borderWidth: 0.8 });
          [0.3, 0.5, 0.7].forEach(function (f) {
            pg.drawLine({ start: { x: ob.r.x + 3, y: ob.r.y + ob.r.h * f }, end: { x: ob.r.x + ob.r.w - 3, y: ob.r.y + ob.r.h * f }, thickness: 0.8, color: PL.rgb(0.45, 0.33, 0) });
          });
        } else {
          var an = out.context.obj({
            Type: 'Annot', Subtype: 'Text', Rect: [ob.r.x, ob.r.y, ob.r.x + ob.r.w, ob.r.y + ob.r.h],
            Contents: PL.PDFHexString.fromText(ob.text || ''), T: PL.PDFHexString.fromText('Note'),
            Name: 'Comment', F: 4, Open: false, C: [1, 0.84, 0.3]
          });
          pg.node.addAnnot(out.context.register(an));
        }
        break; }
    }
  }
}

/* map a point in the viewed (rotated) page to user space.
   r=90: view (x',y') -> user (u = W - y', v = x'); r=270: u = y', v = H - x' */
function viewToUser2(W, H, r, xv, yv) {
  if (r === 90) return { x: W - yv, y: xv };
  if (r === 270) return { x: yv, y: H - xv };
  if (r === 180) return { x: W - xv, y: H - yv };
  return { x: xv, y: yv };
}

async function applyDeco(out, pg, pool, d, idx, total, r) {
  if (!d) return;
  var sz = pg.getSize(), W = sz.width, H = sz.height;
  var vw = r % 180 ? H : W, vh = r % 180 ? W : H;
  async function put(str, xv, yv, size, opt) {
    var w = await PE.measure(pool, str, size, opt);
    var a = (opt.angle || 0);                    /* view angle ccw */
    var rad = a * Math.PI / 180;
    var sx = xv - Math.cos(rad) * (opt.anchor === 'c' ? w / 2 : opt.anchor === 'r' ? w : 0);
    var sy = yv - Math.sin(rad) * (opt.anchor === 'c' ? w / 2 : opt.anchor === 'r' ? w : 0);
    var pt = viewToUser2(W, H, r, sx, sy);
    await PE.drawText(pool, pg, str, pt.x, pt.y, size, { family: opt.family || 'helv', bold: opt.bold, color: opt.color, ang: a + r });
  }
  if (d.wm && d.wm.text) {
    var wsz = d.wm.size || 60, a = d.wm.angle === undefined ? 45 : d.wm.angle;
    var ww = await PE.measure(pool, d.wm.text, wsz, { family: 'helv', bold: true });
    var rad = a * Math.PI / 180;
    var sx = vw / 2 - Math.cos(rad) * ww / 2 + Math.sin(rad) * wsz * 0.3, sy = vh / 2 - Math.sin(rad) * ww / 2 - Math.cos(rad) * wsz * 0.3;
    var pt = viewToUser2(W, H, r, sx, sy);
    var rc = PE.hexToRgb(d.wm.color || '#999999');
    /* approximate transparency by tint toward white */
    var op = d.wm.opacity === undefined ? 0.25 : d.wm.opacity;
    var tint = PL.rgb(1 - (1 - rc.red) * op, 1 - (1 - rc.green) * op, 1 - (1 - rc.blue) * op);
    await PE.drawText(pool, pg, d.wm.text, pt.x, pt.y, wsz, { family: 'helv', bold: true, color: tint, ang: a + r, tamilOK: true });
  }
  var m = 28;
  if (d.num && d.num.on) {
    var txt = (d.num.format || 'Page {n} of {t}').replace('{n}', idx + 1).replace('{t}', total);
    var ps = d.num.size || 10, pos = d.num.pos || 'bc';
    var anchor = pos[1] === 'l' ? 'l' : pos[1] === 'r' ? 'r' : 'c';
    var xv = anchor === 'l' ? m : anchor === 'r' ? vw - m : vw / 2, yv = pos[0] === 't' ? vh - m : m - 6;
    await put(txt, xv, yv, ps, { anchor: anchor, color: PL.rgb(0.2, 0.2, 0.2), family: 'helv' });
  }
  if (d.header && d.header.trim()) await put(d.header, vw / 2, vh - m, 10, { anchor: 'c', color: PL.rgb(0.2, 0.2, 0.2) });
  if (d.footer && d.footer.trim()) await put(d.footer, vw / 2, m + 8, 10, { anchor: 'c', color: PL.rgb(0.2, 0.2, 0.2) });
}

/* ---------- build ---------- */
/* list: page models; srcs: {id:{bytes}}; o: {size, orient, fit, margin, deco, meta} */
PE.buildPdf = async function (list, srcs, o) {
  o = o || {};
  var size = o.size || 'orig', resize = size !== 'orig';
  var libs = {}, pass1 = await PL.PDFDocument.create(), pool = new Pool(pass1);
  var pages = [];
  for (var i = 0; i < list.length; i++) {
    var p = list[i], pg;
    if (p.blank) pg = pass1.addPage([p.blank.w, p.blank.h]);
    else {
      var lib = libs[p.src] || (libs[p.src] = await PL.PDFDocument.load(srcs[p.src].bytes, { ignoreEncryption: true, updateMetadata: false }));
      var cp = (await pass1.copyPages(lib, [p.idx]))[0];
      pg = pass1.addPage(cp);
      if (p.removed && p.removed.length) PE.vec.removeFrom(pass1, pg, lib, p.idx, p.removed);
    }
    if (resize) pg.drawRectangle({ x: 0, y: 0, width: 0.1, height: 0.1, color: PL.rgb(1, 1, 1), opacity: 0, borderWidth: 0 });
    await applyObjs(pass1, pg, p, pool, { resize: resize });
    var base = p.blank ? 0 : pg.getRotation().angle;
    var total = ((base + (p.rot || 0)) % 360 + 360) % 360;
    if (!resize) {
      pg.setRotation(PL.degrees(total));
      await applyDeco(pass1, pg, pool, o.deco, i, list.length, total);
    }
    pages.push({ pg: pg, total: total });
  }
  var final = pass1;
  if (resize) {
    await pass1.flush();
    final = await PL.PDFDocument.create();
    var pool2 = new Pool(final);
    var embs = await final.embedPages(pages.map(function (x) { return x.pg; }));
    for (var j = 0; j < embs.length; j++) {
      var e = embs[j], r = pages[j].total, ew = e.width, eh = e.height;
      var odd = r % 180 !== 0, rw = odd ? eh : ew, rh = odd ? ew : eh;
      var W, H, mg = (o.margin || 0) * MM;
      if (size === 'pfit') { W = 360; H = Math.max(40, rh * ((W - 2 * mg) / rw) + 2 * mg); }
      else {
        var pp = size === 'custom' ? [o.customW * MM, o.customH * MM] : PE.PAPER[size];
        W = pp[0]; H = pp[1];
        var orient = o.orient || 'auto';
        if ((orient === 'landscape') || (orient === 'auto' && rw > rh)) { var t = W; W = H; H = t; }
      }
      var s = (o.fit === 'fill') ? Math.max((W - 2 * mg) / rw, (H - 2 * mg) / rh) : Math.min((W - 2 * mg) / rw, (H - 2 * mg) / rh);
      var cw = ew * s, ch = eh * s, bx = (W - rw * s) / 2, by = (H - rh * s) / 2;
      var ox = bx, oy = by;
      if (r === 90) oy = by + cw;
      else if (r === 180) { ox = bx + cw; oy = by + ch; }
      else if (r === 270) ox = bx + ch;
      var np = final.addPage([W, H]);
      var dopt = { x: ox, y: oy, xScale: s, yScale: s };
      if (r) dopt.rotate = PL.degrees(-r);
      np.drawPage(e, dopt);
      await applyDeco(final, np, pool2, o.deco, j, embs.length, 0);
    }
  }
  var m = o.meta || {};
  if (m.title) final.setTitle(m.title);
  if (m.author) final.setAuthor(m.author);
  final.setProducer('PDF Editor');
  return await final.save({ useObjectStreams: true });
};

PE.parseRanges = function (txt, n) {
  var set = [], ok = true;
  String(txt || '').split(/[,;\s]+/).forEach(function (tok) {
    if (!tok) return;
    var m = /^(\d+)(?:-(\d+))?$/.exec(tok);
    if (!m) { ok = false; return; }
    var a = +m[1], b = m[2] ? +m[2] : a;
    if (a > b) { var t = a; a = b; b = t; }
    for (var i = a; i <= b; i++) if (i >= 1 && i <= n && set.indexOf(i) < 0) set.push(i);
  });
  return { pages: set, ok: ok };
};
})();
