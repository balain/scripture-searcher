const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const {
  createMeaningSearch, decodeQueryVector, encodeIndex, loadMeaningIndex, nearest, parseIndex, quantize, verseKey,
} = require('./meaning-index');
const { buildMeaningIndex } = require('./build-meaning-index');

// A stand-in model: each word turns on one dimension, so verses that share words are close.
const vocabulary = ['love', 'light', 'shepherd', 'sheep', 'darkness', 'world', 'water'];
const embedWords = (texts) => texts.map((text) => vocabulary.map((word) => (text.toLowerCase().includes(word) ? 1 : 0.01)));

function bibleDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE verses (translation TEXT, book_id INTEGER, chapter INTEGER, verse INTEGER, text TEXT)');
  const insert = db.prepare('INSERT INTO verses VALUES (?, ?, ?, ?, ?)');
  for (const row of [
    ['NASB', 1, 1, 3, 'Let there be light'],
    ['NASB', 1, 1, 4, 'God separated the light from the darkness'],
    ['NASB', 1, 1, 5, 'He called the light day'],
    ['NASB', 19, 23, 1, 'The LORD is my shepherd'],
    ['NASB', 43, 1, 5, 'The light shines in the darkness'],
    ['NASB', 43, 3, 16, 'God so loved the world'],
    ['NASB', 43, 10, 11, 'I am the good shepherd who lays down His life for the sheep'],
    ['NASB', 62, 4, 8, 'God is love'],
    ['NASB', 62, 4, 9, ''],
    ['KJV', 43, 3, 16, 'For God so loved the world'],
  ]) insert.run(...row);
  return db;
}

const encodeQuery = (vector) => {
  const { values } = quantize(vector);
  return Buffer.from(values.buffer).toString('base64url');
};
const refs = (matches) => matches.map(({ bookId, chapter, verse }) => bookId + ' ' + chapter + ':' + verse);

test('quantized vectors keep their direction', () => {
  const { scale, values } = quantize([0.6, -0.8, 0]);
  assert.deepEqual([...values], [95, -127, 0]);
  assert.ok(Math.abs(values[0] * scale - 0.6) < 0.01);
});

test('an index round-trips through its file format', async () => {
  const { header, buffer } = await buildMeaningIndex(bibleDb(), async (texts) => embedWords(texts), { batchSize: 3 });
  assert.equal(header.count, 8); // The empty NASB verse and the KJV row are left out.
  assert.equal(header.dimensions, vocabulary.length);
  const index = parseIndex(buffer);
  assert.equal(index.keys[0], verseKey(1, 1, 3));
  assert.equal(index.positions.get(verseKey(43, 3, 16)), 5);
  assert.throws(() => parseIndex(buffer.subarray(0, buffer.length - 1)), /truncated/);
  assert.throws(() => parseIndex(Buffer.from('not an index')), /not a meaning index/);
});

test('nearest ranks by similarity, filters by book and skips verses', async () => {
  const { buffer } = await buildMeaningIndex(bibleDb(), async (texts) => embedWords(texts));
  const index = parseIndex(buffer);
  const shepherd = Float32Array.from(embedWords(['shepherd sheep'])[0]);
  const length = Math.hypot(...shepherd);
  const query = shepherd.map((value) => value / length);
  assert.deepEqual(refs(nearest(index, query, { limit: 2 })), ['43 10:11', '19 23:1']);
  assert.deepEqual(refs(nearest(index, query, { limit: 1, book: 19 })), ['19 23:1']);
  assert.deepEqual(refs(nearest(index, query, { limit: 1, skip: (key) => key === verseKey(43, 10, 11) })), ['19 23:1']);
  const [best] = nearest(index, query, { limit: 1 });
  assert.ok(best.score > 0.9 && best.score <= 1.001);
});

test('query vectors are checked before use', () => {
  assert.equal(decodeQueryVector('AAAA', 3), null); // All zeros.
  assert.equal(decodeQueryVector('AQID', 4), null); // Wrong length.
  assert.equal(decodeQueryVector('a+b/', 3), null); // Not base64url.
  assert.equal(decodeQueryVector(undefined, 3), null);
  const vector = decodeQueryVector(Buffer.from([3, 4, 0]).toString('base64url'), 3);
  assert.deepEqual([...vector].map((value) => Math.round(value * 10) / 10), [0.6, 0.8, 0]);
});

test('meaning search answers queries and similar-verse requests', async () => {
  const { buffer } = await buildMeaningIndex(bibleDb(), async (texts) => embedWords(texts));
  const search = createMeaningSearch(parseIndex(buffer));
  const params = (values) => new URLSearchParams(values);

  const light = search.byQuery(params({ v: encodeQuery(embedWords(['light darkness'])[0]), limit: '2' }));
  assert.equal(light.status, 200);
  assert.deepEqual(refs(light.body.matches).sort(), ['1 1:4', '43 1:5']);
  const excluded = search.byQuery(params({ v: encodeQuery(embedWords(['light darkness'])[0]), limit: '1', exclude: '1:1:4,43:1:5' }));
  assert.equal(refs(excluded.body.matches)[0].endsWith('1:3') || refs(excluded.body.matches)[0].endsWith('1:5'), true);
  assert.equal(search.byQuery(params({ v: 'AAAA' })).status, 400);
  assert.equal(search.byQuery(params({ v: encodeQuery(embedWords(['love'])[0]), limit: '99' })).status, 400);
  assert.equal(search.byQuery(params({ v: encodeQuery(embedWords(['love'])[0]), book: '70' })).status, 400);

  // Neighbors in the same chapter are left out, so Genesis 1:3 skips 1:4 and 1:5.
  const similar = search.similarTo(1, 1, 3, params({ limit: '3' }));
  assert.equal(similar.status, 200);
  assert.ok(!refs(similar.body.matches).some((ref) => ref.startsWith('1 1:')));
  assert.equal(refs(similar.body.matches)[0], '43 1:5');
  assert.equal(search.similarTo(1, 2, 1, params({})).status, 404);
});

test('the server refuses an index built from other text, and ignores a missing one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'meaning-'));
  try {
    const db = bibleDb();
    const path = join(dir, 'bcv.db.meaning');
    assert.equal(loadMeaningIndex(db, path), null);
    const { buffer } = await buildMeaningIndex(db, async (texts) => embedWords(texts));
    writeFileSync(path, buffer);
    assert.equal(loadMeaningIndex(db, path).header.count, 8);
    db.prepare("UPDATE verses SET text = 'God is light' WHERE book_id = 62 AND verse = 8").run();
    assert.throws(() => loadMeaningIndex(db, path), /does not match the NASB text/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the builder refuses mismatched model output', async () => {
  await assert.rejects(buildMeaningIndex(bibleDb(), async (texts) => texts.slice(1).map(() => [1, 0])), /wrong number/);
  await assert.rejects(buildMeaningIndex(bibleDb(), async (texts) => texts.map(() => [0, 0])), /empty vector/);
  await assert.rejects(buildMeaningIndex(bibleDb(), async (texts) => embedWords(texts), { translation: 'LEB' }), /no LEB text/);
});

test('encodeIndex checks its sections', () => {
  assert.throws(() => encodeIndex({ count: 2, dimensions: 2 }, new Uint32Array(1), new Float32Array(2), new Int8Array(4)),
    /do not match/);
});
