// Group per-page classifier scores into consecutive document ranges.
//
// A page is "confident" only above the autofill line (0.6). A page at or above
// HIGH_SCORE is a strong read (an identity card, an MRZ, a marksheet with
// several headings). Strong pages of different types stay separate sections.
// The whole PDF becomes one tag only when most pages share a category and no
// other page is a strong read of a different type.

import { TYPE_TO_TAXONOMY } from '../data/taxonomy.js';

export const CONFIDENT_THRESHOLD = 0.6;
// Structural checks and several keyword hits land here. One generic keyword
// (0.6) or two (0.8) does not override a different strong page.
export const HIGH_SCORE = 0.85;

function isConfident(page) {
  return page.type !== 'UNKNOWN' && page.confidence > CONFIDENT_THRESHOLD;
}

function isStrong(page) {
  return page.type !== 'UNKNOWN' && page.confidence >= HIGH_SCORE;
}

// A cover sheet is almost empty. A card whose full-page scan only recovered a
// few dozen letters is not a cover — it must not be relabelled as the next document.
function isThin(page) {
  return ((page.text || '').match(/[A-Za-z]/g) || []).length < 15;
}

function previousConfident(pages, index) {
  for (let i = index - 1; i >= 0; i--) {
    if (isConfident(pages[i])) return pages[i];
  }
  return null;
}

function nextConfident(pages, index) {
  for (let i = index + 1; i < pages.length; i++) {
    if (isConfident(pages[i])) return pages[i];
  }
  return null;
}

function inherit(page, type) {
  return { ...page, type, inherited: true };
}

function asUnknown(page) {
  return { ...page, type: 'UNKNOWN', confidence: 0, inherited: false };
}

/**
 * Attach weak or unknown pages to a neighbouring confident type.
 * @param {Array<{ page: number, type: string, confidence: number }>} pages
 */
export function smoothPages(pages) {
  const confidentTypes = new Set(pages.filter(isConfident).map((p) => p.type));

  if (confidentTypes.size === 0) {
    const weakTypes = new Set(
      pages.filter((p) => p.type !== 'UNKNOWN' && p.confidence > 0).map((p) => p.type)
    );
    // One weak type across the file (a short transcript, a faint statement):
    // absorb blank pages into it. Two weak types stay separate so a split is
    // still offered.
    if (weakTypes.size === 1) {
      const only = [...weakTypes][0];
      return pages.map((p) => (p.type === only ? { ...p, inherited: false } : inherit(p, only)));
    }
    return pages.map((p) => ({ ...p, inherited: false }));
  }

  return pages.map((page, index) => {
    if (isConfident(page)) return { ...page, inherited: false };

    const prev = previousConfident(pages, index);
    const next = nextConfident(pages, index);

    if (prev && next && prev.type === next.type) return inherit(page, prev.type);

    if (prev && next && prev.type !== next.type) {
      // A weak hit that agrees with one neighbour is the edge of that document.
      // A page that agrees with neither stays unclassified.
      if (page.confidence > 0 && page.type === next.type) return inherit(page, next.type);
      if (page.confidence > 0 && page.type === prev.type) return inherit(page, prev.type);
      return asUnknown(page);
    }

    if (prev && !next) return inherit(page, prev.type);
    // A blank cover joins the document that follows. A page that already has
    // its own text (an unread card in front of a marksheet) does not.
    if (!prev && next && (isThin(page) || (page.confidence > 0 && page.type === next.type))) {
      return inherit(page, next.type);
    }
    return { ...page, inherited: false };
  });
}

function taxonomyFor(type) {
  const known = TYPE_TO_TAXONOMY[type];
  if (!known) {
    return { label: 'Unclassified', category_id: null, sub_category_id: null };
  }
  return {
    label: known.label,
    category_id: known.category_id,
    sub_category_id: known.sub_category_id,
  };
}

