import { classifyFile } from '@/helpers/document-classifier.helper.js';
import { buildIntegrityFacts } from '@/helpers/integrity-facts.js';

// One classification at a time on this thread. Integrity has its own worker,
// so a long read here does not block those checks or the page.
let chain = Promise.resolve();
const aborted = new Set();

self.onmessage = (event) => {
  const data = event.data || {};
  if (data.type === 'cancel') {
    aborted.add(data.id);
    return;
  }
  chain = chain.then(() => classify(data)).catch((error) => {
    console.error('[detection]', error);
  });
};

async function classify(data) {
  const { id, file } = data;
  if (aborted.has(id)) {
    aborted.delete(id);
    return;
  }
  try {
    const result = await classifyFile(file);
    if (aborted.has(id)) {
      aborted.delete(id);
      return;
    }
    const integrityFacts = buildIntegrityFacts(result);
    const { perPage, ...slim } = result || {};
    slim.integrityFacts = integrityFacts;
    self.postMessage({ id, type: 'done', result: slim });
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
