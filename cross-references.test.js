const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { createCrossReferenceLookup } = require('./cross-references');

test('cross-reference pages preserve ranges, rank, and unfiltered book counts', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  db.exec(`
    CREATE TABLE cross_refs (
      source_book_id INTEGER, source_chapter INTEGER, source_verse INTEGER,
      target_book_id INTEGER, target_chapter INTEGER, target_verse_start INTEGER,
      target_verse_end INTEGER, votes INTEGER
    );
    INSERT INTO cross_refs VALUES
      (1, 1, 1, 2, 1, 3, 4, 10),
      (1, 1, 1, 2, 1, 3, 4, 8),
      (1, 1, 1, 2, 1, 2, NULL, 5),
      (1, 1, 1, 2, 1, 2, 2, 4),
      (1, 1, 1, 1, 1, 2, NULL, 5),
      (1, 1, 1, 2, 1, 3, 9, 99),
      (1, 1, 1, 2, 1, 4, 3, 99),
      (1, 1, 1, 3, 1, 1, NULL, 99),
      (1, 1, 1, 1, 1, 3, NULL, 3),
      (1, 1, 1, 2, 1, 4, NULL, 2),
      (1, 1, 2, 2, 1, 3, 4, 1);
    CREATE TABLE verses (translation TEXT, book INTEGER, chapter INTEGER, verse INTEGER, text TEXT);
    INSERT INTO verses VALUES ('NASB', 2, 1, 3, '  Start of range.  '), ('KJV', 2, 1, 3, 'Beginning of range.');
  `);
  const verseQuery = db.prepare(`
    SELECT text FROM verses WHERE translation = ? AND book = ? AND chapter = ? AND verse BETWEEN ? AND ?
  `);
  const { lookUpCrossReferences: lookup, summarizeChapter } = createCrossReferenceLookup(db, [[3], [4]], verseQuery, ['NASB', 'KJV']);
  const { status, body } = lookup(1, 1, 1, new URLSearchParams());
  assert.equal(status, 200);
  assert.equal(body.total, 5);
  assert.deepEqual(body.books, [{ bookId: 1, count: 2 }, { bookId: 2, count: 3 }]);
  assert.deepEqual(body.targets, [
    { bookId: 2, chapter: 1, startVerse: 3, endVerse: 4, excerpt: 'Start of range.' },
    { bookId: 1, chapter: 1, startVerse: 2, endVerse: 2, excerpt: null },
    { bookId: 2, chapter: 1, startVerse: 2, endVerse: 2, excerpt: null },
    { bookId: 1, chapter: 1, startVerse: 3, endVerse: 3, excerpt: null },
  ]);
  const kjv = lookup(1, 1, 1, new URLSearchParams({ translation: 'KJV' })).body;
  assert.equal(kjv.translation, 'KJV');
  assert.equal(kjv.targets[0].excerpt, 'Beginning of range.');
  assert.equal(lookup(1, 1, 1, new URLSearchParams({ translation: 'XYZ' })).status, 400);
  const secondPage = lookup(1, 1, 1, new URLSearchParams({ page: 2 })).body;
  assert.deepEqual(secondPage.targets, [{ bookId: 2, chapter: 1, startVerse: 4, endVerse: 4, excerpt: null }]);
  const filtered = lookup(1, 1, 1, new URLSearchParams({ book: 2 })).body;
  assert.equal(filtered.filteredTotal, 3);
  assert.deepEqual(filtered.books, body.books);
  assert.ok(filtered.targets.every(({ bookId }) => bookId === 2));
  assert.deepEqual(summarizeChapter(1, 1), {
    1: { total: body.total, bookCount: body.books.length },
    2: { total: 1, bookCount: 1 },
  });
});

test('links users voted down are left out of the list, the book chart and the counts', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  db.exec(`
    CREATE TABLE cross_refs (
      source_book_id INTEGER, source_chapter INTEGER, source_verse INTEGER,
      target_book_id INTEGER, target_chapter INTEGER, target_verse_start INTEGER,
      target_verse_end INTEGER, votes INTEGER
    );
    INSERT INTO cross_refs VALUES
      (1, 1, 1, 2, 1, 1, NULL, 7),
      (1, 1, 1, 2, 1, 2, NULL, 0),
      (1, 1, 1, 2, 1, 3, NULL, NULL),
      (1, 1, 1, 1, 1, 2, NULL, -86),
      (1, 1, 1, 2, 1, 4, NULL, -1),
      (1, 1, 1, 2, 1, 4, NULL, 3),
      (1, 1, 1, 2, 1, 5, NULL, -2),
      (1, 1, 1, 2, 1, 5, NULL, -9);
  `);
  const verseQuery = db.prepare('SELECT NULL AS text WHERE ? AND ? AND ? AND ? AND ?');
  const { lookUpCrossReferences: lookup, summarizeChapter } = createCrossReferenceLookup(db, [[3], [5]], verseQuery);
  const { body } = lookup(1, 1, 1, new URLSearchParams());
  assert.equal(body.total, 4);
  assert.deepEqual(body.books, [{ bookId: 2, count: 4 }]);
  assert.deepEqual(body.targets.map(({ startVerse }) => startVerse), [1, 4, 2, 3]);
  assert.deepEqual(summarizeChapter(1, 1), { 1: { total: 4, bookCount: 1 } });
});

test('lookup reports unavailable data when the cross-reference table is absent', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  const { lookUpCrossReferences: lookup, summarizeChapter } = createCrossReferenceLookup(db, [[1]]);
  assert.equal(lookup(1, 1, 1, new URLSearchParams()).status, 503);
  assert.equal(lookup(1, 1, 2, new URLSearchParams()).status, 404);
  assert.equal(summarizeChapter(1, 1), null);
});
