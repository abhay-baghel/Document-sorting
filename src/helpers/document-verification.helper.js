// Client-side integrity checks from the gsp-portal forgery PoC (phase 1).
// Advisory only: a clear result is not proof a document is authentic.
// Runs on the integrity worker after detection. The rule list for the detected
// type decides which checks run. A financial file stays on the trailer read
// and the fact sheet; it is not parsed or OCR'd again.

import exifr from 'exifr';
import { parse as mrzParse } from 'mrz';
import { OPS } from 'pdfjs-dist';
import { verhoeffValid } from '@/helpers/id-card.helper.js';
import { loadPdf } from '@/helpers/pdf-open.js';
import { scanPdfRevisions } from '@/helpers/pdf-trailers.js';
import {
  financialContentCheck,
  hasRule,
  integrityScore,
  readableTextCheck,
  rulesFor,
} from '@/helpers/verification-rules.js';

export { REVIEW_MESSAGE, verificationTooltip } from '@/helpers/verification-ui.js';

const EDITOR_RE =
  /photoshop|gimp|ilovepdf|smallpdf|sejda|pdfescape|microsoft\s+word|libreoffice|openoffice|canva|foxit|nitro\s*pdf|pdf24|soda\s*pdf|inkscape|pdfill/i;

const FONT_PAGE_CAP = 3;
const IMAGE_PAGE_CAP = 2;
const ELA_MAX_EDGE = 800;

const IMAGE_OP_CODES = [
  OPS.paintImageXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageMaskXObjectRepeat,
].filter((code) => code != null);
const IMAGE_OP_SET = new Set(IMAGE_OP_CODES);

let openCvPromise = null;

function fileKind(file) {
  const type = (file && file.type) || '';
  const name = ((file && file.name) || '').toLowerCase();
  if (type.includes('pdf') || name.endsWith('.pdf')) return 'pdf';
  if (type.startsWith('image/') || /\.(png|jpe?g)$/.test(name)) return 'image';
  return 'other';
}

function summarise(checks) {
  const review = checks.some((check) => check.severity === 'review');
  return {
    status: review ? 'review' : 'clear',
    score: integrityScore(checks),
    checks,
  };
}

function needsPixels(file, facts) {
  if (fileKind(file) === 'image') return true;
  return String((facts && facts.extractionMethod) || '').includes('ocr');
}

