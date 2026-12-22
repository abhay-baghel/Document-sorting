// Mock document taxonomy for the PoC.
//
// Mirrors the gsp-portal structure where Category/Sub-Category picklists are
// loaded from the backend and each item has the shape { id, name, sequence }.
// IDs below intentionally match the gsp-portal taxonomy so the classifier's
// predicted category_id / sub_category_id line up with the dropdowns:
//   - lsq-document-categories-enums.js (Passport 4/30, English 4/25, CV 4/92,
//     Academic 4/24, Financial 2/3, LOR 4/53, Work Experience 4/32)

// Top-level categories (gsp-portal uses numeric category ids; 4 = Personal, 2 = Financial)
export const CATEGORIES = [
  { id: 4, name: 'Personal', sequence: 1 },
  { id: 2, name: 'Financial', sequence: 2 },
  // PoC-only. gsp-portal has no visa document category; id 5 is not from that repo.
  { id: 5, name: 'Visa', sequence: 3 },
  // PoC-only. Clubs letter of acceptance, confirmation of acceptance (CAS),
  // and confirmation of enrolment (CoE) into one category.
  { id: 6, name: 'Acceptance and Enrolment', sequence: 4 },
  // PoC-only. Aadhaar and PAN share this category; gsp-portal has no ID-card type.
  { id: 7, name: 'Identification', sequence: 5 },
];

// Sub-categories grouped by their parent category id.
export const SUB_CATEGORIES_BY_CATEGORY = {
  4: [
    { id: 30, name: 'Passport', sequence: 1 },
    { id: 25, name: 'Proof of English Proficiency', sequence: 2 },
    { id: 92, name: 'Curriculum Vitae', sequence: 3 },
    { id: 24, name: 'Academic Achievements', sequence: 4 },
    { id: 32, name: 'Work Experience', sequence: 5 },
    { id: 53, name: 'Letter of Recommendation', sequence: 6 },
  ],
  2: [
    { id: 3, name: 'Financial Document', sequence: 1 },
  ],
  5: [
    { id: 40, name: 'Visa Document', sequence: 1 },
  ],
  6: [
    { id: 41, name: 'LOA / CAS / CoE', sequence: 1 },
  ],
  7: [
    { id: 42, name: 'ID Card', sequence: 1 },
  ],
};

// Flat lookup: sub_category_id -> readable label (used by the mismatch warning).
export const SUB_CATEGORY_LABELS = Object.values(SUB_CATEGORIES_BY_CATEGORY)
  .flat()
  .reduce((acc, sc) => {
    acc[sc.id] = sc.name;
    return acc;
  }, {});

// Classifier predicted-type -> taxonomy ids, derived from
// lsq-document-categories-enums.js. Each rule in the classifier maps to one of
// these types; the ids pre-fill the dropdowns.
export const TYPE_TO_TAXONOMY = {
  PASSPORT: { category_id: 4, sub_category_id: 30, label: 'Passport' },
  ENGLISH_TEST: { category_id: 4, sub_category_id: 25, label: 'English proficiency test' },
  CV: { category_id: 4, sub_category_id: 92, label: 'Curriculum Vitae' },
  ACADEMIC: { category_id: 4, sub_category_id: 24, label: 'Academic document' },
  WORK_EXPERIENCE: { category_id: 4, sub_category_id: 32, label: 'Work experience' },
  LOR: { category_id: 4, sub_category_id: 53, label: 'Letter of Recommendation' },
  FINANCIAL: { category_id: 2, sub_category_id: 3, label: 'Financial document' },
  VISA: { category_id: 5, sub_category_id: 40, label: 'Visa document' },
  OFFER: { category_id: 6, sub_category_id: 41, label: 'Acceptance or enrolment' },
  ID_CARD: { category_id: 7, sub_category_id: 42, label: 'ID card' },
};
