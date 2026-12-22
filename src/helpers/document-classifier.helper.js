// Client-side document classifier for the sorting PoC.
//
// Implements the pipeline from docs/document-upload-review-and-sorting-poc.md
// (section 2.3):
//   1. Cheap text extraction first: pdfjs getTextContent() for digital PDFs.
//   2. OCR fallback (tesseract.js) for images / scanned PDFs with no text.
//   3. Signal detection: MRZ parse (strong passport signal) + keyword/regex rules.
//   4. Produce { predictedType, confidence, category_id, sub_category_id, matchedSignals }.
// PDFs are scored page by page (see classifyPdf) so a merged packet can be split.
import { parse as mrzParse } from 'mrz';
import documentScanHelper from '@/helpers/document-scan.helper.js';
import { loadPdf } from '@/helpers/pdf-open.js';
import { TYPE_TO_TAXONOMY } from '@/data/taxonomy.js';
import { buildSegments, HIGH_SCORE, resolveDocument } from '@/helpers/document-segments.helper.js';
import { scoreIdCard } from '@/helpers/id-card.helper.js';


// A heading is enough for a marksheet, transcript, or board certificate.
// Roman "XII" is not "X" repeated, and boards print "CLASS-XII" / "CLASS - XII".
const ACADEMIC_HEADINGS = [
  /transcript/i,
  /marksheet/i,
  /marks?\s+sheet/i,
  /grade\s+sheet/i,
  /detailed\s+marks/i,
  /statement\s+of\s+marks/i,
  /marks\s+statement/i,
  /memorandum\s+of\s+marks/i,
  /bachelor\s+of/i,
  /master\s+of/i,
  /degree\s+certificate/i,
  /provisional\s+certificate/i,
  /\bdiploma\b/i,
  /\bGPA\b/,
  /\bCGPA\b/,
  /board\s+of\s+.{0,40}education/i,
  /school\s+education\s+board/i,
  /education\s+board/i,
  /secondary\s+education/i,
  /higher\s+secondary/i,
  /senior\s+secondary/i,
  /intermediate.{0,40}examination/i,
  /indian\s+school\s+certificate/i,
  /school\s+leaving\s+certificate/i,
  /secondary\s+certificate\s+examination/i,
  /(?:\bclass|\bgrade)\s*[-–—:]?\s*(?:xii|xi|x|12th|10th|12|10)\b/i,
];

// These appear on marksheets and on plenty of other forms. They never score alone.
const ACADEMIC_SUPPORT = [
  /\bdegree\b/i,
  /\bsemester\b/i,
  /university\s+of/i,
  /annual\s+examination/i,
  /board\s+examination/i,
  /has\s+passed/i,
  /\broll\s+no\b/i,
  /registration\s+no/i,
  /marks\s+obtained/i,
  /\bseat\s+no\b/i,
  /pre[\s-]?medical/i,
  /pre[\s-]?engineering/i,
];

function countPatternHits(patterns, text) {
  let hits = 0;
  for (const pattern of patterns) {
    if (pattern.test(text)) hits += 1;
  }
  return hits;
}

/**
 * School and university records. One heading (statement of marks, class XII,
 * senior secondary, board of education) is a match. Support phrases only
 * lift that score.
 * @param {string} text
 * @returns {number} 0..1
 */
function scoreAcademicDocument(text) {
  if (!text) return 0;
  const body = text.replace(/\s+/g, ' ');
  const headings = countPatternHits(ACADEMIC_HEADINGS, body);
  if (headings === 0) return 0;
  const support = countPatternHits(ACADEMIC_SUPPORT, body);
  return Math.min(1, 0.85 + 0.05 * (headings - 1) + 0.02 * Math.min(support, 3));
}

