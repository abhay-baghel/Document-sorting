// Shared pdf.js setup for the UI helpers and both document workers.
// Parsing stays on pdf.js's own worker. disableFontFace skips @font-face
// setup, which these checks never draw with.
import * as pdfjsLib from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = PdfWorker;

class OffscreenCanvasFactory {
  create(width, height) {
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    const canvas = new OffscreenCanvas(width, height);
    return {
      canvas,
      context: canvas.getContext('2d', { willReadFrequently: true }),
    };
  }

  reset(canvasAndContext, width, height) {
    canvasAndContext.canvas.width = width;
    canvasAndContext.canvas.height = height;
  }

  destroy(canvasAndContext) {
    if (!canvasAndContext.canvas) return;
    canvasAndContext.canvas.width = 0;
    canvasAndContext.canvas.height = 0;
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }
}

/**
 * Open a PDF from a File/Blob or a URL.
 * A File is read fully so this works inside a worker, where range requests
 * against a blob URL are unreliable.
 * @param {File|Blob|string} source
 */
export function loadPdf(source) {
  const options = {
    disableFontFace: true,
    verbosity: 0,
    isEvalSupported: false,
    useSystemFonts: false,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: typeof OffscreenCanvas !== 'undefined',
  };
  if (typeof document === 'undefined') {
    options.CanvasFactory = OffscreenCanvasFactory;
  }
  if (typeof source === 'string') {
    options.url = source;
    return pdfjsLib.getDocument(options).promise;
  }
  return source.arrayBuffer().then((buffer) => {
    options.data = new Uint8Array(buffer);
    options.disableRange = true;
    options.disableStream = true;
    return pdfjsLib.getDocument(options).promise;
  });
}

export { pdfjsLib };
