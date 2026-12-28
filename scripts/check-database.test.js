const assert = require('node:assert/strict');
const { test } = require('node:test');
const { existsSync, mkdtempSync, readdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { checkDatabase } = require('./check-database');
const { repairDatabase, writeRepairedCopy } = require('./repair-database');

// Genesis 1:1, Romans 1:1, and the renumbered verses, with each problem the repair fixes.
function createDatabase(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE book_meta (id INTEGER PRIMARY KEY, name TEXT, chapters INTEGER, testament TEXT);
    CREATE TABLE verses (translation TEXT, book_id INTEGER, chapter INTEGER, verse INTEGER, text TEXT,
      PRIMARY KEY (translation, book_id, chapter, verse));
    CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses');
    CREATE TABLE tokens (corpus TEXT, book_id INTEGER, chapter INTEGER, verse INTEGER, word_num INTEGER,
      surface TEXT, lemma TEXT, strong TEXT, translit TEXT, gloss TEXT, morph TEXT, src_verse INTEGER);
    CREATE VIRTUAL TABLE tokens_fts USING fts5(surface, translit, gloss, lemma, content='tokens');
    CREATE TABLE lex_brief (estrong TEXT, dstrong TEXT, lang TEXT, lemma TEXT, translit TEXT, gloss TEXT, morph TEXT, meaning_plain TEXT);
    CREATE TABLE versification_map (tradition TEXT, src_book_id INTEGER, src_chapter INTEGER, src_verse INTEGER,
      book_id INTEGER, chapter INTEGER, verse INTEGER);
    CREATE TABLE cross_refs (id INTEGER);
    CREATE TABLE study_entries (id INTEGER, source TEXT, lang TEXT, lemma TEXT, lemma_key TEXT, senses TEXT);
    CREATE TABLE study_strongs (entry_id INTEGER, strong TEXT);
    CREATE TABLE study_sources (id TEXT, license TEXT, attribution TEXT, url TEXT, changes TEXT);
    INSERT INTO versification_map VALUES ('GNT', 47, 13, 13, 47, 13, 14), ('GNT', 66, 12, 18, 66, 13, 1);
  `);
  const book = db.prepare('INSERT INTO book_meta VALUES (?, ?, ?, ?)');
  for (let id = 1; id <= 66; id++) book.run(id, 'Book ' + id, id === 47 || id === 66 ? 13 : 1, id < 40 ? 'OT' : 'NT');
  const lexicon = db.prepare("INSERT INTO lex_brief (estrong, dstrong, lang, lemma, translit, gloss) VALUES (?, ?, 'Grk', ?, ?, ?)");
  for (const row of [
    ['G3551', 'G3551', 'νόμος', 'nomos', 'law'], ['G8405', 'G8405', 'νομός', 'nomos', 'abode'],
    ['G3756', 'G3756', 'οὐ', 'ou', 'no'], ['G3757', 'G3757', 'οὗ', 'hou', 'where'],
  ]) lexicon.run(...row);

  const verse = db.prepare('INSERT INTO verses VALUES (?, ?, ?, ?, ?)');
  const token = db.prepare(`INSERT INTO tokens (corpus, book_id, chapter, verse, word_num, surface, lemma, strong, translit, gloss, src_verse)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const addTokens = (corpus, ref, words, sourceVerse = ref[2]) => words.forEach(([surface, lemma = '', ...entry], index) =>
    token.run(corpus, ...ref, index + 1, surface, lemma, entry[0] ?? '', entry[1] ?? '', entry[2] ?? '', sourceVerse));
  const plain = (text) => text.split(' ').map((word) => [word]);

  verse.run('NASB', 1, 1, 1, 'In the beginning God created');
  verse.run('Heb', 1, 1, 1, 'בראשית בָּרָא');
  addTokens('WLC', [1, 1, 1], plain('בְּרֵאשִׁית בָּרָא'));
  addTokens('LXX', [1, 1, 1], [['νόμος', 'νόμος', 'G8405', 'nomos', 'abode']]);

  verse.run('NASB', 45, 1, 1, 'The Law is not');
  verse.run('GNT', 45, 1, 1, 'νόμος οὔ');
  addTokens('GNT', [45, 1, 1], [['νόμος', 'νόμος', 'G8405', 'nomos', 'abode'], ['οὔ', 'οὔ', 'G3757', 'hou', 'where']]);

  for (const [bookId, chapter, number] of [[47, 13, 12], [47, 13, 13], [47, 13, 14], [66, 12, 17], [66, 13, 1]]) {
    verse.run('NASB', bookId, chapter, number, 'English');
  }
  verse.run('GNT', 47, 13, 12, 'ἀσπάσασθε ἀλλήλους. ἀσπάζονται ὑμᾶς');
  verse.run('GNT', 47, 13, 13, 'ἡ χάρις');
  verse.run('GNT', 66, 12, 17, 'καὶ ὠργίσθη');
  verse.run('GNT', 66, 12, 18, 'καὶ ἐστάθη');
  verse.run('GNT', 66, 13, 1, 'Καὶ εἶδον');
  addTokens('GNT', [47, 13, 12], plain('ἀσπάσασθε ἀλλήλους ἀσπάζονται ὑμᾶς'));
  addTokens('GNT', [47, 13, 14], plain('ἡ χάρις'), 13);
  addTokens('GNT', [66, 12, 17], plain('καὶ ὠργίσθη'));
  addTokens('GNT', [66, 13, 1], plain('καὶ ἐστάθη Καὶ εἶδον'));
  for (const index of ['verses_fts', 'tokens_fts']) db.exec(`INSERT INTO ${index}(${index}) VALUES ('rebuild')`);
  return db;
}

test('the check names each kind of problem, and the repair clears them all', (context) => {
  const db = createDatabase();
  context.after(() => db.close());
  assert.deepEqual(checkDatabase(db).map(({ title, items }) => [title, items.length]), [
    ['Greek words tagged with a look-alike entry', 3],
    ['Hebrew words without vowel points', 1],
    ['GNT words without word details', 4],
    ['New Testament verses without Greek', 1],
    ['Greek verses without English', 1],
  ]);

  assert.deepEqual(repairDatabase(db), { greekWords: 3, hebrewVerses: 1, greekVerses: 3 });
  assert.deepEqual(checkDatabase(db), []);
  assert.deepEqual(repairDatabase(db), { greekWords: 0, hebrewVerses: 0, greekVerses: 0 });
});

test('the repair corrects definitions, vowel points, and verse numbers', (context) => {
  const db = createDatabase();
  context.after(() => db.close());
  repairDatabase(db);

  assert.deepEqual(
    db.prepare("SELECT corpus, strong, translit, gloss FROM tokens WHERE strong <> '' ORDER BY corpus, word_num").all().map(Object.values),
    [['GNT', 'G3551', 'nomos', 'law'], ['GNT', 'G3756', 'ou', 'no'], ['LXX', 'G3551', 'nomos', 'law']],
  );
  assert.equal(db.prepare("SELECT text FROM verses WHERE translation = 'Heb'").get().text, 'בְּרֵאשִׁית בָּרָא');
  assert.deepEqual(
    db.prepare("SELECT chapter, verse, text FROM verses WHERE translation = 'GNT' AND book_id > 45 ORDER BY book_id, chapter, verse")
      .all().map(Object.values),
    [
      [13, 12, 'ἀσπάσασθε ἀλλήλους.'], [13, 13, 'ἀσπάζονται ὑμᾶς'], [13, 14, 'ἡ χάρις'],
      [12, 17, 'καὶ ὠργίσθη'], [13, 1, 'καὶ ἐστάθη Καὶ εἶδον'],
    ],
  );
  assert.deepEqual(
    db.prepare("SELECT word_num, surface, src_verse FROM tokens WHERE book_id = 47 AND verse = 13 ORDER BY word_num").all().map(Object.values),
    [[1, 'ἀσπάζονται', 12], [2, 'ὑμᾶς', 12]],
  );
  const search = db.prepare('SELECT gloss FROM tokens_fts WHERE tokens_fts MATCH ?');
  assert.equal(search.all('law').length, 2);
  assert.equal(search.all('abode').length, 0);
});

test('missing tables, missing translations, and empty verses are reported', (context) => {
  const db = createDatabase();
  context.after(() => db.close());
  db.exec("DELETE FROM verses WHERE translation = 'Heb'; UPDATE verses SET text = '' WHERE translation = 'NASB' AND book_id = 45");
  const titles = checkDatabase(db).map(({ title, items }) => title + ': ' + items.join());
  assert.ok(titles.includes('Missing translations: Heb'));
  assert.ok(titles.includes('Old Testament verses without Hebrew: Book 1 1:1'));
  assert.ok(titles.includes('Empty verses: NASB Book 45 1:1'));
  db.exec('DROP TABLE cross_refs');
  assert.deepEqual(checkDatabase(db), [{ title: 'Missing tables', items: ['cross_refs'] }]);
});

test('the repaired copy leaves the source alone and is written only when it passes', (context) => {
  const folder = mkdtempSync(join(tmpdir(), 'repair-test-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const source = join(folder, 'bcv.db');
  const output = join(folder, 'fixed.db');
  const db = createDatabase(source);
  assert.throws(() => writeRepairedCopy(source, source), /already exists/);

  db.exec("INSERT INTO verses VALUES ('GNT', 45, 1, 2, 'λόγος')");
  assert.deepEqual(writeRepairedCopy(source, output).problems.map(({ title }) => title),
    ['GNT words without word details', 'Greek verses without English']);
  assert.equal(existsSync(output), false);

  db.exec("DELETE FROM verses WHERE book_id = 45 AND verse = 2");
  assert.deepEqual(writeRepairedCopy(source, output).problems, []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tokens WHERE gloss = ?').get('abode').n, 2);
  db.close();
  assert.deepEqual(readdirSync(folder).sort(), ['bcv.db', 'fixed.db']);
});
