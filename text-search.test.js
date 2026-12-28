const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { createTextSearch, createIndexedVerseSearch, groupEnglishWords, relatedForms } = require('./text-search');

test('search returns the text and highlights for each matching verse', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  db.exec(`
    CREATE TABLE verses (book_id INTEGER, chapter INTEGER, verse INTEGER, translation TEXT, text TEXT);
    CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses');
    INSERT INTO verses VALUES
      (1, 1, 1, 'NASB', 'A wall stood here.'),
      (16, 1, 3, 'NASB', 'The wall was broken down.'),
      (16, 2, 8, 'NASB', 'They needed timber for the WALL.');
    INSERT INTO verses_fts (verses_fts) VALUES ('rebuild');
  `);

  const search = createTextSearch(db, new Map([[16, 'Nehemiah']]));
  const { total, matches } = search(new URLSearchParams({ q: 'wall', book: '16' }));
  assert.equal(total, 2);
  assert.deepEqual(matches, [
    { bookId: 16, chapter: 1, verse: 3, text: 'The wall was broken down.', highlights: [[4, 8]] },
    { bookId: 16, chapter: 2, verse: 8, text: 'They needed timber for the WALL.', highlights: [[27, 31]] },
  ]);
});

test('search reads the requested edition and rejects unsupported ones', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  db.exec(`
    CREATE TABLE verses (book_id INTEGER, chapter INTEGER, verse INTEGER, translation TEXT, text TEXT);
    CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses');
    INSERT INTO verses VALUES
      (43, 3, 16, 'NASB', 'whoever believes in Him'),
      (43, 3, 16, 'KJV', 'whosoever believeth in him');
    INSERT INTO verses_fts (verses_fts) VALUES ('rebuild');
  `);

  const search = createTextSearch(db, new Map([[43, 'John']]), undefined, ['NASB', 'KJV']);
  assert.equal(search(new URLSearchParams({ q: 'believeth' })).total, 0);
  const kjv = search(new URLSearchParams({ q: 'believeth', edition: 'KJV' }));
  assert.equal(kjv.edition, 'KJV');
  assert.deepEqual(kjv.matches, [{ bookId: 43, chapter: 3, verse: 16, text: 'whosoever believeth in him', highlights: [[10, 19]] }]);
  assert.ok(search(new URLSearchParams({ q: 'him', edition: 'ASV' })).error);
});

test('search highlights a whole page at once and reuses sorted hits for later pages', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  db.exec(`
    CREATE TABLE verses (book_id INTEGER, chapter INTEGER, verse INTEGER, translation TEXT, text TEXT);
    CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses');
  `);
  // Interleave editions so a page's rowid range also contains another edition's matches.
  const insert = db.prepare('INSERT INTO verses VALUES (1, 1, ?, ?, ?)');
  for (let verse = 30; verse >= 1; verse--) {
    insert.run(verse, 'NASB', 'light number ' + verse);
    insert.run(verse, 'KJV', 'the light ' + verse);
  }
  db.exec("INSERT INTO verses_fts (verses_fts) VALUES ('rebuild')");

  let finds = 0;
  const getSearch = (edition) => {
    const search = createIndexedVerseSearch(db, edition);
    return { ...search, findPositions: (...args) => (finds++, search.findPositions(...args)) };
  };
  const search = createTextSearch(db, new Map([[1, 'Genesis']]), getSearch, ['NASB', 'KJV']);
  const first = search(new URLSearchParams({ q: 'light' }));
  assert.equal(first.total, 30);
  assert.deepEqual(first.matches.map(({ verse }) => verse), Array.from({ length: 25 }, (_, index) => index + 1));
  for (const { verse, text, highlights } of first.matches) {
    assert.equal(text, 'light number ' + verse);
    assert.deepEqual(highlights, [[0, 5]]);
  }

  const second = search(new URLSearchParams({ q: '  light ', page: '2' }));
  assert.deepEqual(second.matches.map(({ verse }) => verse), [26, 27, 28, 29, 30]);
  assert.deepEqual(second.matches[0], { bookId: 1, chapter: 1, verse: 26, text: 'light number 26', highlights: [[0, 5]] });
  assert.equal(finds, 1);

  assert.equal(search(new URLSearchParams({ q: 'light', edition: 'KJV' })).matches[0].text, 'the light 1');
  assert.equal(search(new URLSearchParams({ q: 'light', book: '1' })).total, 30);
  assert.equal(finds, 3);
});

test('an unquoted word with an apostrophe is searched as a phrase', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  db.exec(`
    CREATE TABLE verses (book_id INTEGER, chapter INTEGER, verse INTEGER, translation TEXT, text TEXT);
    CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses');
    INSERT INTO verses VALUES
      (1, 28, 17, 'NASB', 'This is none other than the house of God''s.'),
      (20, 16, 9, 'NASB', 'The mind of man''s heart plans his way, but God directs.'),
      (45, 3, 3, 'NASB', 'What if God’s faithfulness stands?'),
      (43, 12, 3, 'NASB', 'She anointed Jesus'' feet.');
    INSERT INTO verses_fts (verses_fts) VALUES ('rebuild');
  `);

  const search = createTextSearch(db, new Map());
  const refs = (q) => search(new URLSearchParams({ q })).matches.map(({ bookId }) => bookId);
  assert.deepEqual(refs("God's"), [1, 45]);
  assert.deepEqual(refs('God’s'), [1, 45]);
  assert.deepEqual(refs('"God\'s"'), [1, 45]);
  assert.deepEqual(refs("God's house"), [1]);
  assert.deepEqual(refs("Jesus' feet"), [43]);
  assert.deepEqual(refs('God heart'), [20]);
});