function createCanvas(width, height) {
  const w = Math.max(1, Math.round(width || 1));
  const h = Math.max(1, Math.round(height || 1));
  if (typeof document === 'undefined') return new OffscreenCanvas(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function canvasToJpegBlob(canvas, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/jpeg', quality });
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/**
 * @param {File} file
 * @param {{ facts?: object, onPartial?: (result: object) => void }} [options]
 * facts come from detection. onPartial is unused; the type's rules finish in one pass.
 */
export async function verifyDocument(file, { facts = {}, onPartial } = {}) {
  const predictedType = facts.predictedType || 'UNKNOWN';
  const rules = rulesFor(predictedType);
  if (!file || fileKind(file) === 'other') {
    return { status: 'skipped', score: null, checks: [], rules };
  }

  try {
    const checks = [];
    const kind = fileKind(file);
    if (kind === 'pdf' && (hasRule(predictedType, 'revisions') || hasRule(predictedType, 'metadata'))) {
      const signals = await scanPdfRevisions(file);
      if (hasRule(predictedType, 'revisions')) checks.push(...signals.checks);
      if (hasRule(predictedType, 'metadata')) checks.push(...metadataChecks(signals.info));
    } else if (kind === 'image' && hasRule(predictedType, 'metadata')) {
      const exif = await inspectExif(file);
      checks.push(
        ...(exif.length
          ? exif
          : [
              {
                code: 'exif-metadata',
                severity: 'pass',
                message: 'Image metadata does not name an editor.',
              },
            ])
      );
    }

    if (hasRule(predictedType, 'financial-content')) checks.push(financialContentCheck(facts));
    if (hasRule(predictedType, 'readable-text')) checks.push(readableTextCheck(facts));
    if (hasRule(predictedType, 'mrz')) checks.push(...mrzRule(facts));
    if (hasRule(predictedType, 'aadhaar')) checks.push(...aadhaarRule(facts));

    const visual = hasRule(predictedType, 'visual') && needsPixels(file, facts);
    const font = hasRule(predictedType, 'font') && kind === 'pdf';
    if (kind === 'pdf' && (font || visual)) {
      checks.push(...(await inspectPdfPages(file, { font, visual })));
    } else if (kind === 'image' && visual) {
      checks.push(...(await inspectImage(file)).checks);
    }

    const result = summarise(checks);
    result.rules = rules;
    if (typeof onPartial === 'function') onPartial(result);
    return result;
  } catch (e) {
    console.warn('[verification] failed', e);
    return {
      status: 'skipped',
      score: null,
      rules,
      checks: [
        {
          code: 'unreadable',
          severity: 'info',
          message: 'Could not read this file for integrity checks.',
          evidence: e && e.message ? e.message : String(e),
        },
      ],
    };
  }
}

async function inspectPdfPages(file, { font, visual }) {
  let pdf = null;
  try {
    pdf = await loadPdf(file);
  } catch (e) {
    console.warn('[verification] pdf open failed', e);
    return [];
  }
  try {
    const checks = [];
    const imagePageNumbers = [];
    const pageCount = Math.min(pdf.numPages, font ? FONT_PAGE_CAP : IMAGE_PAGE_CAP);
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      if (font) {
        const content = await page.getTextContent();
        const textChars = textCharCount(content.items);
        checks.push(...fontChecks(content.items, pageNumber));
        if (textChars === 0 && imagePageNumbers.length < IMAGE_PAGE_CAP) {
          imagePageNumbers.push(pageNumber);
        } else if (visual && textChars > 0 && textChars < 80) {
          const operators = await page.getOperatorList();
          const imageOps = countImageOps(operators.fnArray);
          if (imageOps >= 1 && textChars <= 24) {
            checks.push({
              code: 'pdf-text-overlay',
              severity: 'review',
              message: `Page ${pageNumber} has a short text overlay on an image.`,
              evidence: `${textChars} text characters; ${imageOps} image paint${imageOps === 1 ? '' : 's'}`,
            });
          }
          if (imageOps >= 1 && imagePageNumbers.length < IMAGE_PAGE_CAP) {
            imagePageNumbers.push(pageNumber);
          }
        }
      } else if (visual && imagePageNumbers.length < IMAGE_PAGE_CAP) {
        imagePageNumbers.push(pageNumber);
      }
      releasePage(page);
    }

    if (visual && imagePageNumbers.length) {
      for (const pageNumber of imagePageNumbers) {
        if (pageNumber < 1 || pageNumber > pdf.numPages) continue;
        const page = await pdf.getPage(pageNumber);
        try {
          const canvas = await renderPage(page, ELA_MAX_EDGE);
          checks.push(...(await inspectCanvas(canvas, `page ${pageNumber}`)));
        } catch (e) {
          console.warn('[verification] image checks skipped', e);
        }
        releasePage(page);
      }
    }
    return checks;
  } finally {
    await pdf.destroy().catch(() => {});
  }
}

async function inspectImage(file) {
  const checks = [];
  try {
    const canvas = await fileToCanvas(file);
    checks.push(...(await inspectCanvas(canvas, 'image')));
  } catch (e) {
    console.warn('[verification] image checks skipped', e);
  }
  return { checks };
}

function releasePage(page) {
  if (!page || typeof page.cleanup !== 'function') return;
  try {
    page.cleanup();
  } catch (e) {
    // Page cleanup is optional. A failed release must not fail the check.
  }
}

function parsePdfDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (!value || typeof value !== 'string') return null;
  const match = value.match(/D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/);
  if (!match) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const year = Number(match[1]);
  const month = Number(match[2] || '1');
  const day = Number(match[3] || '1');
  const hour = Number(match[4] || '0');
  const minute = Number(match[5] || '0');
  const second = Number(match[6] || '0');
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
}

function metadataChecks(info) {
  const checks = [];
  const producer = (info && info.Producer) || '';
  const creator = (info && info.Creator) || '';
  const software = `${producer} ${creator}`.trim();
  if (software && EDITOR_RE.test(software)) {
    checks.push({
      code: 'pdf-editor-metadata',
      severity: 'review',
      message: 'Producer or creator names an editor or online PDF tool.',
      evidence: [`Producer: ${producer || '—'}`, `Creator: ${creator || '—'}`].join('; '),
    });
  }

  const created = parsePdfDate(info && info.CreationDate);
  const modified = parsePdfDate(info && info.ModDate);
  if (created && modified && modified.getTime() > created.getTime()) {
    checks.push({
      code: 'pdf-modified-after-create',
      severity: 'review',
      message: 'The PDF was modified after it was created.',
      evidence: `CreationDate ${created.toISOString()}; ModDate ${modified.toISOString()}`,
    });
  }
  if (!checks.length) {
    checks.push({
      code: 'pdf-metadata',
      severity: 'pass',
      message: 'Producer and dates do not show a later edit.',
    });
  }
  return checks;
}

function mrzRule(facts) {
  if (!facts || facts.textChecked === false) {
    return [
      {
        code: 'mrz-checksum',
        severity: 'info',
        message: 'MRZ was not re-read for this split file.',
      },
    ];
  }
  if (!facts.mrzLines || facts.mrzLines.length < 2) {
    return [{ code: 'mrz-checksum', severity: 'info', message: 'No MRZ block was found.' }];
  }
  const failed = mrzChecksumChecks([{ page: facts.mrzPage || 1, text: facts.mrzLines.join('\n') }]);
  if (failed.length) return failed;
  return [
    {
      code: 'mrz-checksum',
      severity: 'pass',
      message: 'The MRZ check digits passed.',
      evidence: `page ${facts.mrzPage || 1}`,
    },
  ];
}

function aadhaarRule(facts) {
  if (!facts || facts.textChecked === false) {
    return [
      {
        code: 'aadhaar-checksum',
        severity: 'info',
        message: 'Aadhaar digits were not re-read for this split file.',
      },
    ];
  }
  if (!facts.aadhaarNumbers || !facts.aadhaarNumbers.length) {
    return [{ code: 'aadhaar-checksum', severity: 'info', message: 'No Aadhaar number was found.' }];
  }
  const text = `Aadhaar ${facts.aadhaarNumbers.join(' ')}`;
  const failed = aadhaarChecksumChecks([{ page: facts.aadhaarPage || 1, text }]);
  if (failed.length) return failed;
  return [
    {
      code: 'aadhaar-checksum',
      severity: 'pass',
      message: 'The Aadhaar number passed the Verhoeff check.',
      evidence: `page ${facts.aadhaarPage || 1}`,
    },
  ];
}

function textCharCount(items) {
  let count = 0;
  for (const item of items || []) {
    if (!item || !item.str) continue;
    count += item.str.replace(/\s/g, '').length;
  }
  return count;
}

function countImageOps(fnArray) {
  let count = 0;
  for (const fn of fnArray || []) {
    if (IMAGE_OP_SET.has(fn)) count += 1;
  }
  return count;
}

function fontChecks(items, pageNumber) {
  const fonts = new Map();
  for (const item of items || []) {
    if (!item || !item.str || !item.fontName) continue;
    const chars = item.str.replace(/\s/g, '').length;
    if (!chars) continue;
    fonts.set(item.fontName, (fonts.get(item.fontName) || 0) + chars);
  }
  if (fonts.size !== 2) return [];

  const ranked = [...fonts.entries()].sort((a, b) => b[1] - a[1]);
  const [dominantName, dominantCount] = ranked[0];
  const [rareName, rareCount] = ranked[1];
  const total = dominantCount + rareCount;
  if (total < 40 || rareCount < 1 || rareCount > 6) return [];
  if (dominantCount / total < 0.9) return [];
  // A page number is often the only glyphs in a second font. A typed-over
  // field is a short run that is not just those digits.
  const rareText = (items || [])
    .filter((item) => item && item.fontName === rareName && item.str)
    .map((item) => item.str)
    .join('')
    .replace(/\s/g, '');
  if (/^\d{1,4}$/.test(rareText)) return [];

  return [
    {
      code: 'pdf-font-overlay',
      severity: 'review',
      message: `Page ${pageNumber} uses a second font for only a few characters.`,
      evidence: `${dominantName} ${dominantCount} chars; ${rareName} ${rareCount} chars`,
    },
  ];
}

async function renderPage(page, maxEdge) {
  const base = page.getViewport({ scale: 1 });
  const scale = maxEdge / Math.max(base.width, base.height);
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(viewport.width, viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return canvas;
}

function flattenMeta(value, out = []) {
  if (value == null) return out;
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const entry of value) flattenMeta(entry, out);
    return out;
  }
  if (typeof value === 'object') {
    for (const key of ['Software', 'ProcessingSoftware', 'CreatorTool', 'History', 'software', 'creatorTool']) {
      if (value[key] != null) flattenMeta(value[key], out);
    }
  }
  return out;
}

