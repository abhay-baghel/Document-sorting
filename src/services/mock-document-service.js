// Frontend-only mock of the gsp-portal `document-service`.
//
// Keeps the same method signatures used by the uploader so the component flow
// matches the real app, but resolves locally instead of hitting /document/...
import { CATEGORIES, SUB_CATEGORIES_BY_CATEGORY } from '@/data/taxonomy.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default {
  /**
   * Mirrors document-service.getDocumentCategoryPicklist(document_record_type).
   * The record type is ignored in the PoC; returns the full category list.
   */
  async getDocumentCategoryPicklist(/* document_record_type */) {
    await delay(120);
    return CATEGORIES.map((c) => ({ ...c }));
  },

  /**
   * Mirrors document-service.getDocumentSubCategoryPicklist(category_id).
   */
  async getDocumentSubCategoryPicklist(category_id) {
    await delay(120);
    const list = SUB_CATEGORIES_BY_CATEGORY[category_id] || [];
    return list.map((c) => ({ ...c }));
  },

  /**
   * Mirrors document-service.uploadDocument(...). No network call: simulates a
   * successful upload and returns a fake document id + link after a short delay.
   */
  async uploadDocument(file, document_record_type, category_id, subcategory_id, filename = null, auto_rename = true) {
    // Simulate network latency proportional to (capped) file size.
    const simulatedMs = Math.min(1500, 300 + (file?.size || 0) / 50000);
    await delay(simulatedMs);
    const document_id = `poc-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    return {
      document_id,
      link: file ? URL.createObjectURL(file) : null,
      filename: filename || file?.name || 'document',
    };
  },
};
