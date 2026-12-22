// Revision and signature signals from PDF trailers.
// Incremental saves point at the previous xref with /Prev, so the check
// follows that chain instead of scanning every byte of the file.

const TAIL_BYTES = 256 * 1024;
const FALLBACK_TAIL_BYTES = 1024 * 1024;
const WINDOW_BYTES = 128 * 1024;
const MAX_REVISIONS = 12;

const STARTXREF = bytesOf('startxref');
const PREV = bytesOf('/Prev');
const SIZE = bytesOf('/Size');
const ROOT = bytesOf('/Root');
const TYPE = bytesOf('/Type');
const XREF = bytesOf('/XRef');
const EOF_MARK = bytesOf('%%EOF');
const SIG = bytesOf('/Sig');
const BYTE_RANGE = bytesOf('/ByteRange');
const PRODUCER = bytesOf('/Producer');
const CREATOR = bytesOf('/Creator');
const CREATION_DATE = bytesOf('/CreationDate');
const MOD_DATE = bytesOf('/ModDate');

function bytesOf(value) {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i);
  return bytes;
}

function isPdfWordByte(value) {
  return (
    (value >= 48 && value <= 57) ||
    (value >= 65 && value <= 90) ||
    (value >= 97 && value <= 122) ||
    value === 95
  );
}

function isPdfWhitespace(value) {
  return value === 0x20 || value === 0x09 || value === 0x0d || value === 0x0a || value === 0x0c;
}

