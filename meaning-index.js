// Meaning (semantic) search over verse vectors built offline by build-meaning-index.js.
// The server never runs a model. The browser embeds the query and sends the vector, and the
// server compares it with every stored verse vector, which is about 12 MB of int8 data.
const { createHash } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');

const magic = 'SSMEAN01';
const formatVersion = 1;
const defaultMeaningPath = (source) => source + '.meaning';
const verseKey = (bookId, chapter, verse) => (bookId << 16) | (chapter << 8) | verse;
const readVerseKey = (key) => ({ bookId: key >>> 16, chapter: (key >>> 8) & 255, verse: key & 255 });
const maxLimit = 50;

// Vectors are L2-normalized, so each one is stored as int8 values with one float scale. The
// dot product with a float query, times the scale, approximates the cosine similarity.
function quantize(vector) {
  let largest = 0;
  for (const value of vector) largest = Math.max(largest, Math.abs(value));
  const scale = largest / 127 || 1;
  const values = new Int8Array(vector.length);
  for (let i = 0; i < vector.length; i++) values[i] = Math.round(vector[i] / scale);
  return { scale, values };
}

function normalize(vector) {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum);
  if (!length || !Number.isFinite(length)) return null;
  return Float32Array.from(vector, (value) => value / length);
}

// The fingerprint covers the coordinates and text that were embedded, so an index built from
// another edition of the text is refused instead of returning wrong neighbors.
function textFingerprint(rows) {
  const hash = createHash('sha256');
  for (const { bookId, chapter, verse, text } of rows) hash.update(bookId + ':' + chapter + ':' + verse + '\t' + text + '\n');
  return hash.digest('hex');
}

const align = (offset) => (offset + 3) & ~3;

// Layout: magic, uint32 header length, JSON header, then at 4-byte aligned offsets
// uint32 verse keys, float32 scales and int8 vectors. Numbers are little-endian.
function encodeIndex(header, keys, scales, vectors) {
  const { count, dimensions } = header;
  if (keys.length !== count || scales.length !== count || vectors.length !== count * dimensions) {
    throw new Error('The index sections do not match the header.');
  }
  const json = Buffer.from(JSON.stringify({ ...header, version: formatVersion }));
  const keysOffset = align(12 + json.length);
  const scalesOffset = keysOffset + count * 4;
  const vectorsOffset = scalesOffset + count * 4;
  const buffer = Buffer.alloc(vectorsOffset + count * dimensions);
  buffer.write(magic, 0, 'latin1');
  buffer.writeUInt32LE(json.length, 8);
  json.copy(buffer, 12);
  for (let i = 0; i < count; i++) {
    buffer.writeUInt32LE(keys[i], keysOffset + i * 4);
    buffer.writeFloatLE(scales[i], scalesOffset + i * 4);
  }
  Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength).copy(buffer, vectorsOffset);
  return buffer;
}

function parseIndex(buffer) {
  if (buffer.length < 12 || buffer.toString('latin1', 0, 8) !== magic) throw new Error('This is not a meaning index.');
  const jsonLength = buffer.readUInt32LE(8);
  if (12 + jsonLength > buffer.length) throw new Error('The meaning index is truncated.');
  const header = JSON.parse(buffer.toString('utf8', 12, 12 + jsonLength));
  const { version, count, dimensions } = header;
  if (version !== formatVersion) throw new Error('Rebuild the meaning index with this version of the app.');
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4096) {
    throw new Error('The meaning index header is invalid.');
  }
  const keysOffset = align(12 + jsonLength);
  const scalesOffset = keysOffset + count * 4;
  const vectorsOffset = scalesOffset + count * 4;
  if (buffer.length !== vectorsOffset + count * dimensions) throw new Error('The meaning index is truncated.');
  // Copy each section so the typed arrays are aligned whatever the buffer's own offset is.
  const keys = new Uint32Array(count);
  const scales = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    keys[i] = buffer.readUInt32LE(keysOffset + i * 4);
    scales[i] = buffer.readFloatLE(scalesOffset + i * 4);
  }
  const vectors = new Int8Array(count * dimensions);
  vectors.set(new Int8Array(buffer.buffer, buffer.byteOffset + vectorsOffset, count * dimensions));
  const positions = new Map();
  for (let i = 0; i < count; i++) positions.set(keys[i], i);
  return { header, keys, scales, vectors, positions };
}

// The query travels in the URL as base64url int8 values, which is 512 characters for 384
// dimensions. Quantizing it changes scores far less than the model's own error.
function decodeQueryVector(value, dimensions) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== dimensions) return null;
  return normalize(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length));
}

function score(index, query, position) {
  const { vectors, scales, header: { dimensions } } = index;
  const start = position * dimensions;
  let sum = 0;
  for (let j = 0; j < dimensions; j++) sum += query[j] * vectors[start + j];
  return sum * scales[position];
}

