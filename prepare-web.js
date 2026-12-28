// Copies the app (src/) and its libraries (from node_modules) into www/ so the APK works offline.
const fs = require('fs');
const path = require('path');
const root = __dirname;
const www = path.join(root, 'www');
const nm = (p) => path.join(root, 'node_modules', p);

fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(path.join(www, 'lib'), { recursive: true });

const appFiles = ['index.html', 'style.css', 'app.js', 'export.js', 'vector.js', 'convert.js', 'imgedit.js', 'tamil-regular.ttf', 'tamil-bold.ttf'];
for (const f of appFiles) {
  if (!fs.existsSync(path.join(root, f))) { console.error('Missing app file: ' + f); process.exit(1); }
  fs.copyFileSync(path.join(root, f), path.join(www, f));
}

const libs = [
  ['pdfjs-dist/build/pdf.min.js', 'pdf.min.js'],
  ['pdfjs-dist/build/pdf.worker.min.js', 'pdf.worker.min.js'],
  ['pdf-lib/dist/pdf-lib.min.js', 'pdf-lib.min.js'],
  ['@pdf-lib/fontkit/dist/fontkit.umd.min.js', 'fontkit.umd.min.js'],
  ['jszip/dist/jszip.min.js', 'jszip.min.js'],
  ['mammoth/mammoth.browser.min.js', 'mammoth.browser.min.js'],
];
for (const [from, to] of libs) {
  const src = nm(from);
  if (!fs.existsSync(src)) {
    console.error('Missing library file: ' + from + '. Run "npm install" first.');
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(www, 'lib', to));
}
// Text scanner (OCR) files for the image editor: copied if present, the rest of the app works without them.
(function () {
  const tess = path.join(www, 'lib', 'tess');
  fs.mkdirSync(path.join(tess, 'core'), { recursive: true });
  fs.mkdirSync(path.join(tess, 'lang'), { recursive: true });
  const put = (from, to) => { if (fs.existsSync(from)) { fs.copyFileSync(from, to); return true; } console.warn('OCR file missing: ' + from); return false; };
  put(nm('tesseract.js/dist/tesseract.min.js'), path.join(www, 'lib', 'tesseract.min.js'));
  put(nm('tesseract.js/dist/worker.min.js'), path.join(tess, 'worker.min.js'));
  const coreDir = nm('tesseract.js-core');
  if (fs.existsSync(coreDir)) {
    for (const f of fs.readdirSync(coreDir)) if (/^tesseract-core.*\.(js|wasm)$/.test(f)) fs.copyFileSync(path.join(coreDir, f), path.join(tess, 'core', f));
  } else console.warn('OCR core missing');
  for (const lang of ['eng', 'tam']) {
    const base = nm('@tesseract.js-data/' + lang);
    let found = null;
    for (const d of ['4.0.0_best_int', '4.0.0_fast', '4.0.0']) {
      const p = path.join(base, d, lang + '.traineddata.gz');
      if (fs.existsSync(p)) { found = p; break; }
    }
    if (found) fs.writeFileSync(path.join(tess, 'lang', lang + '.traineddata'), require('zlib').gunzipSync(fs.readFileSync(found))); else console.warn('OCR language data missing: ' + lang);
  }
})();
fs.writeFileSync(path.join(www, 'version.json'), JSON.stringify({
  build: parseInt(process.env.GITHUB_RUN_NUMBER || '0', 10),
  repo: process.env.GITHUB_REPOSITORY || '',
}));
console.log('www/ is ready.');
