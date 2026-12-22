// Copy page ranges out of a PDF without re-rendering, so digital text stays intact.
import { PDFDocument } from 'pdf-lib';

function slugFor(segment) {
  const raw = segment.type === 'UNKNOWN' ? 'unclassified' : segment.label || segment.type || 'document';
  const slug = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return slug || 'document';
}

/**
 * Build one PDF File per segment. Page numbers on each segment are 1-based and inclusive.
 * @param {File|Blob & { name?: string }} file
 * @param {Array<{ type: string, label?: string, startPage: number, endPage: number }>} segments
 * @returns {Promise<Array<{ filename: string, file: File, segment: object }>>}
 */
export async function splitPdfBySegments(file, segments) {
  const src = await PDFDocument.load(await file.arrayBuffer());
  const pageCount = src.getPageCount();
  const stem = (file.name || 'document').replace(/\.pdf$/i, '');
  const parts = [];

  for (const segment of segments) {
    if (
      segment.startPage < 1 ||
      segment.endPage > pageCount ||
      segment.endPage < segment.startPage
    ) {
      throw new Error(`Page range ${segment.startPage}-${segment.endPage} is outside this PDF`);
    }

    const doc = await PDFDocument.create();
    const indices = [];
    for (let n = segment.startPage; n <= segment.endPage; n++) indices.push(n - 1);
    const copied = await doc.copyPages(src, indices);
    copied.forEach((page) => doc.addPage(page));

    const bytes = await doc.save();
    const filename = `${stem}-${slugFor(segment)}-p${segment.startPage}-${segment.endPage}.pdf`;
    parts.push({
      filename,
      file: new File([bytes], filename, { type: 'application/pdf' }),
      segment,
    });
  }

  return parts;
}

export default { splitPdfBySegments };
