// Ported + adapted from gsp-portal:
//   src/module_responsive/shared/document-scan/helpers/document-scan.helper.js
//
// Keeps the reusable OCR / PDF primitives used by the classifier:
//   - drawFileToCanvas(file)   file -> canvas (PDF first page or image)
//   - readTextFromImage(src)   Tesseract OCR wrapper (POOLED worker, see below)
//   - convertPdfToImageBase64  PDF pages -> base64 jpeg images
//
// Deviations from the original (noted in the plan):
//   - Uses a current pdfjs-dist (ESM) with GlobalWorkerOptions + the object-form
//     getViewport({ scale }) API instead of the repo's positional getViewport(scale).
//   - Uses a PERSISTENT/POOLED Tesseract worker with the standard `eng` model
//     (the original created+terminated a custom `mrz_fast` worker per call, which
//     re-paid the ~1-3s init every time -- PoC section 4.5).
import Tesseract from 'tesseract.js';
import { loadPdf, pdfjsLib } from '@/helpers/pdf-open.js';

// Canvas helpers work on the page and inside the detection worker.
function createCanvas(width, height) {
  const w = Math.max(1, Math.round(width || 1));
  const h = Math.max(1, Math.round(height || 1));
  if (typeof document === 'undefined') return new OffscreenCanvas(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

async function canvasToJpegDataUrl(canvas) {
  if (typeof canvas.toDataURL === 'function') return canvas.toDataURL('image/jpeg');
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const stride = 0x8000;
  for (let i = 0; i < bytes.length; i += stride) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + stride));
  }
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

// ---------------------------------------------------------------------------
// Pooled Tesseract worker (init once, reuse across files).
// recognize() is not safe to call concurrently: a bulk drop used to overlap
// several calls on this one worker, which hangs the worker and can return
// another file's text. All OCR goes through _ocrChain so only one runs.
// ---------------------------------------------------------------------------
let _ocrWorkerPromise = null;
let _ocrChain = Promise.resolve();

async function getOcrWorker(logger) {
  if (!_ocrWorkerPromise) {
    _ocrWorkerPromise = Tesseract.createWorker('eng', 1, {
      logger: (log) => logger && logger(log),
    });
  }
  return _ocrWorkerPromise;
}

/**
 * Read text using Tesseract.js OCR from an image / canvas / blob URL.
 * Calls are queued so a bulk upload cannot overlap recognize() on the worker.
 * @param {*} src image element, canvas, blob, or data URL
 * @param {function} [logger] optional progress callback
 * @returns {Promise<object>} Tesseract `data` (includes `.text`)
 */
function readTextFromImage(src, logger) {
  const run = _ocrChain.then(async () => {
    const worker = await getOcrWorker(logger);
    const { data } = await worker.recognize(src);
    return data;
  });
  // Keep later files moving even if this page fails.
  _ocrChain = run.then(
    () => {},
    () => {}
  );
  return run;
}

/**
 * Convert the first page of a PDF (or an image) file into a canvas.
 * @param {File} file
 * @returns {Promise<{ canvas: HTMLCanvasElement }>}
 */
async function drawFileToCanvas(file) {
  const type = file.type || '';
  const name = (file.name || '').toLowerCase();
  if (type.includes('pdf') || name.endsWith('.pdf')) {
    const pdf = await loadPdf(file);
    try {
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = createCanvas(viewport.width, viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      return { canvas };
    } finally {
      await pdf.destroy().catch(() => {});
    }
  }

  const bitmap = await createImageBitmap(file);
  try {
    const canvas = createCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    return { canvas };
  } finally {
    bitmap.close();
  }
}

/**
 * Render each PDF page to a base64 JPEG. Adapted from the original
 * `_convertPdfToImage`, using the modern pdfjs getViewport({ scale }) API.
 * @param {string} url object URL of the PDF
 * @param {number} [viewportScale=1]
 * @returns {Promise<string[]>} one data URL per page
 */
async function _convertPdfToImage(url, viewportScale = 1) {
  let pdf = null;
  try {
    pdf = await loadPdf(url);
    const pagesBase64 = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: viewportScale });
      const canvas = createCanvas(viewport.width, viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      pagesBase64.push(await canvasToJpegDataUrl(canvas));
    }

    return pagesBase64;
  } finally {
    if (pdf) await pdf.destroy().catch(() => {});
  }
}

async function convertPdfToImageBase64(url) {
  return _convertPdfToImage(url);
}

/**
 * Crop a canvas to the dark-ink region and enlarge it.
 * Returns null when the ink already fills the page (a normal full-page scan).
 * @param {HTMLCanvasElement} source
 * @returns {HTMLCanvasElement|null}
 */