async function inspectExif(file) {
  let data = null;
  try {
    data = await exifr.parse(file, { xmp: true, mergeOutput: true });
  } catch (e) {
    return [];
  }
  if (!data) return [];
  const software = flattenMeta(data).join(' ').trim();
  if (!software || !EDITOR_RE.test(software)) return [];
  return [
    {
      code: 'exif-editor',
      severity: 'review',
      message: 'Image metadata names an editor.',
      evidence: software.slice(0, 240),
    },
  ];
}

function loadOpenCv() {
  if (!openCvPromise) {
    openCvPromise = import('@techstark/opencv-js')
      .then((mod) => waitForOpenCv(mod.default || mod))
      .catch((error) => {
        openCvPromise = null;
        throw error;
      });
  }
  return openCvPromise;
}

function waitForOpenCv(cv) {
  if (cv && cv.Mat) return Promise.resolve(cv);
  return new Promise((resolve, reject) => {
    let settled = false;
    const poll = setInterval(() => {
      if (cv && cv.Mat) succeed();
    }, 50);
    const timer = setTimeout(() => fail(new Error('OpenCV did not initialize')), 20000);
    function succeed() {
      if (settled || !cv || !cv.Mat) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      resolve(cv);
    }
    function fail(error) {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      reject(error);
    }
    const previous = cv && cv.onRuntimeInitialized;
    if (cv) {
      cv.onRuntimeInitialized = () => {
        if (typeof previous === 'function') previous();
        succeed();
      };
    }
  });
}

