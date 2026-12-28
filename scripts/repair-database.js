// Writes a corrected copy of the Bible database. The source is never changed.
// Usage: node scripts/repair-database.js <bcv.db> <corrected.db>
const { copyFileSync, existsSync, mkdtempSync, realpathSync, renameSync, rmSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { checkDatabase, findGreekMismatches, isUnpointed, printProblems } = require('./check-database');

// The import matched Greek lemmas to the lexicon without their accents.
function repairGreekEntries(db) {
  const update = db.prepare('UPDATE tokens SET strong = ?, translit = ?, gloss = ? WHERE corpus = ? AND lemma = ? AND strong = ?');
  let count = 0;
  for (const { corpus, lemma, strong, entry } of findGreekMismatches(db)) {
    count += Number(update.run(entry.estrong, entry.translit, entry.gloss, corpus, lemma, strong).changes);
  }
  return count;
}

// The displayed text lost the points of each verse's first word. The tagged word still has them.
function repairHebrewPoints(db) {
  const letters = (word) => word.replace(/[^\u05d0-\u05ea]/g, '');
  const firstToken = db.prepare(`
    SELECT surface FROM tokens WHERE corpus = 'WLC' AND book_id = ? AND chapter = ? AND verse = ? ORDER BY word_num LIMIT 1
  `);
  const update = db.prepare("UPDATE verses SET text = ? WHERE translation = 'Heb' AND book_id = ? AND chapter = ? AND verse = ?");
  let count = 0;
  for (const { book_id: book, chapter, verse, text } of db.prepare("SELECT * FROM verses WHERE translation = 'Heb'").all()) {
    const [first] = text.split(' ', 1);
    const surface = firstToken.get(book, chapter, verse)?.surface;
    if (!isUnpointed(first) || !surface || letters(surface) !== letters(first)) continue;
    update.run(surface + text.slice(first.length), book, chapter, verse);
    count++;
  }
  return count;
}

// The displayed Greek kept its own verse numbers where they differ from the English ones. The tagged
// words already follow the English numbers, so a verse with text but no tagged words has to move.
function repairGreekVerses(db) {
  const text = db.prepare("SELECT text FROM verses WHERE translation = 'GNT' AND book_id = ? AND chapter = ? AND verse = ?");
  const hasWords = db.prepare("SELECT 1 FROM tokens WHERE corpus = 'GNT' AND book_id = ? AND chapter = ? AND verse = ?");
  const insert = db.prepare("INSERT INTO verses (translation, book_id, chapter, verse, text) VALUES ('GNT', ?, ?, ?, ?)");
  const update = db.prepare("UPDATE verses SET text = ? WHERE translation = 'GNT' AND book_id = ? AND chapter = ? AND verse = ?");
  const remove = db.prepare("DELETE FROM verses WHERE translation = 'GNT' AND book_id = ? AND chapter = ? AND verse = ?");
  let count = 0;
  for (const row of db.prepare("SELECT * FROM versification_map WHERE tradition = 'GNT' AND verse IS NOT NULL").all()) {
    const from = [row.src_book_id, row.src_chapter, row.src_verse];
    const to = [row.book_id, row.chapter, row.verse];
    const moved = text.get(...from)?.text;
    if (!moved || hasWords.get(...from)) continue;
    const existing = text.get(...to)?.text;
    if (existing === undefined) insert.run(...to, moved);
    else update.run(moved + ' ' + existing, ...to);
    remove.run(...from);
    count++;
  }

  // English 2 Corinthians 13:13 is the second sentence of Greek 13:12, which the map can't express.
  const verse12 = [47, 13, 12];
  const verse13 = [47, 13, 13];
  const start = db.prepare(`
    SELECT word_num FROM tokens WHERE corpus = 'GNT' AND book_id = ? AND chapter = ? AND verse = ? AND surface = 'ἀσπάζονται'
  `).get(...verse12)?.word_num;
  if (start) {
    const full = text.get(...verse12).text;
    const split = full.indexOf('ἀσπάζονται');
    insert.run(...verse13, full.slice(split));
    update.run(full.slice(0, split).trim(), ...verse12);
    db.prepare(`
      UPDATE tokens SET verse = 13, word_num = word_num - ?
      WHERE corpus = 'GNT' AND book_id = ? AND chapter = ? AND verse = ? AND word_num >= ?
    `).run(start - 1, ...verse12, start);
    count++;
  }
  return count;
}

function repairDatabase(db) {
  db.exec('BEGIN');
  const repaired = {
    greekWords: repairGreekEntries(db),
    hebrewVerses: repairHebrewPoints(db),
    greekVerses: repairGreekVerses(db),
  };
  // Both search indexes read their text from these tables.
  for (const index of ['verses_fts', 'tokens_fts']) db.exec(`INSERT INTO ${index}(${index}) VALUES ('rebuild')`);
  db.exec('COMMIT');
  return repaired;
}

function writeRepairedCopy(sourcePath, outputPath) {
  const source = realpathSync(sourcePath);
  const output = resolve(outputPath);
  if (existsSync(output)) throw new Error(output + ' already exists. Choose a new file name.');
  if (existsSync(source + '-wal')) throw new Error('Use a closed Bible database without a write-ahead log.');
  const temp = mkdtempSync(join(dirname(output), '.repair-'));
  try {
    const copy = join(temp, 'bcv.db');
    // A file copy keeps the row IDs that the search indexes rely on. VACUUM INTO could renumber them.
    copyFileSync(source, copy);
    const db = new DatabaseSync(copy);
    let repaired;
    let problems;
    try {
      db.exec('PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF');
      repaired = repairDatabase(db);
      problems = checkDatabase(db);
    } finally {
      db.close();
    }
    if (!problems.length) renameSync(copy, output);
    return { repaired, problems };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const [, , source, output] = process.argv;
  if (!source || !output) {
    console.error('Usage: node scripts/repair-database.js <bcv.db> <corrected.db>');
    process.exit(2);
  }
  try {
    const { repaired, problems } = writeRepairedCopy(source, output);
    console.log('Greek words given the right dictionary entry: ' + repaired.greekWords.toLocaleString('en-US'));
    console.log('Hebrew verses with the first word pointed: ' + repaired.hebrewVerses.toLocaleString('en-US'));
    console.log('Greek verses moved to their English number: ' + repaired.greekVerses.toLocaleString('en-US'));
    if (problems.length) {
      printProblems(problems);
      console.error('Nothing was written, because these problems remain.');
      process.exitCode = 1;
    } else {
      console.log('No problems remain. Wrote ' + resolve(output) + '.');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { repairDatabase, writeRepairedCopy };