// One brand or report title is enough. CEFR, "band score", and "Pearson" also
// appear on transcripts and textbooks, so they are not headings and never score alone.
// Pearson prints the id as PTE##########, with no word boundary after PTE,
// so a bare \bPTE\b misses that form.
const ENGLISH_GATE = /\b(?:IELTS|TOEFL|PTE|ELLT|Duolingo|ESOL)\b|PTE\d{4,}|test\s+report\s+form|cambridge\s+english|english\s+language\s+level\s+test/i;
const ENGLISH_HEADINGS = [
  /\bELLT\b/,
  /oxford\s*ellt/i,
  /english\s+language\s+level\s+test/i,
  /\bIELTS\b/,
  /\bTOEFL\b/,
  /\bPTE\b/,
  /PTE\d{4,}/i,
  /duolingo\s+english\s+test/i,
  /test\s+report\s+form/i,
  /cambridge\s+english/i,
  /\bESOL\b/,
];

/**
 * IELTS, TOEFL, PTE, Duolingo, and Oxford ELLT score reports.
 * The gate misses, or no heading matches: 0. The first heading is 0.9.
 * @param {string} text
 * @returns {number} 0 or 0.9
 */
function scoreEnglishTest(text) {
  if (!text) return 0;
  const body = text.replace(/\s+/g, ' ');
  if (!ENGLISH_GATE.test(body)) return 0;
  for (const pattern of ENGLISH_HEADINGS) {
    if (pattern.test(body)) return 0.9;
  }
  return 0;
}