async function fileToCanvas(file) {
  const bitmap = await createImageBitmap(file);
  const canvas = createCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

function resizeCanvas(source, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(source.width, source.height));
  const canvas = createCanvas(source.width * scale, source.height * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function canvasFromBlob(blob) {
  return createImageBitmap(blob).then((bitmap) => {
    const canvas = createCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    return canvas;
  });
}

function matFromCanvas(cv, canvas) {
  const imageData = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
  const mat = new cv.Mat(imageData.height, imageData.width, cv.CV_8UC4);
  mat.data.set(imageData.data);
  return mat;
}

async function inspectCanvas(canvas, label) {
  const cv = await loadOpenCv();
  const small = resizeCanvas(canvas, ELA_MAX_EDGE);
  const blob = await canvasToJpegBlob(small, 0.9);
  if (!blob) return [];
  const recompressed = await canvasFromBlob(blob);

  const original = matFromCanvas(cv, small);
  const again = matFromCanvas(cv, recompressed);
  const diff = new cv.Mat();
  try {
    cv.absdiff(original, again, diff);
    cv.convertScaleAbs(diff, diff, 15, 0);
    const ela = brightBlockSummary(cv, diff);
    const noise = laplacianOutliers(cv, original);
    const checks = [];
    if (ela.clustered && ela.bright >= 3 && ela.fraction >= 0.02 && ela.fraction <= 0.4) {
      checks.push({
        code: 'ela-hotspots',
        severity: 'review',
        message: `Error-level analysis found ${ela.bright} blocks that compress differently (${label}).`,
        evidence: `hotspots ${ela.bright}/${ela.total}`,
      });
    }
    if (noise.outliers >= 2 && noise.fraction >= 0.02 && noise.fraction <= 0.15) {
      checks.push({
        code: 'noise-inconsistency',
        severity: 'review',
        message: `Noise is uneven in part of the image (${label}).`,
        evidence: `outlier blocks ${noise.outliers}/${noise.total}`,
      });
    }
    return checks;
  } finally {
    original.delete();
    again.delete();
    diff.delete();
  }
}

function grayPixels(mat) {
  const width = mat.cols;
  const height = mat.rows;
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    pixels.set(mat.ucharPtr(y).subarray(0, width), y * width);
  }
  return pixels;
}

function blockStats(pixels, width, height, block) {
  const coords = [];
  const stds = [];
  let bright = 0;
  let total = 0;
  for (let y = 0; y + block <= height; y += block) {
    for (let x = 0; x + block <= width; x += block) {
      let sum = 0;
      let sumSq = 0;
      const count = block * block;
      for (let by = 0; by < block; by++) {
        let index = (y + by) * width + x;
        for (let bx = 0; bx < block; bx++) {
          const value = pixels[index];
          sum += value;
          sumSq += value * value;
          index += 1;
        }
      }
      total += 1;
      const mean = sum / count;
      if (mean >= 45) {
        bright += 1;
        coords.push([x, y]);
      }
      const variance = Math.max(0, sumSq / count - mean * mean);
      stds.push(Math.sqrt(variance));
    }
  }
  return { bright, total, coords, stds };
}

function brightBlockSummary(cv, diff) {
  const gray = new cv.Mat();
  try {
    cv.cvtColor(diff, gray, cv.COLOR_RGBA2GRAY);
    const width = gray.cols;
    const height = gray.rows;
    const { bright, total, coords } = blockStats(grayPixels(gray), width, height, 32);
    let clustered = false;
    if (coords.length >= 3 && total > 0) {
      const xs = coords.map((pair) => pair[0]);
      const ys = coords.map((pair) => pair[1]);
      const boxW = (Math.max(...xs) - Math.min(...xs)) / 32 + 1;
      const boxH = (Math.max(...ys) - Math.min(...ys)) / 32 + 1;
      const gridW = Math.max(1, Math.floor(width / 32));
      const gridH = Math.max(1, Math.floor(height / 32));
      clustered = (boxW * boxH) / (gridW * gridH) <= 0.35;
    }
    return { bright, total, fraction: total ? bright / total : 0, clustered };
  } finally {
    gray.delete();
  }
}

function laplacianOutliers(cv, mat) {
  const gray = new cv.Mat();
  const lap = new cv.Mat();
  try {
    cv.cvtColor(mat, gray, cv.COLOR_RGBA2GRAY);
    cv.Laplacian(gray, lap, cv.CV_16S, 3);
    cv.convertScaleAbs(lap, lap);
    const { stds } = blockStats(grayPixels(lap), lap.cols, lap.rows, 64);
    if (stds.length < 4) return { outliers: 0, total: stds.length, fraction: 0 };
    const sorted = [...stds].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    const threshold = Math.max(8, median * 3);
    const outliers = stds.filter((value) => value > threshold).length;
    return { outliers, total: stds.length, fraction: outliers / stds.length };
  } finally {
    gray.delete();
    lap.delete();
  }
}

function mrzLinesFromText(text) {
  if (!text || !text.includes('<')) return [];
  const fromLines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, '').toUpperCase())
    .filter((line) => /^[A-Z0-9<]{28,44}$/.test(line) && (line.match(/</g) || []).length >= 2);
  if (fromLines.length >= 2) return fromLines;

  // A statement page is a long alphanumeric run. Slicing every 30–44 characters
  // allocates thousands of strings and freezes the tab. The MRZ, when present,
  // is a short block of `<` fillers, so only search around those.
  const compact = text.replace(/\s+/g, '').toUpperCase();
  const fillerAt = compact.indexOf('<<');
  if (fillerAt < 0) return [];
  const window = compact.slice(Math.max(0, fillerAt - 90), fillerAt + 180);
  for (const width of [44, 36, 30]) {
    const found = window.match(new RegExp(`[A-Z0-9<]{${width}}`, 'g')) || [];
    const withFiller = found.filter((line) => (line.match(/</g) || []).length >= 2);
    if (withFiller.length >= 2) return withFiller.slice(-3);
  }
  return [];
}

