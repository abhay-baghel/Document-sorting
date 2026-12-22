// Which integrity checks run for each detected document type.
// Structural checks read the PDF trailer. Content checks use the short fact
// sheet detection already built, so a statement is not parsed a second time.
// Visual checks are only listed for identity documents.

export const VERIFICATION_RULES = {
  FINANCIAL: ['revisions', 'metadata', 'financial-content'],
  PASSPORT: ['revisions', 'metadata', 'mrz', 'font', 'visual'],
  ID_CARD: ['revisions', 'metadata', 'aadhaar', 'font', 'visual'],
  ACADEMIC: ['revisions', 'metadata', 'readable-text'],
  CV: ['revisions', 'metadata', 'readable-text'],
  LOR: ['revisions', 'metadata', 'readable-text'],
  ENGLISH_TEST: ['revisions', 'metadata', 'readable-text'],
  WORK_EXPERIENCE: ['revisions', 'metadata', 'readable-text'],
  VISA: ['revisions', 'metadata', 'readable-text'],
  OFFER: ['revisions', 'metadata', 'readable-text'],
  UNKNOWN: ['revisions', 'metadata'],
};

export function rulesFor(predictedType) {
  return VERIFICATION_RULES[predictedType] || VERIFICATION_RULES.UNKNOWN;
}

export function hasRule(predictedType, rule) {
  return rulesFor(predictedType).includes(rule);
}

// Each review finding costs 25 points. Passes and notes do not move the score.
export function integrityScore(checks) {
  const reviews = (checks || []).filter((check) => check.severity === 'review').length;
  return Math.max(0, 100 - reviews * 25);
}

export function financialContentCheck(facts) {
  if (!facts || facts.textChecked === false) {
    return {
      code: 'financial-content',
      severity: 'info',
      message: 'Financial details were not re-read for this split file.',
    };
  }
  if (!facts.textLength) {
    return {
      code: 'financial-content',
      severity: 'review',
      message: 'This financial document has no readable text to validate.',
      evidence: '0 chars',
    };
  }
  if (!facts.hasAmount && !facts.hasDate) {
    return {
      code: 'financial-content',
      severity: 'review',
      message: 'No amount or date was found in this financial document.',
      evidence: 'expected a balance, maturity value, or date',
    };
  }
  const found = [];
  if (facts.hasAmount) found.push('amount');
  if (facts.hasDate) found.push('date');
  if (facts.hasAccount) found.push('account');
  return {
    code: 'financial-content',
    severity: 'pass',
    message: 'Financial details are present.',
    evidence: found.join(', '),
  };
}

export function readableTextCheck(facts) {
  if (!facts || facts.textChecked === false) {
    return {
      code: 'readable-text',
      severity: 'info',
      message: 'Text was checked on the merged file before the split.',
    };
  }
  if ((facts.textLength || 0) < 20) {
    return {
      code: 'readable-text',
      severity: 'review',
      message: 'Too little text was read to validate this document.',
      evidence: `${facts.textLength || 0} chars`,
    };
  }
  return {
    code: 'readable-text',
    severity: 'pass',
    message: 'The document has readable text.',
    evidence: `${facts.textLength} chars`,
  };
}