// Data-driven, tunable rule table. Each rule maps to a type in TYPE_TO_TAXONOMY.
const RULES = [
  {
    type: 'OFFER',
    // One category for a letter of acceptance / offer, a UK confirmation or
    // certificate of acceptance (CAS), and an Australian confirmation of
    // enrolment (CoE).
    test: (text) => {
      const signals = [
        /letter of acceptance/i,
        /letter of offer/i,
        /offer you admission/i,
        /offer of admission/i,
        /unconditional offer/i,
        /certificate of acceptance/i,
        /confirmation of acceptance/i,
        /acceptance for studies/i,
        /confirmation[- ]of[- ]enrol+ment/i,
        /overseas student confirmation/i,
        // A lone "CAS" is not enough: passport scans split "CASE" / "CONTACT"
        // into that token. A real CAS letter also says "confirmation of acceptance".
        // Malaysian EMGS / Immigration student-pass approval. It cites a
        // passport number, so without these phrases it scores as a passport.
        /approval of foreign student/i,
        /student pass application/i,
        /studying in malaysia/i,
        /\bEMGS\b/,
      ];
      const hits = signals.filter((rx) => rx.test(text)).length;
      if (hits === 0) return 0;
      return Math.min(1, 0.8 + 0.1 * (hits - 1));
    },
  },
  {
    type: 'VISA',
    // Australian grant and refusal letters (Home Affairs). One strong phrase is
    // enough; several phrases raise it to 1.0 so it beats a passing "passport"
    // mention on the same letter.
    test: (text) => {
      const signals = [
        /we have granted you a [\s\S]{0,60}visa/i,
        /notification of refusal of application/i,
        /application for this visa has been refused/i,
        /visa conditions/i,
        /\bvevo\b/i,
        /subclass\s+\d{3}/i,
        /date of visa application/i,
        /date of grant/i,
        /migration regulations/i,
      ];
      const hits = signals.filter((rx) => rx.test(text)).length;
      if (hits === 0) return 0;
      return Math.min(1, 0.75 + 0.1 * (hits - 1));
    },
  },
  {
    type: 'ID_CARD',
    // Aadhaar and PAN are one Identification category, so consecutive cards
    // stay a single range. Phrases outrank a passing "account number" hit,
    // which "Permanent Account Number" would otherwise score as financial.
    test: (text) => scoreIdCard(text),
  },
  {
    type: 'PASSPORT',
    // Score only evidence that belongs on the passport itself.
    // A citation ("Passport No.", "ID Type: PASSPORT") scores 0 so a letter or
    // score report that merely names a passport is not classified as one.
    test: (text, lines) => {
      if (tryMrz(lines) || hasMrzInText(text) || hasTd3Prefix(text)) return 1.0;
      if (hasMrzLikeLine(lines)) return 0.95;

      // Observations / emergency-contact page. The word "passport" is often
      // only in the other language, so the English heading has to carry it.
      if (/personal data and emergency[\s.-]*contact/i.test(text)) return 0.95;
      if (/emergency[\s.-]*contact/i.test(text) && /republic of/i.test(text)) return 0.9;

      // Drop citation phrases before looking for a heading or a garbled token.
      const body = text
        .replace(/id\s*type\s*:\s*passports?\b/gi, ' ')
        .replace(/\bpassports?\s*(?:no|number|num)\b\.?/gi, ' ');

      const hasHeading = /\bpassport\b/i.test(body);
      const hasGarbled = /passp(?!orts?\b)\w*/i.test(body);
      const biodataLabels = [
        /nationality/i,
        /place of birth/i,
        /date of issue/i,
        /date of expiry/i,
        /issuing authority/i,
        /type\s*\/\s*code/i,
      ];
      const labelHits = biodataLabels.filter((rx) => rx.test(text)).length;

      // Biodata page: a real heading, or OCR that mangled it, plus two field labels.
      if ((hasHeading || hasGarbled) && labelHits >= 2) return 1.0;

      // Observations / endpaper. "government of" alone is not enough.
      const tokenNear = (phrase) =>
        new RegExp(`passp\\w*[\\s\\S]{0,80}${phrase}|${phrase}[\\s\\S]{0,80}passp\\w*`, 'i').test(text);
      if (
        tokenNear('property of') ||
        tokenNear('gove?rn?ment of') ||
        /lost\s+passp\w*/i.test(text)
      ) {
        return 0.9;
      }

      // Partial OCR ("Passpod" + "Nationality") stays above the autofill line
      // so the sharper page scan can still upgrade it to an MRZ.
      if (
        hasGarbled &&
        /(nationality|place of birth|date of (issue|expiry)|republic of)/i.test(text)
      ) {
        return 0.75;
      }

      return 0;
    },
  },
  {
    type: 'ENGLISH_TEST',
    // One report title (IELTS, PTE, Oxford ELLT, …) is a match. Shared words
    // such as CEFR and "band score" are not, so a transcript is not an English test.
    test: (text) => scoreEnglishTest(text),
  },
  {
    type: 'CV',
    keywords: [/curriculum vitae/i, /\bresume\b/i, /\bC\.?V\.?\b/, /work experience/i, /professional summary/i, /career objective/i, /employment history/i, /skills? (&|and) /i],
  },
  {
    type: 'ACADEMIC',
    // Headings score on their own. Roll numbers, GPA, and "marks obtained"
    // only raise that score — they show up on forms that are not marksheets.
    test: (text) => scoreAcademicDocument(text),
  },
  {
    type: 'LOR',
    keywords: [/letter of recommendation/i, /to whom it may concern/i, /i am pleased to recommend/i, /\brecommend(ation)?\b/i, /reference letter/i],
  },
  {
    type: 'FINANCIAL',
    keywords: [
      /bank statement/i, /account statement/i, /statement of account/i, /transactions? statement/i,
      // "balance" is often the only hit (one hit = 0.6). Real statements also
      // print these labels; OCR sometimes drops a letter ("Balnce").
      /account balance/i, /available balance/i, /opening balance/i, /closing balance/i,
      /current balance/i, /balance brought forward/i, /bal[ae]?nce/i,
      /account number/i, /account\s*no\.?\b/i, /account type/i, /savings account/i,
      /statement from\b/i, /statement generation/i, /value date/i,
      /debit\s+credit/i, /cash withdrawal/i,
      /\bIFSC\b/, /\bIBAN\b/, /\bMICR\b/, /swift code/i, /sort code/i,
      // Fixed / term deposit advice. These receipts say "term deposit" and
      // "maturity value" rather than "bank statement" or "debit credit", so a
      // statement-only match stayed at one hit (0.6).
      /fixed deposit/i, /term deposit/i, /deposit advice/i, /deposit receipt/i,
      /maturity value/i, /principal amt/i, /annualised yield/i,
      // Vietnamese statements ("sao kê", NAPAS transfers). The text layer of
      // these scans often keeps the transfer lines and drops the header.
      /sao k[eê]/i, /chuyen tien/i, /napas/i, /noi dung/i,
    ],
  },
];