// Keeps the best `limit` positions in a small sorted array, which is cheaper than sorting all
// 31,000 scores. `skip(key)` leaves out verses the caller doesn't want.
function nearest(index, query, { limit = 10, book, skip } = {}) {
  const best = [];
  const count = index.keys.length;
  for (let i = 0; i < count; i++) {
    const key = index.keys[i];
    if (book && key >>> 16 !== book) continue;
    if (skip?.(key)) continue;
    const value = score(index, query, i);
    if (best.length === limit && value <= best[best.length - 1].score) continue;
    let at = best.length;
    while (at > 0 && best[at - 1].score < value) at--;
    best.splice(at, 0, { key, score: value });
    if (best.length > limit) best.pop();
  }
  return best.map(({ key, score: value }) => ({ ...readVerseKey(key), score: Math.round(value * 1000) / 1000 }));
}

function storedVector(index, key) {
  const position = index.positions.get(key);
  if (position === undefined) return null;
  const { dimensions } = index.header;
  const start = position * dimensions;
  const scale = index.scales[position];
  return Float32Array.from(index.vectors.subarray(start, start + dimensions), (value) => value * scale);
}

function readLimit(params) {
  const raw = params.get('limit') ?? '10';
  if (!/^\d{1,2}$/.test(raw) || Number(raw) < 1 || Number(raw) > maxLimit) return null;
  return Number(raw);
}

function readBook(params) {
  const raw = params.get('book');
  if (raw === null || raw === '') return undefined;
  if (!/^\d{1,2}$/.test(raw) || Number(raw) < 1 || Number(raw) > 66) return null;
  return Number(raw);
}

// Verses next to the source verse are similar for the dull reason that they continue it, so
// "similar passages" leaves out the verse and its neighbors within `near` verses.
function nearbySkip(bookId, chapter, verse, near = 2) {
  return (key) => key >>> 16 === bookId && ((key >>> 8) & 255) === chapter && Math.abs((key & 255) - verse) <= near;
}

function createMeaningSearch(index) {
  const { dimensions } = index.header;
  function byQuery(params) {
    const limit = readLimit(params);
    const book = readBook(params);
    if (limit === null) return { status: 400, body: { error: 'Choose a limit from 1 to ' + maxLimit + '.' } };
    if (book === null) return { status: 400, body: { error: 'Choose a valid book.' } };
    const query = decodeQueryVector(params.get('v'), dimensions);
    if (!query) return { status: 400, body: { error: 'Send a query vector from the meaning model.' } };
    const exclude = new Set((params.get('exclude') ?? '').split(',').filter((ref) => /^\d{1,2}:\d{1,3}:\d{1,3}$/.test(ref))
      .slice(0, 100).map((ref) => verseKey(...ref.split(':').map(Number))));
    return { status: 200, body: { matches: nearest(index, query, { limit, book, skip: (key) => exclude.has(key) }) } };
  }
  function similarTo(bookId, chapter, verse, params) {
    const limit = readLimit(params);
    const book = readBook(params);
    if (limit === null) return { status: 400, body: { error: 'Choose a limit from 1 to ' + maxLimit + '.' } };
    if (book === null) return { status: 400, body: { error: 'Choose a valid book.' } };
    const vector = storedVector(index, verseKey(bookId, chapter, verse));
    if (!vector) return { status: 404, body: { error: 'That verse has no meaning vector.' } };
    const matches = nearest(index, normalize(vector), { limit, book, skip: nearbySkip(bookId, chapter, verse) });
    return { status: 200, body: { source: { bookId, chapter, verse }, matches } };
  }
  return { byQuery, similarTo, model: index.header.model, dimensions };
}

// Loads the sidecar and checks it against the text in the Bible database. Returns null when
// there is no index, so the feature stays hidden. Throws when an index exists but doesn't fit.
function loadMeaningIndex(db, path) {
  if (!existsSync(path)) return null;
  const index = parseIndex(readFileSync(path));
  const { translation, fingerprint, count } = index.header;
  const rows = db.prepare(`
    SELECT book_id AS bookId, chapter, verse, text FROM verses
    WHERE translation = ? AND text <> '' ORDER BY book_id, chapter, verse
  `).all(translation);
  if (rows.length !== count || textFingerprint(rows) !== fingerprint) {
    throw new Error('The meaning index does not match the ' + translation + ' text. Run node build-meaning-index.js again.');
  }
  return index;
}

module.exports = {
  createMeaningSearch, decodeQueryVector, defaultMeaningPath, encodeIndex, formatVersion, loadMeaningIndex,
  nearest, normalize, parseIndex, quantize, readVerseKey, storedVector, textFingerprint, verseKey,
};
