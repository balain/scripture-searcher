// Builds the meaning-search sidecar: one vector per verse from a small sentence model.
// Run it offline, on a laptop or the server, after provisioning or replacing the database.
// The server itself never loads the model, so it stays free of npm dependencies.
const { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { defaultMeaningPath, encodeIndex, normalize, quantize, textFingerprint, verseKey } = require('./meaning-index');

const defaultModel = 'Xenova/all-MiniLM-L6-v2';
// The browser loads the same model, quantized, to embed queries. Keep this pin in step with
// transformersVersion in meaning-search.js.
const transformersPackage = '@huggingface/transformers@4.3.2';

function readVerses(db, translation) {
  return db.prepare(`
    SELECT book_id AS bookId, chapter, verse, text FROM verses
    WHERE translation = ? AND text <> '' ORDER BY book_id, chapter, verse
  `).all(translation);
}

// `embed(texts)` returns one vector per text. It is passed in so tests can use a stand-in.
async function buildMeaningIndex(db, embed, { translation = 'NASB', model = defaultModel, dtype = 'fp32',
  batchSize = 64, onProgress } = {}) {
  const rows = readVerses(db, translation);
  if (!rows.length) throw new Error('The Bible database has no ' + translation + ' text.');
  for (const { bookId, chapter, verse } of rows) {
    if (bookId < 1 || bookId > 66 || chapter < 1 || chapter > 255 || verse < 0 || verse > 255) {
      throw new Error('Unsupported verse coordinates: ' + bookId + ' ' + chapter + ':' + verse);
    }
  }
  let dimensions;
  let vectors;
  const keys = new Uint32Array(rows.length);
  const scales = new Float32Array(rows.length);
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    const embedded = await embed(batch.map(({ text }) => text));
    if (embedded.length !== batch.length) throw new Error('The model returned the wrong number of vectors.');
    for (const [offset, raw] of embedded.entries()) {
      dimensions ??= raw.length;
      vectors ??= new Int8Array(rows.length * dimensions);
      if (raw.length !== dimensions) throw new Error('The model returned vectors of different sizes.');
      const unit = normalize(raw);
      if (!unit) throw new Error('The model returned an empty vector.');
      const { scale, values } = quantize(unit);
      const position = start + offset;
      const { bookId, chapter, verse } = batch[offset];
      keys[position] = verseKey(bookId, chapter, verse);
      scales[position] = scale;
      vectors.set(values, position * dimensions);
    }
    onProgress?.(Math.min(start + batchSize, rows.length), rows.length);
  }
  const header = {
    model, dtype, dimensions, count: rows.length, translation, pooling: 'mean',
    fingerprint: textFingerprint(rows), built: new Date().toISOString(),
  };
  return { header, buffer: encodeIndex(header, keys, scales, vectors) };
}

async function loadModelEmbedder(model, dtype) {
  let transformers;
  try {
    transformers = await import('@huggingface/transformers');
  } catch {
    throw new Error('Install the model runtime first: npm install --no-save ' + transformersPackage);
  }
  const extract = await transformers.pipeline('feature-extraction', model, { dtype });
  return async (texts) => {
    const output = await extract(texts, { pooling: 'mean', normalize: true });
    const [count, dimensions] = output.dims;
    return Array.from({ length: count }, (_, i) => output.data.subarray(i * dimensions, (i + 1) * dimensions));
  };
}

async function main() {
  const source = realpathSync(process.argv[2] || process.env.BIBLE_DB_PATH || join(__dirname, 'data', 'bcv.db'));
  const output = resolve(process.argv[3] || process.env.MEANING_INDEX_PATH || defaultMeaningPath(source));
  const translation = process.env.MEANING_TRANSLATION || 'NASB';
  const model = process.env.MEANING_MODEL || defaultModel;
  const dtype = process.env.MEANING_DTYPE || 'fp32';
  if (output === source) throw new Error('Choose a separate path for the meaning index.');
  if (existsSync(source + '-wal')) throw new Error('Use a closed Bible database without a write-ahead log.');
  console.log('Loading ' + model + ' (' + dtype + '). The first run downloads it, about 90 MB.');
  const embed = await loadModelEmbedder(model, dtype);
  const db = new DatabaseSync(source, { readOnly: true });
  const started = Date.now();
  let lastReport = 0;
  try {
    const { header, buffer } = await buildMeaningIndex(db, embed, {
      translation, model, dtype,
      onProgress(done, total) {
        if (done === total || Date.now() - lastReport > 5000) {
          lastReport = Date.now();
          const seconds = (Date.now() - started) / 1000;
          const left = done < total ? ', about ' + Math.ceil(seconds / done * (total - done) / 60) + ' min left' : '';
          console.log('Embedded ' + done.toLocaleString() + ' of ' + total.toLocaleString() + ' verses' + left);
        }
      },
    });
    mkdirSync(dirname(output), { recursive: true });
    const temp = mkdtempSync(join(dirname(output), '.meaning-index-'));
    try {
      writeFileSync(join(temp, 'index'), buffer);
      renameSync(join(temp, 'index'), output);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    console.log('Meaning index written to ' + output);
    console.log(header.count.toLocaleString() + ' verses, ' + header.dimensions + ' dimensions, ' +
      (buffer.length / 1048576).toFixed(1) + ' MB, ' + Math.round((Date.now() - started) / 1000) + ' s');
  } finally {
    db.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { buildMeaningIndex, defaultModel, transformersPackage };