/**
 * Detect an MRZ-like line even when the `mrz` parser can't validate it (noisy OCR).
 * The machine-readable zone is a long run of A-Z/0-9 and the `<` filler char,
 * which almost never appears in ordinary document text.
 */
/**
 * Find an MRZ even when OCR did not put it on its own line.
 * `<<` is the surname separator; the second TD3 line starts with the
 * passport number, a check digit, and a 3-letter nationality.
 */
/** TD3 biodata line starts with P< and a 3-letter country code, e.g. P<BGD. */
function hasTd3Prefix(text) {
  if (!text) return false;
  const compact = text.replace(/\s+/g, '').toUpperCase();
  return /P<[A-Z]{3}[A-Z0-9<]{5,}/.test(compact);
}

function hasMrzInText(text) {
  if (!text) return false;
  const compact = text.replace(/\s+/g, '').toUpperCase();
  if (/[A-Z0-9<]{2,}<<[A-Z<]{6,}/.test(compact)) return true;
  return /[A-Z0-9<]{8,}<[0-9O][A-Z]{3}[0-9O]{6}/.test(compact);
}

function hasMrzLikeLine(lines) {
  if (!lines || !lines.length) return false;
  return lines.some((l) => {
    const s = l.replace(/\s+/g, '').toUpperCase();
    if (s.length < 28 || !/^[A-Z0-9<]+$/.test(s)) return false;
    // Require the MRZ filler signature: `<<` (surname/given-name separator) or a
    // high count of `<`. This avoids false positives from ordinary OCR'd text
    // that merely merges into an all-caps run with a single stray `<`.
    const fillerCount = (s.match(/</g) || []).length;
    return s.includes('<<') || fillerCount >= 3;
  });
}

/**
 * Try to parse MRZ lines (feed the last 2-3 lines of OCR/text).
 */
function tryMrz(lines) {
  if (!lines || !lines.length) return false;
  // MRZ is typically the last 2 (TD3) or 3 (TD1) lines of ~30/44 OCR-B chars.
  const candidates = lines
    .map((l) => l.replace(/\s+/g, '').toUpperCase())
    .filter((l) => /^[A-Z0-9<]{28,44}$/.test(l));
  if (candidates.length < 2) return false;
  const tail = candidates.slice(-3);
  for (const combo of [tail, tail.slice(-2)]) {
    try {
      if (mrzParse(combo).valid) return true;
    } catch (e) {
      /* ignore and try next combo */
    }
  }
  return false;
}

/**
 * Score a single rule against the extracted text.
 * @returns {number} 0..1 confidence
 */
function scoreRule(rule, text, lines) {
  if (rule.test) return rule.test(text, lines);
  const hits = rule.keywords.filter((rx) => rx.test(text)).length;
  // more hits -> higher confidence (0.6 .. 1.0), 0 hits -> 0
  return hits === 0 ? 0 : Math.min(1, 0.6 + 0.2 * (hits - 1));
}

/**
 * Pull embedded text from a digital PDF, per page.
 * @param {File} file
 * @returns {Promise<Array<{ page: number, text: string }>>}
 */
export async function extractPdfTextPerPage(file) {
  const pdf = await loadPdf(file);
  try {
    const perPage = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items.map((i) => i.str).join(' ');
      perPage.push({ page: pageNumber, text });
      if (typeof page.cleanup === 'function') page.cleanup();
    }
    return perPage;
  } finally {
    await pdf.destroy().catch(() => {});
  }
}

/**
 * Extract text from a file: embedded PDF text first, OCR fallback.
 * @param {File} file
 * @returns {Promise<{ text: string, perPage: Array<{page:number,text:string}> }>}
 */
