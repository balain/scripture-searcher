// Checks the Bible database for problems that readers would see. Never writes to it.
// Usage: node scripts/check-database.js [bcv.db]
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createWordLookup } = require('../word-details');

const requiredTables = [
  'book_meta', 'verses', 'verses_fts', 'tokens', 'cross_refs', 'lex_brief', 'study_entries', 'study_strongs', 'study_sources',
];
const requiredTranslations = ['NASB', 'Heb', 'GNT'];
const corpora = ['WLC', 'LXX', 'GNT'];

// Lemmas with no identically spelled lexicon entry, matched to an entry (`dstrong`) by hand.
const reviewedLemmas = new Map([
  ['οὔ', 'G3756'], // the accented form of οὐ, "no"
  ['πώς', 'G4458'], // enclitic, as in εἴ πως and μή πως
  ['Φαρές', 'G5329'], ['φαρες', 'G5329'], // Perez
  ['Καλός', 'G2570H'], // Fair Havens, Acts 27:8
]);

// Reviewed exceptions, as book:chapter:verse. The edition of the Greek text leaves these verses out,
// or prints them inside another verse (Acts 19:41).
const versesWithoutGreek = new Set(`
  40:17:21 40:18:11 40:23:14 41:7:16 41:9:44 41:9:46 41:11:26 41:15:28 42:17:36 42:23:17 43:5:4 43:7:53
  43:8:1 43:8:2 43:8:3 43:8:4 43:8:5 43:8:6 43:8:7 43:8:8 43:8:9 43:8:10 43:8:11
  44:8:37 44:15:34 44:19:41 44:24:7 44:28:29 45:16:25 45:16:26 45:16:27
`.trim().split(/\s+/));
const emptyVerses = new Set(`
  Heb:16:7:68 LEB:16:7:68 LEB:40:17:21 LEB:40:18:11 LEB:40:23:14 LEB:41:7:16 LEB:41:9:44 LEB:41:9:46
  LEB:41:11:26 LEB:41:15:28 LEB:42:17:36 LEB:42:23:17 LEB:44:8:37 LEB:44:15:34 LEB:44:19:41 LEB:44:24:7
  LEB:44:28:29 LEB:45:16:25 LEB:45:16:26 LEB:45:16:27 LEB:47:13:14
`.trim().split(/\s+/));
// Words the Hebrew text itself leaves unpointed: written (ketiv) forms.
const unpointedVerses = new Set(['7:16:25', '8:3:12', '12:5:18', '24:38:16', '24:39:12', '26:48:16']);
const paragraphMark = 'פ';

const hebrewLetter = /[\u05d0-\u05ea]/;
const hebrewPoint = /[\u05b0-\u05bc\u05c1\u05c2\u05c7]/;
const isUnpointed = (word) => hebrewLetter.test(word) && !hebrewPoint.test(word) && word !== paragraphMark;

// Greek words tagged with an entry whose spelling differs from the lemma, when another entry matches it,
// accents and breathings included. Each result names the entry the words should have.
function findGreekMismatches(db) {
  const entries = db.prepare(`
    SELECT estrong, dstrong, lemma, translit, gloss FROM lex_brief WHERE lang = 'Grk'
    ORDER BY CAST(substr(estrong, 2) AS INTEGER), dstrong
  `).all().map((entry) => ({ ...entry, lemma: entry.lemma?.normalize('NFC') }));
  const byLemma = Map.groupBy(entries, ({ lemma }) => lemma);
  const byId = new Map(entries.map((entry) => [entry.dstrong, entry]));
  return db.prepare(`
    SELECT corpus, lemma, strong, count(*) AS count FROM tokens
    WHERE corpus IN ('GNT', 'LXX') AND strong <> '' AND lemma <> '' GROUP BY corpus, lemma, strong
  `).all().flatMap((word) => {
    const lemma = word.lemma.normalize('NFC');
    const matches = byLemma.get(lemma) ?? [byId.get(reviewedLemmas.get(lemma))].filter(Boolean);
    if (!matches.length || matches.some(({ estrong }) => estrong === word.strong)) return [];
    return [{ ...word, entry: matches[0] }];
  });
}