function indexOfBytes(haystack, needle, from = 0) {
  const last = haystack.length - needle.length;
  outer: for (let i = from; i <= last; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function lastIndexOfBytes(haystack, needle) {
  outer: for (let i = haystack.length - needle.length; i >= 0; i--) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function countMarker(bytes, needle) {
  let count = 0;
  let from = 0;
  while (from <= bytes.length - needle.length) {
    const at = indexOfBytes(bytes, needle, from);
    if (at < 0) break;
    count += 1;
    from = at + needle.length;
  }
  return count;
}

function parseIntAt(bytes, index) {
  let cursor = index;
  while (cursor < bytes.length && isPdfWhitespace(bytes[cursor])) cursor += 1;
  let value = 0;
  let digits = 0;
  while (cursor < bytes.length && bytes[cursor] >= 48 && bytes[cursor] <= 57) {
    value = value * 10 + (bytes[cursor] - 48);
    digits += 1;
    cursor += 1;
    if (digits > 15) break;
  }
  return digits ? value : null;
}

function markedName(bytes, needle) {
  const at = indexOfBytes(bytes, needle);
  if (at < 0) return false;
  const after = bytes[at + needle.length];
  return after == null || !isPdfWordByte(after);
}

function dictionaries(bytes) {
  const found = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < bytes.length - 1; i++) {
    if (bytes[i] === 0x3c && bytes[i + 1] === 0x3c) {
      if (depth === 0) start = i;
      depth += 1;
      i += 1;
      continue;
    }
    if (bytes[i] === 0x3e && bytes[i + 1] === 0x3e) {
      if (depth > 0) depth -= 1;
      if (depth === 0 && start >= 0) {
        found.push(bytes.subarray(start, i + 2));
        start = -1;
      }
      i += 1;
    }
  }
  return found;
}

function isTrailerDict(dict) {
  if (!markedName(dict, PREV) && !markedName(dict, BYTE_RANGE) && !markedName(dict, SIG)) {
    return false;
  }
  if (markedName(dict, SIZE) || markedName(dict, ROOT)) return true;
  const typeAt = indexOfBytes(dict, TYPE);
  if (typeAt < 0) return false;
  const afterType = typeAt + TYPE.length;
  let cursor = afterType;
  while (cursor < dict.length && isPdfWhitespace(dict[cursor])) cursor += 1;
  return indexOfBytes(dict, XREF, cursor) === cursor;
}

function prevInDict(dict) {
  const at = indexOfBytes(dict, PREV);
  if (at < 0) return null;
  const after = dict[at + PREV.length];
  if (after != null && isPdfWordByte(after)) return null;
  return parseIntAt(dict, at + PREV.length);
}

/**
 * @param {Uint8Array} bytes
 * @returns {{ eofCount: number, prevOffsets: number[], signature: boolean, startxref: number|null }}
 */
export function analyzeWindow(bytes) {
  const prevOffsets = [];
  let signature = false;
  for (const dict of dictionaries(bytes)) {
    if (!isTrailerDict(dict) && !markedName(dict, BYTE_RANGE) && !markedName(dict, SIG)) continue;
    if (markedName(dict, BYTE_RANGE) || markedName(dict, SIG)) signature = true;
    if (!isTrailerDict(dict)) continue;
    const prev = prevInDict(dict);
    if (prev != null) prevOffsets.push(prev);
  }
  const startAt = lastIndexOfBytes(bytes, STARTXREF);
  return {
    eofCount: countMarker(bytes, EOF_MARK),
    prevOffsets,
    signature,
    startxref: startAt < 0 ? null : parseIntAt(bytes, startAt + STARTXREF.length),
  };
}

function literalAfter(bytes, name) {
  let from = 0;
  let last = '';
  while (from < bytes.length) {
    const at = indexOfBytes(bytes, name, from);
    if (at < 0) break;
    from = at + name.length;
    const after = bytes[from];
    if (after != null && isPdfWordByte(after)) continue;
    let cursor = from;
    while (cursor < bytes.length && isPdfWhitespace(bytes[cursor])) cursor += 1;
    if (bytes[cursor] !== 0x28) continue;
    cursor += 1;
    let value = '';
    while (cursor < bytes.length && bytes[cursor] !== 0x29 && value.length < 180) {
      value += String.fromCharCode(bytes[cursor]);
      cursor += 1;
    }
    if (value) last = value;
  }
  return last;
}

function infoFromWindow(bytes) {
  return {
    Producer: literalAfter(bytes, PRODUCER),
    Creator: literalAfter(bytes, CREATOR),
    CreationDate: literalAfter(bytes, CREATION_DATE),
    ModDate: literalAfter(bytes, MOD_DATE),
  };
}

function mergeInfo(current, next) {
  const info = { ...current };
  for (const key of Object.keys(next)) {
    if (!info[key] && next[key]) info[key] = next[key];
  }
  return info;
}

async function readSlice(file, start, end) {
  const from = Math.max(0, Math.min(start, file.size));
  const to = Math.max(from, Math.min(end, file.size));
  return new Uint8Array(await file.slice(from, to).arrayBuffer());
}

/**
 * Advisory revision / signature checks. Does not decode page contents.
 * @param {File|Blob} file
 */
export async function scanPdfRevisions(file) {
  if (!file || !file.size) return { checks: [], info: {} };

  let tailStart = Math.max(0, file.size - TAIL_BYTES);
  let tail = await readSlice(file, tailStart, file.size);
  if (lastIndexOfBytes(tail, STARTXREF) < 0 && tailStart > 0) {
    tailStart = Math.max(0, file.size - FALLBACK_TAIL_BYTES);
    tail = await readSlice(file, tailStart, file.size);
  }

  const tailSignals = analyzeWindow(tail);
  let signature = tailSignals.signature;
  let info = infoFromWindow(tail);
  const seen = new Set();
  const pending = [];
  for (const offset of tailSignals.prevOffsets) {
    if (offset >= 0 && offset < file.size) pending.push(offset);
  }

  while (pending.length && seen.size < MAX_REVISIONS) {
    const offset = pending.pop();
    if (seen.has(offset)) continue;
    seen.add(offset);
    const window = await readSlice(file, offset, offset + WINDOW_BYTES);
    const signals = analyzeWindow(window);
    if (signals.signature) signature = true;
    info = mergeInfo(info, infoFromWindow(window));
    for (const next of signals.prevOffsets) {
      if (next >= 0 && next < file.size && !seen.has(next)) pending.push(next);
    }
  }

  const checks = [];
  if (tailSignals.eofCount > 1 || seen.size > 0) {
    checks.push({
      code: 'pdf-incremental-update',
      severity: 'review',
      message: 'This PDF has an extra saved revision.',
      evidence: `eofCount ${tailSignals.eofCount}; prevCount ${seen.size}`,
    });
  } else {
    checks.push({
      code: 'pdf-revisions',
      severity: 'pass',
      message: 'The PDF has a single saved revision.',
    });
  }
  if (signature) {
    checks.push({
      code: 'pdf-signature-present',
      severity: 'info',
      message: 'A digital signature dictionary is present. It was not cryptographically checked.',
      evidence: 'Sig or ByteRange',
    });
  }
  return { checks, info };
}