export async function extractText(file, { forceOcr = false } = {}) {
  const type = file.type || '';
  const name = (file.name || '').toLowerCase();

  // Plain text: read directly, no OCR / PDF needed.
  if (!forceOcr && (type.startsWith('text/') || name.endsWith('.txt'))) {
    const text = await file.text();
    return { text, perPage: [{ page: 1, text }], method: 'plain-text' };
  }

  // PDF: try embedded text first (cheap), fall back to OCR if little/no text.
  if (type.includes('pdf') || name.endsWith('.pdf')) {
    if (!forceOcr) {
      try {
        const perPage = await extractPdfTextPerPage(file);
        const joined = perPage.map((p) => p.text).join('\n');
        if (joined.trim().length > 20) {
          return { text: joined, perPage, method: 'pdf-text' };
        }
      } catch (e) {
        console.warn('[classifier] PDF text extraction failed, will OCR:', e);
      }
    }
    const { canvas } = await documentScanHelper.drawFileToCanvas(file);
    const ocr = await documentScanHelper.readTextFromImage(canvas);
    const text = ocr.text || '';
    return { text, perPage: [{ page: 1, text }], method: 'pdf-ocr' };
  }

  // Images: OCR.
  if (type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/.test(name)) {
    const { canvas } = await documentScanHelper.drawFileToCanvas(file);
    const ocr = await documentScanHelper.readTextFromImage(canvas);
    const text = ocr.text || '';
    return { text, perPage: [{ page: 1, text }], method: 'image-ocr' };
  }

  // Anything else (.doc/.docx/.xls/.zip...) cannot be read client-side here.
  return { text: '', perPage: [{ page: 1, text: '' }], method: 'unsupported' };
}

/**
 * Classify a file and map the prediction to the gsp-portal taxonomy.
 * PDFs are scored per page so a merged packet can be reported as ranges.
 * @param {File} file
 * @returns {Promise<{
 *   predictedType: string, confidence: number,
 *   category_id: number|null, sub_category_id: number|null,
 *   label: string|null, matchedSignals: string[],
 *   perPage: Array<{page:number,text:string}>,
 *   segments: Array<object>, canSplit: boolean
 * }>}
 */
// A keyword pile-up can outscore a real card or passport. These checks are
// specific enough that a strong hit wins the page even when a generic rule
// (academic, financial, CV) scored higher on the same text.
const PRECISE_TYPES = new Set(['ID_CARD', 'PASSPORT', 'VISA', 'OFFER', 'ENGLISH_TEST']);

function scoreText(text) {
  const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
  return RULES
    .map((r) => ({ type: r.type, confidence: scoreRule(r, text, lines) }))
    .filter((r) => r.confidence > 0)
    // Equal scores: a score report that lists "ID Type: PASSPORT" should not
    // beat an equally confident English-test (or other) match.
    .sort((a, b) => b.confidence - a.confidence || (a.type === 'PASSPORT') - (b.type === 'PASSPORT'));
}

function isPdfFile(file) {
  const type = file.type || '';
  const name = (file.name || '').toLowerCase();
  return type.includes('pdf') || name.endsWith('.pdf');
}

function bestOf(scored) {
  return scored && scored.length ? scored[0] : null;
}

function scorePage(text) {
  const scored = scoreText(text);
  const precise = scored
    .filter((hit) => PRECISE_TYPES.has(hit.type) && hit.confidence >= HIGH_SCORE)
    .sort((a, b) => b.confidence - a.confidence)[0];
  const best = precise || bestOf(scored);
  return {
    text,
    type: best ? best.type : 'UNKNOWN',
    confidence: best ? best.confidence : 0,
    scored,
    precise: !!precise,
  };
}

function preferRead(next, current) {
  if (!current) return true;
  if (next.precise && !current.precise) return true;
  if (current.precise && !next.precise) return false;
  return next.confidence > current.confidence;
}

function looksLikeProse(text) {
  const words = text.match(/\b[A-Za-z]{2,}\b/g) || [];
  let common = 0;
  for (const word of words) {
    if (/^(the|and|of|to|in|for|is|this|that|with|was|are|on|at|by|from|or|be|as|an|it|have|has|not)$/i.test(word)) {
      common += 1;
      if (common >= 4) return true;
    }
  }
  return false;
}