function checkStructure(db, report) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name));
  const missing = requiredTables.filter((name) => !tables.has(name));
  if (missing.length) {
    report('Missing tables', missing);
    return false;
  }
  const ids = db.prepare('SELECT id FROM book_meta ORDER BY id').all().map(({ id }) => id);
  if (ids.length !== 66 || ids.some((id, index) => id !== index + 1)) report('Book IDs are not 1 to 66', [ids.length + ' books']);
  const has = (table, column, value) => db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`).get(value);
  report('Missing translations', requiredTranslations.filter((id) => !has('verses', 'translation', id)));
  report('Missing tagged texts', corpora.filter((id) => !has('tokens', 'corpus', id)));
  return true;
}

function checkDatabase(db) {
  const problems = [];
  const report = (title, items) => { if (items.length) problems.push({ title, items }); };
  if (!checkStructure(db, report)) return problems;

  const books = new Map(db.prepare('SELECT id, name, chapters, testament FROM book_meta').all().map((book) => [book.id, book]));
  const label = (bookId, chapter, verse) => (books.get(bookId)?.name ?? 'Book ' + bookId) + ' ' + chapter + ':' + verse;

  report('Greek words tagged with a look-alike entry', findGreekMismatches(db).map(({ corpus, lemma, strong, count, entry }) =>
    corpus + ' ' + lemma + ' has ' + strong + ' instead of ' + entry.estrong + ' (' + count + ' words)'));

  const unpointed = [];
  for (const row of db.prepare("SELECT book_id, chapter, verse, text FROM verses WHERE translation = 'Heb'").iterate()) {
    const ref = [row.book_id, row.chapter, row.verse];
    if (unpointedVerses.has(ref.join(':'))) continue;
    for (const word of row.text.split(/\s+/)) if (isUnpointed(word)) unpointed.push(label(...ref) + ' ' + word);
  }
  report('Hebrew words without vowel points', unpointed);

  const { lookUpInterlinearChapter } = createWordLookup(db, books);
  for (const corpus of corpora) {
    const unmatched = [];
    for (const { id, chapters } of books.values()) {
      for (let chapter = 1; chapter <= chapters; chapter++) {
        for (const { verse, words } of lookUpInterlinearChapter(corpus, id, chapter) ?? []) {
          for (const { surface, wordNum } of words) if (wordNum === null) unmatched.push(label(id, chapter, verse) + ' ' + surface);
        }
      }
    }
    report(corpus + ' words without word details', unmatched);
  }

  const inOneOnly = db.prepare(`
    SELECT book_id, chapter, verse FROM verses JOIN book_meta ON book_meta.id = book_id
    WHERE testament = ? AND translation = ?
    EXCEPT SELECT book_id, chapter, verse FROM verses WHERE translation = ? ORDER BY book_id, chapter, verse
  `);
  report('Old Testament verses without Hebrew', inOneOnly.all('OT', 'NASB', 'Heb').map((row) => label(...Object.values(row))));
  report('New Testament verses without Greek', inOneOnly.all('NT', 'NASB', 'GNT').map(Object.values)
    .filter((ref) => !versesWithoutGreek.has(ref.join(':'))).map((ref) => label(...ref)));
  report('Greek verses without English', inOneOnly.all('NT', 'GNT', 'NASB').map((row) => label(...Object.values(row))));

  report('Empty verses', db.prepare(`
    SELECT translation, book_id, chapter, verse FROM verses WHERE text = '' ORDER BY translation, book_id, chapter, verse
  `).all().map(Object.values).filter((row) => !emptyVerses.has(row.join(':')))
    .map(([translation, ...ref]) => translation + ' ' + label(...ref)));
  return problems;
}

function printProblems(problems, limit = 10) {
  for (const { title, items } of problems) {
    console.error(title + ': ' + items.length.toLocaleString('en-US'));
    for (const item of items.slice(0, limit)) console.error('  ' + item);
    if (items.length > limit) console.error('  …');
  }
}

if (require.main === module) {
  const path = process.argv[2] || process.env.BIBLE_DB_PATH || join(__dirname, '..', 'data', 'bcv.db');
  if (!existsSync(path)) {
    console.error('No Bible database at ' + path + '.');
    process.exit(1);
  }
  const db = new DatabaseSync(path, { readOnly: true });
  // Hold one lock for the whole check, as the server does.
  db.exec('PRAGMA locking_mode = EXCLUSIVE');
  const problems = checkDatabase(db);
  db.close();
  printProblems(problems);
  if (problems.length) process.exitCode = 1;
  else console.log('No problems found in ' + path + '.');
}

module.exports = { checkDatabase, findGreekMismatches, isUnpointed, printProblems };