function cropToInk(source) {
  const width = source.width;
  const height = source.height;
  if (!width || !height) return null;

  let pixels;
  try {
    pixels = source.getContext('2d').getImageData(0, 0, width, height).data;
  } catch (e) {
    return null;
  }

  // A few dark specks in the margin would stretch a raw bounding box to the
  // whole page. Keep only rows and columns that actually hold a line of ink.
  const cols = new Uint32Array(width);
  const rows = new Uint32Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const lum = pixels[i] * 0.3 + pixels[i + 1] * 0.59 + pixels[i + 2] * 0.11;
      if (lum < 150) {
        cols[x]++;
        rows[y]++;
      }
    }
  }
  const colCut = Math.max(8, Math.round(height * 0.008));
  const rowCut = Math.max(8, Math.round(width * 0.008));
  let minX = -1;
  let maxX = -1;
  let minY = -1;
  let maxY = -1;
  for (let x = 0; x < width; x++) {
    if (cols[x] >= colCut) {
      if (minX < 0) minX = x;
      maxX = x;
    }
  }
  for (let y = 0; y < height; y++) {
    if (rows[y] >= rowCut) {
      if (minY < 0) minY = y;
      maxY = y;
    }
  }
  if (minX < 0 || minY < 0) return null;

  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  if (boxW < 40 || boxH < 40) return null;
  if ((boxW * boxH) / (width * height) > 0.65) return null;

  const pad = 16;
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(width - sx, boxW + pad * 2);
  const sh = Math.min(height - sy, boxH + pad * 2);
  const scaleUp = Math.min(3, Math.max(1, 1600 / Math.max(sw, sh)));

  const canvas = createCanvas(sw * scaleUp, sh * scaleUp);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function rotateCanvas(source, quarterTurns) {
  const swap = quarterTurns % 2 === 1;
  const canvas = createCanvas(swap ? source.height : source.width, swap ? source.width : source.height);
  const ctx = canvas.getContext('2d');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((quarterTurns * Math.PI) / 2);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

function contrastCanvas(source) {
  const canvas = createCanvas(source.width, source.height);
  const ctx = canvas.getContext('2d');
  ctx.filter = 'grayscale(1) contrast(1.8)';
  ctx.drawImage(source, 0, 0);
  return canvas;
}

function clipCanvas(source, yStartRatio, heightRatio) {
  const sy = Math.round(source.height * yStartRatio);
  const sh = Math.max(1, Math.round(source.height * heightRatio));
  const canvas = createCanvas(source.width, sh);
  canvas.getContext('2d').drawImage(source, 0, sy, source.width, sh, 0, 0, source.width, sh);
  return canvas;
}

/**
 * OCR selected PDF pages. Pass `pages` (1-based) to read only those pages;
 * otherwise the first `maxPages` pages are read.
 * Passport biodata is often on page 2, and a low scale misses the MRZ.
 * @param {File} file
 * @param {{ scale?: number, maxPages?: number, pages?: number[]|null }} [options]
 * @returns {Promise<Array<{ page: number, text: string, altText?: string }>>}
 */
async function ocrPdfPages(file, { scale = 2.2, maxPages = 2, pages = null } = {}) {
  let pdf = null;
  try {
    pdf = await loadPdf(file);
    let targets;
    if (Array.isArray(pages)) {
      targets = [...new Set(pages.filter((n) => n >= 1 && n <= pdf.numPages))].sort((a, b) => a - b);
    } else {
      const last = Math.min(pdf.numPages, maxPages);
      targets = [];
      for (let n = 1; n <= last; n++) targets.push(n);
    }
    const parts = [];
    for (const pageNumber of targets) {
      const page = await pdf.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      // A scanned statement often uses the bitmap's pixel size as the page
      // size. Scale 2.8 on that page allocates a canvas large enough to freeze
      // the tab. Cap the long edge; a normal letter page still uses `scale`.
      const safeScale = Math.min(scale, 2200 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale: safeScale });
      const canvas = createCanvas(viewport.width, viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      const data = await readTextFromImage(canvas);
      const text = data.text || '';
      // A card photographed in the middle of a blank page OCRs as noise.
      // Keep the crop as a second read; the classifier chooses the one that scores.
      let altText = '';
      const tight = cropToInk(canvas);
      if (tight) {
        const again = await readTextFromImage(tight);
        altText = again.text || '';
      }
      parts.push({ page: pageNumber, text, altText });
    }
    return parts;
  } finally {
    if (pdf) await pdf.destroy().catch(() => {});
  }
}

/**
 * Re-read pages that matched nothing. A passport shot sideways stays noise
 * until it is turned upright, and the biodata on an open spread is only half
 * the page. `accept` stops the scan once a read is already strong.
 * @param {File} file
 * @param {{ maxEdge?: number, pages: number[], accept?: (text: string) => boolean }} options
 * @returns {Promise<Array<{ page: number, texts: string[] }>>}
 */
async function ocrPdfTurns(file, { maxEdge = 2400, pages, accept } = {}) {
  let pdf = null;
  try {
    pdf = await loadPdf(file);
    const targets = [...new Set((pages || []).filter((n) => n >= 1 && n <= pdf.numPages))].sort((a, b) => a - b);
    const parts = [];
    for (const pageNumber of targets) {
      const page = await pdf.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const scale = maxEdge / Math.max(base.width, base.height);
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(viewport.width, viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      const texts = [];
      let settled = false;
      for (const quarterTurns of [1, 3]) {
        const turned = contrastCanvas(rotateCanvas(canvas, quarterTurns));
        const regions = [turned, clipCanvas(turned, 0.4, 0.6), clipCanvas(turned, 0, 0.6)];
        for (const region of regions) {
          const data = await readTextFromImage(region);
          const text = data.text || '';
          texts.push(text);
          if (accept && accept(text)) {
            settled = true;
            break;
          }
        }
        if (settled) break;
      }
      parts.push({ page: pageNumber, texts });
    }
    return parts;
  } finally {
    if (pdf) await pdf.destroy().catch(() => {});
  }
}

/**
 * Release the pooled OCR worker (optional; call on teardown).
 */
async function terminateOcrWorker() {
  if (_ocrWorkerPromise) {
    const worker = await _ocrWorkerPromise;
    await worker.terminate();
    _ocrWorkerPromise = null;
  }
}

export default {
  drawFileToCanvas,
  readTextFromImage,
  convertPdfToImageBase64,
  ocrPdfPages,
  ocrPdfTurns,
  terminateOcrWorker,
  pdfjsLib,
};