// A scanned page can produce two reads (the whole page, and a crop of the ink).
// Keep the read with a strong identity / passport / visa hit. Otherwise keep
// the higher score, so a small PAN card is not thrown away for full-page noise.
function bestPageScore(part) {
  const candidates = [part?.text || '', part?.altText || ''].filter((t) => t.trim());
  if (!candidates.length) return scorePage('');
  let best = null;
  for (const candidate of candidates) {
    const rescored = scorePage(candidate);
    if (preferRead(rescored, best)) best = rescored;
  }
  return best;
}

/** Highest confidence each type reached on any single page. */
function aggregateScores(pageScores) {
  const byType = new Map();
  for (const page of pageScores) {
    for (const hit of page.scored || []) {
      const prev = byType.get(hit.type) || 0;
      if (hit.confidence > prev) byType.set(hit.type, hit.confidence);
    }
  }
  return [...byType.entries()]
    .map(([type, confidence]) => ({ type, confidence }))
    .sort((a, b) => b.confidence - a.confidence || (a.type === 'PASSPORT') - (b.type === 'PASSPORT'));
}

function resultFromWinner({ predictedType, confidence, scored, method, text, perPage, segments, canSplit }) {
  const taxonomy = predictedType && predictedType !== 'UNKNOWN' ? TYPE_TO_TAXONOMY[predictedType] : null;
  return {
    predictedType: predictedType || 'UNKNOWN',
    confidence: confidence || 0,
    category_id: taxonomy ? taxonomy.category_id : null,
    sub_category_id: taxonomy ? taxonomy.sub_category_id : null,
    label: taxonomy ? taxonomy.label : null,
    matchedSignals: (scored || []).map((s) => s.type),
    extractionMethod: method,
    textLength: (text || '').trim().length,
    textSnippet: (text || '').trim().slice(0, 400),
    scored: scored || [],
    perPage,
    segments,
    canSplit,
  };
}

function logResult(file, result) {
  console.debug(
    `[classifier] ${file.name} -> ${result.predictedType} (${Math.round(result.confidence * 100)}%) ` +
      `via ${result.extractionMethod}, ${result.textLength} chars` +
      (result.canSplit ? `, ${result.segments.length} segments` : ''),
    { scored: result.scored, segments: result.segments, snippet: result.textSnippet }
  );
}

// A digital page already holds its words, including a statement table that is
// not prose. Rasterising it again (scale 2.8, then sideways) runs on the main
// thread and freezes the tab for the length of the statement.
const READABLE_EMBEDDED_CHARS = 120;

function embeddedCharCount(text) {
  return (text || '').replace(/\s+/g, '').length;
}

/**
 * Score every PDF page on its own. Joining the pages first mixes a passport
 * into a bank statement and hides the ranges a split needs.
 */
