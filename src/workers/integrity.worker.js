import { verifyDocument } from '@/helpers/document-verification.helper.js';

// Verification starts only after detection has posted its fact sheet.
// This worker still does the checks, so the page thread stays free.
let chain = Promise.resolve();
const aborted = new Set();

self.onmessage = (event) => {
  const data = event.data || {};
  if (data.type === 'cancel') {
    aborted.add(data.id);
    return;
  }
  chain = chain.then(() => verify(data)).catch((error) => {
    console.error('[integrity]', error);
  });
};

async function verify(data) {
  const { id, file } = data;
  if (aborted.has(id)) {
    aborted.delete(id);
    return;
  }
  try {
    const result = await verifyDocument(file, { facts: data.facts || {} });
    if (aborted.has(id)) {
      aborted.delete(id);
      return;
    }
    self.postMessage({ id, type: 'done', result });
  } catch (error) {
    if (aborted.has(id)) {
      aborted.delete(id);
      return;
    }
    self.postMessage({
      id,
      type: 'error',
      message: error && error.message ? error.message : String(error),
    });
  }
}