/**
 * Collapse consecutive pages of the same type into inclusive 1-based ranges.
 * Confidence is the best score the type earned on its own (not an inherited page).
 * @param {Array<{ page: number, type: string, confidence: number, inherited?: boolean }>} pages
 */
export function buildSegments(pages) {
  const segments = [];
  for (const page of pages) {
    const last = segments[segments.length - 1];
    if (last && last.type === page.type) {
      last.endPage = page.page;
      if (!page.inherited) last.confidence = Math.max(last.confidence, page.confidence);
      continue;
    }
    const taxonomy = taxonomyFor(page.type);
    segments.push({
      type: page.type,
      label: taxonomy.label,
      category_id: taxonomy.category_id,
      sub_category_id: taxonomy.sub_category_id,
      confidence: page.inherited ? 0 : page.confidence,
      startPage: page.page,
      endPage: page.page,
    });
  }
  return segments;
}

/** True when the PDF contains at least two real document types, or an unread run beside a detected one. */
export function canSplitSegments(segments) {
  const typed = segments.filter((s) => s.type && s.type !== 'UNKNOWN');
  const types = new Set(typed.map((s) => s.type));
  if (types.size >= 2) return true;
  const unknown = segments.some((s) => s.type === 'UNKNOWN');
  return types.size === 1 && unknown;
}

function majorityType(pages) {
  const counts = new Map();
  for (const page of pages) {
    if (!isConfident(page)) continue;
    counts.set(page.type, (counts.get(page.type) || 0) + 1);
  }
  let winner = null;
  let winnerCount = 0;
  for (const [type, count] of counts) {
    if (count > pages.length / 2 && count > winnerCount) {
      winner = type;
      winnerCount = count;
    }
  }
  return winner;
}

/**
 * Decide whether the PDF is one document or several sections.
 * Strong pages keep the type they scored. A strict majority becomes one tag
 * only when every other page is a weak read.
 * @param {Array<{ page: number, type: string, confidence: number, text?: string }>} pages
 */
export function resolveDocument(pages) {
  const strongTypes = new Set(pages.filter(isStrong).map((p) => p.type));
  const majority = majorityType(pages);
  const confidentTypes = new Set(pages.filter(isConfident).map((p) => p.type));
  const otherStrong = [...strongTypes].some((type) => type !== majority);
  // A card scan that produced text but no type must stay its own section.
  // Folding it into the transcript is what labelled pages 1–4 as academic.
  const unreadSubstantial = pages.some((p) => p.type === 'UNKNOWN' && !isThin(p));

  const split =
    strongTypes.size >= 2 ||
    (!!majority && otherStrong) ||
    (!majority && confidentTypes.size >= 2) ||
    (unreadSubstantial && (confidentTypes.size >= 1 || strongTypes.size >= 1));

  if (!split) {
    const type =
      majority ||
      (strongTypes.size === 1 ? [...strongTypes][0] : null) ||
      [...confidentTypes][0] ||
      'UNKNOWN';
    const confidence =
      type === 'UNKNOWN'
        ? 0
        : Math.max(0, ...pages.filter((p) => p.type === type).map((p) => p.confidence));
    const painted = pages.map((p) => ({
      ...p,
      type,
      inherited: p.type !== type,
      confidence: p.type === type ? p.confidence : 0,
    }));
    return {
      pages: painted,
      segments: buildSegments(painted),
      canSplit: false,
      predictedType: type,
      confidence,
    };
  }

  const smoothed = smoothPages(pages);
  const segments = buildSegments(smoothed);
  const best = [...pages]
    .filter((p) => p.type !== 'UNKNOWN')
    .sort((a, b) => b.confidence - a.confidence)[0];
  return {
    pages: smoothed,
    segments,
    canSplit: canSplitSegments(segments),
    predictedType: best ? best.type : 'UNKNOWN',
    confidence: best ? best.confidence : 0,
  };
}
