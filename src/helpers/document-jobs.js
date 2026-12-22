// Hands classification and integrity to two long-lived workers.
// The page only applies the small result objects they post back.

let nextId = 1;
let detectionWorker = null;
let integrityWorker = null;
const jobs = new Map();

function cancelledError() {
  const error = new Error('cancelled');
  error.cancelled = true;
  return error;
}

function workerFor(kind) {
  if (kind === 'detect') {
    if (!detectionWorker) {
      detectionWorker = new Worker(new URL('../workers/detection.worker.js', import.meta.url), {
        type: 'module',
      });
      detectionWorker.onmessage = onWorkerMessage;
      detectionWorker.onerror = (event) => {
        failKind('detect', event.message || 'Detection failed');
      };
    }
    return detectionWorker;
  }
  if (!integrityWorker) {
    integrityWorker = new Worker(new URL('../workers/integrity.worker.js', import.meta.url), {
      type: 'module',
    });
    integrityWorker.onmessage = onWorkerMessage;
    integrityWorker.onerror = (event) => {
      failKind('integrity', event.message || 'Integrity check failed');
    };
  }
  return integrityWorker;
}

function onWorkerMessage(event) {
  const data = event.data || {};
  const job = jobs.get(data.id);
  if (!job) return;
  if (data.type === 'partial') {
    if (job.onPartial) job.onPartial(data.result);
    return;
  }
  jobs.delete(data.id);
  if (data.type === 'error') job.reject(new Error(data.message || 'Document check failed'));
  else job.resolve(data.result);
}

function failKind(kind, message) {
  for (const [id, job] of jobs) {
    if (job.kind !== kind) continue;
    jobs.delete(id);
    job.reject(new Error(message));
  }
}

function enqueue(kind, rowId, file, extra) {
  const id = nextId++;
  const promise = new Promise((resolve, reject) => {
    jobs.set(id, { id, kind, rowId, resolve, reject, onPartial: extra && extra.onPartial });
  });
  const message = { id, file };
  if (extra && extra.facts) message.facts = extra.facts;
  workerFor(kind).postMessage(message);
  return promise;
}

export function classifyDocument(rowId, file) {
  return enqueue('detect', rowId, file);
}

export function verifyDocument(rowId, file, { facts, onPartial } = {}) {
  return enqueue('integrity', rowId, file, { facts, onPartial });
}

export function cancelRowJobs(rowId) {
  for (const [id, job] of jobs) {
    if (job.rowId !== rowId) continue;
    jobs.delete(id);
    workerFor(job.kind).postMessage({ type: 'cancel', id });
    job.reject(cancelledError());
  }
}
