/* Converters: Word to PDF, PDF to Word, PDF to images/text, images to PDF, ZIP. */
(function () {
'use strict';
var PE = window.PE = window.PE || {};
var PL = window.PDFLib;

PE.zip = async function (files) {
  var z = new window.JSZip();
  files.forEach(function (f) { z.file(f.name, f.bytes); });
  return await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
};

function sniff(u8) {
  if (u8[0] === 0x89 && u8[1] === 0x50) return 'png';
  if (u8[0] === 0xFF && u8[1] === 0xD8) return 'jpg';
  return null;
}
PE.sniffImage = sniff;

/* any browser-readable image -> {bytes,type,w,h} (PNG/JPEG kept as is) */
PE.imageToEmbeddable = async function (blob) {
  var u8 = new Uint8Array(await blob.arrayBuffer()), type = sniff(u8);
  var bmp = await createImageBitmap(blob);
  if (!type) {
    var c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    var out = await new Promise(function (res) { c.toBlob(res, 'image/png'); });
    u8 = new Uint8Array(await out.arrayBuffer()); type = 'png';
  }
  return { bytes: u8, type: type, w: bmp.width, h: bmp.height };
};

/* ---------- Images to PDF ---------- */
PE.imagesToPdf = async function (files, paper, orient, mode) {
  var doc = await PL.PDFDocument.create();
  for (var i = 0; i < files.length; i++) {
    var im = await PE.imageToEmbeddable(files[i]);
    var emb = im.type === 'png' ? await doc.embedPng(im.bytes) : await doc.embedJpg(im.bytes);
    var W, H, mg = 0;
    if (mode === 'image') { W = im.w * 0.75; H = im.h * 0.75; }
    else {
      var pp = PE.PAPER[paper] || PE.PAPER.A4; W = pp[0]; H = pp[1]; mg = 24;
      if (orient === 'landscape' || (orient === 'auto' && im.w > im.h)) { var t = W; W = H; H = t; }
    }
    var s = Math.min((W - 2 * mg) / im.w, (H - 2 * mg) / im.h);
    var pg = doc.addPage([W, H]);
    pg.drawImage(emb, { x: (W - im.w * s) / 2, y: (H - im.h * s) / 2, width: im.w * s, height: im.h * s });
  }
  return await doc.save();
};

/* ---------- Word to PDF ---------- */
PE.docxToPdf = async function (buf, paper, orient) {
  var res = await window.mammoth.convertToHtml({ arrayBuffer: buf }, {
    convertImage: window.mammoth.images.imgElement(function (img) {
      return img.read('base64').then(function (b) { return { src: 'data:' + img.contentType + ';base64,' + b }; });
    })
  });
  var dom = new DOMParser().parseFromString('<body>' + res.value + '</body>', 'text/html');
  var doc = await PL.PDFDocument.create(), pool = new PE.Pool(doc);
  var pp = PE.PAPER[paper] || PE.PAPER.A4, W = pp[0], H = pp[1];
  if (orient === 'landscape') { var t0 = W; W = H; H = t0; }
  var M = Math.round(Math.min(W, H) * 0.095), CW = W - 2 * M;
  var page = null, y = 0, black = PL.rgb(0, 0, 0);
  function newPage() { page = doc.addPage([W, H]); y = H - M; }
  newPage();

  function tokens(node, st, out) {
    node.childNodes.forEach(function (n) {
      if (n.nodeType === 3) {
        String(n.nodeValue).split(/(\s+)/).forEach(function (w) {
          if (!w) return;
          if (/^\s+$/.test(w)) out.push({ t: 'sp' });
          else out.push({ t: 'w', s: w, b: st.b, i: st.i, u: st.u });
        });
      } else if (n.nodeType === 1) {
        var tag = n.tagName.toLowerCase();
        if (tag === 'br') out.push({ t: 'br' });
        else if (tag === 'img') out.push({ t: 'img', src: n.getAttribute('src') });
        else if (tag === 'ul' || tag === 'ol' || tag === 'table') { /* handled at block level */ }
        else {
          var ns = { b: st.b || tag === 'strong' || tag === 'b', i: st.i || tag === 'em' || tag === 'i', u: st.u || tag === 'u' };
          tokens(n, ns, out);
        }
      }
    });
    return out;
  }

  async function wordW(tk, size) {
    return await PE.measure(pool, tk.s, size, { family: 'helv', bold: tk.b, italic: tk.i });
  }
  /* break tokens into lines of items {s,b,i,u,w} */
  async function layout(toks, size, avail) {
    var lines = [], cur = [], cw = 0, pend = false, spW = await PE.measure(pool, ' ', size, { family: 'helv' });
    function flush() { lines.push(cur); cur = []; cw = 0; pend = false; }
    for (var i = 0; i < toks.length; i++) {
      var tk = toks[i];
      if (tk.t === 'sp') { if (cur.length) pend = true; continue; }
      if (tk.t === 'br') { flush(); continue; }
      if (tk.t === 'img') continue;
      var w = await wordW(tk, size), sp = pend && cur.length ? spW : 0;
      if (cw + sp + w > avail && cur.length) { flush(); sp = 0; }
      if (w > avail) {
        var chars = Array.from(tk.s), part = '';
        for (var c = 0; c < chars.length; c++) {
          var test = part + chars[c], tw = await wordW({ s: test, b: tk.b, i: tk.i }, size);
          if (tw > avail && part) { cur.push({ s: part, b: tk.b, i: tk.i, u: tk.u, w: await wordW({ s: part, b: tk.b, i: tk.i }, size), x: 0 }); flush(); part = chars[c]; }
          else part = test;
        }
        if (part) { var pw = await wordW({ s: part, b: tk.b, i: tk.i }, size); cur.push({ s: part, b: tk.b, i: tk.i, u: tk.u, w: pw, x: cw }); cw += pw; }
        pend = false; continue;
      }
      cur.push({ s: tk.s, b: tk.b, i: tk.i, u: tk.u, w: w, x: cw + sp });
      cw += sp + w; pend = false;
    }
    if (cur.length) lines.push(cur);
    return lines;
  }
  async function drawLines(lines, x0, size, lh) {
    for (var l = 0; l < lines.length; l++) {
      if (y - lh < M) newPage();
      var base = y - size;
      for (var k = 0; k < lines[l].length; k++) {
        var it = lines[l][k];
        await PE.drawText(pool, page, it.s, x0 + it.x, base, size, { family: 'helv', bold: it.b, italic: it.i, ul: it.u, color: black });
      }
      y -= lh;
    }
  }
  async function drawImage(src, x0, avail) {
    try {
      var blob = await (await fetch(src)).blob();
      var im = await PE.imageToEmbeddable(blob);
      var emb = im.type === 'png' ? await doc.embedPng(im.bytes) : await doc.embedJpg(im.bytes);
      var s = Math.min(1, avail / (im.w * 0.75), (H - 2 * M) / (im.h * 0.75));
      var w = im.w * 0.75 * s, h = im.h * 0.75 * s;
      if (y - h < M) newPage();
      page.drawImage(emb, { x: x0, y: y - h, width: w, height: h });
      y -= h + 6;
    } catch (e) { /* skip unreadable image */ }
  }
  async function para(node, x0, avail, size, bold, gapAfter, prefix) {
    var toks = tokens(node, { b: bold }, []);
    if (prefix) toks.unshift({ t: 'w', s: prefix, b: bold }, { t: 'sp' });
    var imgs = toks.filter(function (t) { return t.t === 'img'; });
    var lines = await layout(toks, size, avail);
    if (lines.length) await drawLines(lines, x0, size, size * 1.35);
    for (var i = 0; i < imgs.length; i++) await drawImage(imgs[i].src, x0, avail);
    y -= gapAfter;
  }
  async function list(node, depth, x0) {
    var ordered = node.tagName.toLowerCase() === 'ol', n = 0, items = Array.from(node.children);
    for (var i = 0; i < items.length; i++) {
      var li = items[i];
      if (li.tagName.toLowerCase() !== 'li') continue;
      n++;
      await para(li, x0 + 20, CW - (x0 - M) - 20, 11, false, 2, ordered ? n + '.' : '•');
      /* the bullet is placed inline; nested lists */
      var subs = Array.from(li.children).filter(function (c) { return /^(ul|ol)$/i.test(c.tagName); });
      for (var s = 0; s < subs.length; s++) await list(subs[s], depth + 1, x0 + 20);
    }
    y -= 4;
  }
  async function table(node) {
    var rows = Array.from(node.querySelectorAll('tr'));
    for (var r = 0; r < rows.length; r++) {
      var cells = Array.from(rows[r].children), nc = Math.max(1, cells.length), colw = CW / nc, size = 10, lh = size * 1.3;
      var cl = [], maxL = 1;
      for (var c = 0; c < cells.length; c++) {
        var isH = cells[c].tagName.toLowerCase() === 'th';
        var toks = tokens(cells[c], { b: isH }, []);
        var lines = await layout(toks, size, colw - 8);
        cl.push(lines); maxL = Math.max(maxL, lines.length);
      }
      var rh = maxL * lh + 8;
      if (y - rh < M) newPage();
      for (var c2 = 0; c2 < nc; c2++) {
        var x = M + c2 * colw;
        page.drawRectangle({ x: x, y: y - rh, width: colw, height: rh, borderColor: PL.rgb(0.6, 0.6, 0.6), borderWidth: 0.6 });
        var lines2 = cl[c2] || [];
        for (var l = 0; l < lines2.length; l++) {
          for (var k = 0; k < lines2[l].length; k++) {
            var it = lines2[l][k];
            await PE.drawText(pool, page, it.s, x + 4 + it.x, y - 4 - size - l * lh, size, { family: 'helv', bold: it.b, italic: it.i, ul: it.u, color: black });
          }
        }
      }
      y -= rh;
    }
    y -= 8;
  }
  async function block(node) {
    var tag = node.tagName ? node.tagName.toLowerCase() : '';
    if (/^h[1-6]$/.test(tag)) {
      var size = [22, 18, 15, 13, 12, 11][+tag[1] - 1];
      y -= 6; await para(node, M, CW, size, true, 4);
    } else if (tag === 'ul' || tag === 'ol') await list(node, 0, M);
    else if (tag === 'table') await table(node);
    else if (tag === 'p' || tag === 'blockquote') await para(node, M, CW, 11, false, 6);
    else if (node.children && Array.from(node.children).some(function (c) { return /^(p|h[1-6]|ul|ol|table|div)$/i.test(c.tagName); })) {
      var kids = Array.from(node.children);
      for (var i = 0; i < kids.length; i++) await block(kids[i]);
    } else await para(node, M, CW, 11, false, 6);
  }
  var kids = Array.from(dom.body.children);
  for (var i = 0; i < kids.length; i++) await block(kids[i]);
  return await doc.save({ useObjectStreams: true });
};

/* ---------- PDF reading helpers (pdf.js) ---------- */
async function openPdfJs(bytes) {
  return await window['pdfjs-dist/build/pdf'].getDocument({ data: bytes.slice(0) }).promise;
}
PE.openPdfJs = openPdfJs;

async function pageLines(page) {
  var tc = await page.getTextContent(), items = [];
  tc.items.forEach(function (it) {
    if (!it.str || !it.str.trim()) return;
    items.push({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width, size: Math.hypot(it.transform[2], it.transform[3]) || 10, fn: it.fontName });
  });
  items.sort(function (a, b) { return b.y - a.y || a.x - b.x; });
  var lines = [];
  items.forEach(function (it) {
    var L = lines[lines.length - 1];
    if (L && Math.abs(L.y - it.y) < Math.max(2, L.size * 0.45)) L.items.push(it);
    else lines.push({ y: it.y, size: it.size, items: [it] });
  });
  lines.forEach(function (L) {
    L.items.sort(function (a, b) { return a.x - b.x; });
    var txt = '', prevEnd = null, maxS = 0, x0 = L.items[0].x, x1 = 0;
    L.items.forEach(function (it) {
      if (prevEnd !== null && it.x - prevEnd > it.size * 0.2 && !/^\s/.test(it.s) && !/\s$/.test(txt)) txt += ' ';
      txt += it.s; prevEnd = it.x + it.w; maxS = Math.max(maxS, it.size); x1 = Math.max(x1, prevEnd);
    });
    L.text = txt; L.size = maxS; L.x0 = x0; L.x1 = x1;
  });
  return lines;
}

PE.pdfToText = async function (bytes) {
  var doc = await openPdfJs(bytes), out = [];
  for (var i = 1; i <= doc.numPages; i++) {
    var lines = await pageLines(await doc.getPage(i));
    out.push((doc.numPages > 1 ? '--- Page ' + i + ' ---\n' : '') + lines.map(function (l) { return l.text; }).join('\n'));
  }
  return out.join('\n\n');
};

PE.pdfToImages = async function (bytes, fmt, scale, progress) {
  var doc = await openPdfJs(bytes), files = [];
  for (var i = 1; i <= doc.numPages; i++) {
    var page = await doc.getPage(i), vp = page.getViewport({ scale: scale });
    var c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    var ctx = c.getContext('2d');
    if (fmt === 'jpg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
    await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
    var blob = await new Promise(function (res) { c.toBlob(res, fmt === 'jpg' ? 'image/jpeg' : 'image/png', 0.92); });
    files.push({ name: 'page-' + String(i).padStart(3, '0') + '.' + fmt, bytes: new Uint8Array(await blob.arrayBuffer()) });
    if (progress) progress(i, doc.numPages);
  }
  return files;
};

/* ---------- PDF to Word ---------- */
function esc(s) { return String(s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''); }

PE.pdfToDocx = async function (bytes, progress) {
  var doc = await openPdfJs(bytes), body = '', pw = 11906, ph = 16838;
  for (var i = 1; i <= doc.numPages; i++) {
    var page = await doc.getPage(i);
    if (i === 1) { var v = page.getViewport({ scale: 1 }); pw = Math.round(v.width * 20); ph = Math.round(v.height * 20); }
    var lines = await pageLines(page), paras = [], prev = null, maxW = 0;
    lines.forEach(function (l) { maxW = Math.max(maxW, l.x1 - l.x0); });
    lines.forEach(function (l) {
      var gap = prev ? prev.y - l.y : 0;
      var join = prev && gap < prev.size * 1.6 && (prev.x1 - prev.x0) > maxW * 0.8 && Math.abs(prev.size - l.size) < 1;
      if (join) { var P = paras[paras.length - 1]; P.text += ' ' + l.text; }
      else paras.push({ text: l.text, size: l.size, bold: false, gap: prev ? Math.max(0, gap - l.size * 1.2) : 0 });
      prev = l;
    });
    var sizes = {}; paras.forEach(function (p) { sizes[Math.round(p.size)] = (sizes[Math.round(p.size)] || 0) + p.text.length; });
    var bodySize = +Object.keys(sizes).sort(function (a, b) { return sizes[b] - sizes[a]; })[0] || 11;
    paras.forEach(function (p, idx) {
      var isHead = p.size > bodySize * 1.25;
      var sz = Math.max(16, Math.round(p.size * 2));
      var spacing = Math.min(600, Math.round(p.gap * 20));
      body += '<w:p><w:pPr><w:spacing w:before="' + spacing + '" w:after="80"/></w:pPr><w:r><w:rPr>' +
        '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Nirmala UI"/>' + (isHead ? '<w:b/>' : '') +
        '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/></w:rPr><w:t xml:space="preserve">' + esc(p.text) + '</w:t></w:r></w:p>';
    });
    if (i < doc.numPages) body += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    if (progress) progress(i, doc.numPages);
  }
  var docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body +
    '<w:sectPr><w:pgSz w:w="' + pw + '" w:h="' + ph + '"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>';
  var z = new window.JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>', { createFolders: false });
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>', { createFolders: false });
  z.file('word/document.xml', docXml, { createFolders: false });
  return await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
};
})();