function mrzChecksumChecks(perPage) {
  for (const page of perPage) {
    const lines = mrzLinesFromText(page.text || '');
    if (lines.length < 2) continue;
    const tail = lines.slice(-3);
    let parsed = null;
    for (const combo of [tail, tail.slice(-2)]) {
      if (combo.length < 2) continue;
      try {
        parsed = mrzParse(combo);
        break;
      } catch (e) {
        parsed = null;
      }
    }
    if (!parsed || parsed.valid) continue;
    const failing = (parsed.details || []).filter(
      (detail) => !detail.valid && /check/i.test(`${detail.field || ''} ${detail.label || ''}`)
    );
    if (!failing.length) continue;
    const names = failing.map((detail) => detail.label || detail.field).join(', ');
    return [
      {
        code: 'mrz-checksum',
        severity: 'review',
        message: `MRZ check digit failed (${names}).`,
        evidence: `page ${page.page}; format ${parsed.format}`,
      },
    ];
  }
  return [];
}

function aadhaarChecksumChecks(perPage) {
  for (const page of perPage) {
    const text = page.text || '';
    const mentions = /aadha?\s*ar|uidai|आधार/i.test(text);
    const pattern = mentions
      ? /\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/g
      : /\b[2-9]\d{3}[\s-]\d{4}[\s-]\d{4}\b/g;
    const candidates = text.match(pattern) || [];
    const failing = [...new Set(candidates.map((match) => match.replace(/\D/g, '')))].filter(
      (digits) => digits.length === 12 && !verhoeffValid(digits)
    );
    if (!failing.length) continue;
    return [
      {
        code: 'aadhaar-checksum',
        severity: 'review',
        message: 'An Aadhaar number failed the Verhoeff check.',
        evidence: `page ${page.page}`,
      },
    ];
  }
  return [];
}