async function classifyPdf(file) {
  let perPage = [];
  let method = 'pdf-text';
  // Text actually stored in the PDF, before any OCR replaces it. A real letter
  // that matches no rule stays as it is; a scan with an empty layer can be turned.
  let embeddedText = new Map();
  try {
    perPage = await extractPdfTextPerPage(file);
    embeddedText = new Map(perPage.map((p) => [p.page, p.text || '']));
  } catch (e) {
    console.warn('[classifier] PDF text extraction failed, will OCR:', e);
  }

  if (!perPage.length) {
    try {
      // Scale 2.2 misses the word "Passport" on small endpaper scans
      // (e.g. "lost Passport" reads as "ost Passer"). 2.8 recovers it.
      perPage = await documentScanHelper.ocrPdfPages(file, {
        scale: 2.8,
        maxPages: Number.POSITIVE_INFINITY,
      });
      method = 'pdf-ocr-pages';
    } catch (e) {
      console.warn('[classifier] full-PDF OCR failed:', e);
      perPage = [{ page: 1, text: '' }];
      // The scan already failed; don't run the weak-page OCR pass on it again.
      method = 'pdf-ocr-pages';
    }
  }

  const pageScores = perPage.map((p) => ({ page: p.page, ...bestPageScore(p) }));

  // OCR a page only when its text layer is too thin to trust. A moderate
  // keyword score on a real statement page does not need a second read.
  if (method === 'pdf-text') {
    const weakPages = pageScores
      .filter((p) => {
        if (p.precise || p.confidence >= HIGH_SCORE) return false;
        return embeddedCharCount(embeddedText.get(p.page)) < READABLE_EMBEDDED_CHARS;
      })
      .map((p) => p.page);
    if (weakPages.length) {
      try {
        const parts = await documentScanHelper.ocrPdfPages(file, { scale: 2.8, pages: weakPages });
        let improved = false;
        for (const part of parts) {
          const current = pageScores.find((p) => p.page === part.page);
          if (!current) continue;
          const best = bestPageScore(part);
          if (preferRead(best, current)) {
            current.text = best.text;
            current.type = best.type;
            current.confidence = best.confidence;
            current.scored = best.scored;
            current.precise = best.precise;
            improved = true;
          } else if (best.text.trim() && !current.text.trim()) {
            // Keep the scan even when no rule matches. An empty string is
            // treated as a blank cover and would be labelled as the next document.
            current.text = best.text;
          }
        }
        if (improved) method = 'pdf-ocr-pages';
      } catch (e) {
        console.warn('[classifier] weak-page OCR failed:', e);
      }
    }
  }

  // A sideways photo matches no rule. Turn only those pages, and keep the
  // read only when a rule actually hits. Ordinary prose that simply matches
  // no category is left alone.
  try {
    const missed = pageScores.filter((p) => {
      const text = p.text || '';
      const letters = (text.match(/[A-Za-z]/g) || []).length;
      const embedded = embeddedText.get(p.page) || '';
      const readableLayer =
        embeddedCharCount(embedded) >= READABLE_EMBEDDED_CHARS ||
        (embedded.trim().length >= 40 && looksLikeProse(embedded));
      return p.type === 'UNKNOWN' && letters >= 15 && !readableLayer;
    });
    if (missed.length) {
      const turned = await documentScanHelper.ocrPdfTurns(file, {
        pages: missed.map((p) => p.page),
        accept: (text) => scorePage(text).confidence >= HIGH_SCORE,
      });
      let improved = false;
      for (const part of turned) {
        const current = pageScores.find((p) => p.page === part.page);
        if (!current) continue;
        for (const candidate of part.texts || []) {
          const rescored = scorePage(candidate);
          if (rescored.confidence > 0 && preferRead(rescored, current)) {
            current.text = rescored.text;
            current.type = rescored.type;
            current.confidence = rescored.confidence;
            current.scored = rescored.scored;
            current.precise = rescored.precise;
            improved = true;
          }
        }
      }
      if (improved) method = 'pdf-ocr-pages';
    }
  } catch (e) {
    console.warn('[classifier] sideways-page OCR failed:', e);
  }

  const decision = resolveDocument(pageScores);
  const segments = decision.segments;
  const canSplit = decision.canSplit;
  const scored = aggregateScores(pageScores);
  const text = pageScores.map((p) => p.text).join('\n');
  const perPageText = pageScores.map((p) => ({ page: p.page, text: p.text }));
  const predictedType = decision.predictedType;
  const confidence = decision.confidence;

  return resultFromWinner({
    predictedType,
    confidence,
    scored,
    method,
    text,
    perPage: perPageText,
    segments,
    canSplit,
  });
}

async function classifyOther(file) {
  const { text, perPage, method } = await extractText(file);
  const scored = scoreText(text);
  const best = bestOf(scored);
  const predictedType = best ? best.type : 'UNKNOWN';
  const confidence = best ? best.confidence : 0;
  const segments = buildSegments([
    { page: 1, type: predictedType, confidence, inherited: false },
  ]);
  return resultFromWinner({
    predictedType,
    confidence,
    scored,
    method,
    text,
    perPage,
    segments,
    canSplit: false,
  });
}

export async function classifyFile(file) {
  const result = isPdfFile(file) ? await classifyPdf(file) : await classifyOther(file);
  logResult(file, result);
  return result;
}

export default { classifyFile, extractText, extractPdfTextPerPage };
