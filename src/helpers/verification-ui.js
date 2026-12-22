export const REVIEW_MESSAGE =
  'This document seems to be tampered with, forged, or faked. Kindly review it manually.';

export function verificationTooltip(result) {
  if (!result) return '';
  const score = result.score == null ? '' : `Integrity score ${result.score}.`;
  if (!result.checks || !result.checks.length) {
    if (result.status === 'clear') {
      return [score, 'No advisory flags. This is not proof the document is authentic.'].filter(Boolean).join('\n');
    }
    if (result.status === 'skipped') return 'This file type is not checked in the browser.';
    return score;
  }
  const lines = result.checks.map((check) =>
    check.evidence ? `${check.message} — ${check.evidence}` : check.message
  );
  return [score, ...lines].filter(Boolean).join('\n');
}
