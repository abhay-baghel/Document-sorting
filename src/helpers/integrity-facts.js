// Compact signals taken from text the detector already read.
// The full page text stays in the detection worker.

const AMOUNT =
  /(?:₹|rs\.?|inr|usd|\$)\s?\d|\b\d{1,3}(?:,\d{2,3})+(?:\.\d{2})?\b|\b\d{5,}(?:\.\d{2})?\b|\b\d+\.\d{2}\b/i;
const DATE =
  /\b\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4}/i;
const ACCOUNT = /account\s*(?:number|no\.?|name)\b|\bifsc\b|\biban\b|\bmicr\b/i;
const AADHAAR = /\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/g;

function mrzLines(text) {
  if (!text || !text.includes('<')) return [];
  const compact = text.replace(/\s+/g, '').toUpperCase();
  const fillerAt = compact.indexOf('<<');
  if (fillerAt < 0) return [];
  const window = compact.slice(Math.max(0, fillerAt - 90), fillerAt + 180);
  const found = window.match(/[A-Z0-9<]{30,44}/g) || [];
  return found.filter((line) => (line.match(/</g) || []).length >= 2).slice(-3);
}

export function buildIntegrityFacts(result) {
  const pages = (result && result.perPage) || [];
  const facts = {
    predictedType: (result && result.predictedType) || 'UNKNOWN',
    categoryId: result ? result.category_id : null,
    subCategoryId: result ? result.sub_category_id : null,
    confidence: result ? result.confidence : 0,
    extractionMethod: result ? result.extractionMethod : '',
    textLength: result ? result.textLength || 0 : 0,
    textChecked: true,
    pageCount: pages.length,
    hasAmount: false,
    hasDate: false,
    hasAccount: false,
    mrzLines: [],
    mrzPage: null,
    aadhaarNumbers: [],
    aadhaarPage: null,
  };

  for (const page of pages) {
    const text = page.text || '';
    if (!facts.hasAmount && AMOUNT.test(text)) facts.hasAmount = true;
    if (!facts.hasDate && DATE.test(text)) facts.hasDate = true;
    if (!facts.hasAccount && ACCOUNT.test(text)) facts.hasAccount = true;
    if (!facts.mrzLines.length) {
      const lines = mrzLines(text);
      if (lines.length) {
        facts.mrzLines = lines;
        facts.mrzPage = page.page;
      }
    }
    if (!facts.aadhaarNumbers.length && /aadha|uidai|आधार|\d{4}/i.test(text)) {
      const matches = text.match(AADHAAR) || [];
      const numbers = [...new Set(matches.map((match) => match.replace(/\D/g, '')))].filter(
        (digits) => digits.length === 12
      );
      if (numbers.length) {
        facts.aadhaarNumbers = numbers.slice(0, 3);
        facts.aadhaarPage = page.page;
      }
    }
  }

  return facts;
}