test('apostrophe words group into one term, other words stay separate', () => {
  assert.deepEqual(groupEnglishWords("God's house"), [['God', 's'], ['house']]);
  assert.deepEqual(groupEnglishWords('Lord’s Jesus\' feet'), [['Lord', 's'], ['Jesus'], ['feet']]);
});

function wordFormsFixture(context) {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  db.exec(`
    CREATE TABLE verses (book_id INTEGER, chapter INTEGER, verse INTEGER, translation TEXT, text TEXT);
    CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses');
    INSERT INTO verses VALUES
      (43, 3, 16, 'NASB', 'For God so loved the world.'),
      (43, 3, 35, 'NASB', 'The Father loves the Son.'),
      (43, 13, 34, 'NASB', 'Love one another.'),
      (62, 4, 7, 'NASB', 'Everyone who is loving is born of God.'),
      (43, 3, 18, 'NASB', 'He who believes in Him is not judged.'),
      (43, 20, 31, 'NASB', 'Believing, you may have life.'),
      (44, 5, 14, 'NASB', 'Believers were added to the Lord.'),
      (41, 9, 24, 'NASB', 'I do believe; help my unbelief.'),
      (40, 6, 26, 'NASB', 'Look at the birds of the air.'),
      (1, 1, 1, 'NASB', 'In the beginning God created the heavens.');
    INSERT INTO verses_fts (verses_fts) VALUES ('rebuild');
  `);
  const search = createTextSearch(db, new Map());
  return (q, options = {}) => search(new URLSearchParams({ q, ...options }));
}

test('a trailing * finds every word that starts with it', (context) => {
  const search = wordFormsFixture(context);
  const believe = search('believ*');
  assert.deepEqual(believe.matches.map(({ verse }) => verse), [24, 18, 31, 14]);
  assert.deepEqual(believe.matches.map(({ text, highlights: [[from, to]] }) => text.slice(from, to)),
    ['believe', 'believes', 'Believing', 'Believers']);
  assert.equal(search('"believ*"').total, 0, 'quoted phrases stay exact');
  assert.equal(search('be*').error, 'Enter at least three letters before *.');
  assert.equal(search('love').total, 1, 'plain words stay exact');
});

test('related forms add common endings to ordinary words', (context) => {
  const search = wordFormsFixture(context);
  const love = search('love', { forms: 'related' });
  assert.equal(love.forms, 'related');
  assert.deepEqual(love.matches.map(({ text, highlights: [[from, to]] }) => text.slice(from, to)),
    ['loved', 'loves', 'Love', 'loving']);
  assert.equal(search('"love one"', { forms: 'related' }).total, 1);
  assert.equal(search('"loved one"', { forms: 'related' }).total, 0, 'quoted phrases stay exact');
  assert.equal(search('the', { forms: 'related' }).total, 5, 'the does not find thing');
  assert.equal(search('love', { forms: 'stems' }).error, 'Choose exact or related word forms.');
  assert.equal(search('love').forms, 'exact');
});

test('related forms cover regular, KJV and spelling-change endings', () => {
  const has = (word, ...forms) => forms.forEach((form) => assert.ok(relatedForms(word).includes(form), word + ' → ' + form));
  const lacks = (word, ...forms) => forms.forEach((form) => assert.ok(!relatedForms(word).includes(form), word + ' ↛ ' + form));
  has('love', 'love', 'loves', 'loved', 'loving', 'loveth', 'lovest');
  has('walk', 'walks', 'walked', 'walking', 'walketh', 'walkest');
  has('sin', 'sins', 'sinned', 'sinning');
  has('carry', 'carries', 'carried', 'carrying');
  has('die', 'dies', 'died', 'dying');
  has('bless', 'blesses', 'blessed', 'blessing', 'blesseth');
  lacks('the', 'thing');
  lacks('see', 'seed');
  lacks('for', 'forest');
  assert.deepEqual(relatedForms('of'), ['of']);
});

test('verse positions are compact and keep their references', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  db.exec(`
    CREATE TABLE verses (book_id INTEGER, chapter INTEGER, verse INTEGER, translation TEXT, text TEXT);
    CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses');
  `);
  const insert = db.prepare('INSERT INTO verses VALUES (?, ?, ?, ?, ?)');
  // Psalm 119:176 and Revelation 22:21 test the packed form's largest chapter, verse and book.
  for (const [book, chapter, verse] of [[66, 22, 21], [19, 119, 176], [1, 1, 1], [19, 150, 6], [43, 3, 16]]) {
    insert.run(book, chapter, verse, 'KJV', 'praise him');
    insert.run(book, chapter, verse, 'NASB', 'praise Him ' + book);
  }
  db.exec("INSERT INTO verses_fts (verses_fts) VALUES ('rebuild')");
  const search = createIndexedVerseSearch(db, 'NASB');
  assert.equal(search.size, 5);
  const { positions } = search.findPositions([['praise']], null);
  assert.ok(positions instanceof Int32Array);
  assert.deepEqual(Array.from(positions, search.verseAt).map(({ bookId, chapter, verse }) => [bookId, chapter, verse]),
    [[66, 22, 21], [19, 119, 176], [1, 1, 1], [19, 150, 6], [43, 3, 16]]);
  assert.deepEqual(search.find([['praise']], 19).hits.map(({ chapter, verse }) => [chapter, verse]), [[119, 176], [150, 6]]);
  assert.ok(search.find([['praise']], null).hits.every(({ rowId }) => rowId % 2 === 0), 'KJV rows are skipped');

  const text = createTextSearch(db, new Map([[19, 'Psalms']]));
  assert.deepEqual(text(new URLSearchParams({ q: 'praise' })).matches.map(({ bookId }) => bookId), [1, 19, 19, 43, 66]);
});
