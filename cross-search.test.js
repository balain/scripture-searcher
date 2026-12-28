const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { stat } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { buildCrossIndex } = require('./build-cross-index');
const { attachCrossIndex, defaultIndexPath } = require('./cross-index');
const { createCrossSearch, parseCrossRequest } = require('./cross-search');
const { createIndexedVerseSearch } = require('./text-search');

const books = new Map([[1, 'Genesis'], [19, 'Psalms'], [43, 'John']]);
const parse = (q, options = {}) => parseCrossRequest(new URLSearchParams({ q, ...options }), books);

function createFixture(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE verses (book_id INTEGER, chapter INTEGER, verse INTEGER, translation TEXT, text TEXT);
    CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses');
    CREATE TABLE tokens (
      id INTEGER PRIMARY KEY, corpus TEXT, book_id INTEGER, chapter INTEGER, verse INTEGER,
      word_num INTEGER, src_chapter INTEGER, src_verse INTEGER, surface TEXT, lemma TEXT, strong TEXT
    );
    INSERT INTO verses VALUES
      (1, 1, 1, 'NASB', 'In the beginning'),
      (19, 51, 1, 'NASB', 'Have mercy'),
      (43, 1, 1, 'NASB', 'They believe in him'),
      (43, 1, 2, 'NASB', 'Believe in the word'),
      (43, 1, 3, 'NASB', 'They believe in him'),
      (43, 1, 4, 'NASB', 'Word of life'),
      (43, 1, 6, 'NASB', 'Mercy'),
      (43, 1, 7, 'NASB', '[]');
    INSERT INTO tokens (corpus, book_id, chapter, verse, word_num, src_chapter, src_verse, surface, lemma, strong) VALUES
      ('WLC',1,1,1,1,NULL,NULL,'בְּרֵאשִׁית','רֵאשִׁית','H7225'),
      ('LXX',19,51,1,1,50,1,'ἐλέησόν','ἐλεέω','G1653'),
      ('GNT',43,1,1,1,1,1,'πιστεύουσιν','πιστεύω','G4100'),
      ('GNT',43,1,1,2,1,1,'αὐτοὶ','αὐτός','G846'),
      ('GNT',43,1,1,3,1,1,'εἰς','εἰς','G1519'),
      ('GNT',43,1,2,1,1,2,'πιστεύουσιν','πιστεύω','G4100'),
      ('GNT',43,1,2,2,1,3,'εἰς','εἰς','G1519'),
      ('GNT',43,1,3,1,1,3,'πιστεύω','πιστεύω','G4100'),
      ('GNT',43,1,3,2,1,3,'εἰς','εἰς',NULL),
      ('GNT',43,1,4,1,1,4,'Λόγος','λόγος','G3056'),
      ('GNT',43,1,5,1,1,5,'λόγος','λόγος','G3056'),
      ('GNT',43,1,6,1,1,6,'λόγος','λόγος','G3056'),
      ('GNT',43,1,7,1,1,7,'λόγος','λόγος','G3056');
  `);
  const verse = db.prepare("INSERT INTO verses VALUES (43, 2, ?, 'NASB', ?)");
  const token = db.prepare("INSERT INTO tokens VALUES (NULL,'GNT',43,2,?,1,2,?,'λόγος','λόγος','G3056')");
  for (let i = 1; i <= 26; i++) {
    verse.run(i, 'A word in verse ' + i);
    token.run(i, i);
  }
  db.exec("INSERT INTO verses_fts (verses_fts) VALUES ('rebuild')");
  db.close();
}

test('validates cross-language syntax, aliases and limits', () => {
  assert.equal(parse('NAS95:word AND nasb:word').error, 'Search at least two different editions.');
  const unfinished = ' GNT:@λόγος AND NAS95:"word';
  assert.deepEqual(parse(unfinished), {
    error: 'Close the phrase with a double quote.', field: 'q', offset: unfinished.indexOf('"'),
  });
  assert.match(parse('GNT:(@λόγος >0 @εἰς) AND NAS95:word').error, /distance/);
  assert.match(parse('GNT:(@λόγος >21 @εἰς) AND NAS95:word').error, /distance/);
  assert.match(parse('GNT:@λόγος AND NAS95:=word').error, /English word/);
  assert.match(parse('GNT:@λόγος AND NOT (NAS95:word OR WLC:@H1)').error, /edition/);
  assert.match(parse('GNT:λόγος AND NAS95:word', { book: '99' }).error, /book/);
  assert.match(parse('GNT:λόγος AND NAS95:word', { page: String(Number.MAX_SAFE_INTEGER) }).error, /page/);
});

test('uses positional matches, verified exclusions and canonical paging', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'cross-search-test-'));
  context.after(() => rmSync(directory, { force: true, recursive: true }));
  const source = join(directory, 'test.db');
  createFixture(source);
  const db = new DatabaseSync(source, { readOnly: true });
  context.after(() => db.close());
  const sourceStat = await stat(source);
  await assert.rejects(attachCrossIndex(db, source, sourceStat, defaultIndexPath(source)), /unavailable/);
  await buildCrossIndex(source);
  await attachCrossIndex(db, source, sourceStat, defaultIndexPath(source));
  let english;
  const read = db.prepare("SELECT text FROM verses WHERE translation='NASB' AND book_id=? AND chapter=? AND verse=?");
  const search = createCrossSearch(db, () => english ??= createIndexedVerseSearch(db, 'NASB'),
    (...ref) => read.get(...ref) ?? {}, (_edition, _book, _chapter, _verse, positions) => [...positions]);
  const run = (q, options) => search(parse(q, options));
  const refs = (result) => result.matches.map(({ bookId, chapter, verse }) => [bookId, chapter, verse]);

  const proximity = run('GNT:(@πιστεύω >2 @εἰς) AND NAS95:“believe in”');
  assert.deepEqual(refs(proximity), [[43, 1, 1], [43, 1, 3]]);
  assert.deepEqual(proximity.matches[0].editions.GNT.positions, [1, 3]);
  assert.deepEqual(proximity.matches[0].editions.NAS95.ranges, [[5, 15]]);
  assert.deepEqual(refs(run('GNT:"@πιστεύω @εἰς" AND NAS95:"believe in"')), [[43, 1, 3]]);
  assert.deepEqual(refs(run('GNT:(@εἰς >2 @πιστεύω) AND NAS95:"believe in"')), []);
  assert.deepEqual(refs(run('GNT:(@εἰς ~2 @πιστεύω) AND NAS95:"believe in"')), refs(proximity));
  assert.deepEqual(refs(run('GNT:=λόγος AND NAS95:word', { page: '2' })), [[43, 2, 26]]);
  assert.equal(run('GNT:λογοσ AND NAS95:word').total, 27);
  assert.deepEqual(refs(run('WLC:בראשית AND NAS95:beginning')), [[1, 1, 1]]);
  assert.deepEqual(refs(run('WLC:@h7225 AND NASB:beginning')), [[1, 1, 1]]);
  assert.deepEqual(refs(run('LXX:@G1653 AND NAS95:mercy', { book: '19' })), [[19, 51, 1]]);
  assert.deepEqual(refs(run('GNT:@λόγος AND NOT NAS95:word')), [[43, 1, 6]]);
  assert.deepEqual(refs(run('NAS95:"believe in" AND NOT GNT:@G99999')), [[43, 1, 1], [43, 1, 2]]);
  assert.deepEqual(refs(run('WLC:@H7225 OR LXX:@G1653 AND NAS95:mercy')), [[1, 1, 1], [19, 51, 1]]);
  assert.deepEqual(refs(run('(WLC:@H7225 OR LXX:@G1653) AND NAS95:mercy')), [[19, 51, 1]]);
  assert.deepEqual(refs(run('GNT:=Λόγος OR NAS95:life')), [[43, 1, 4]]);
  assert.deepEqual(Object.keys(run('GNT:=Λόγος OR NAS95:life').matches[0].editions), ['GNT', 'NAS95']);

  const otherPath = join(directory, 'other.db');
  createFixture(otherPath);
  const other = new DatabaseSync(otherPath);
  context.after(() => other.close());
  other.exec("UPDATE verses SET text = 'A different verse' WHERE book_id = 1");
  await assert.rejects(attachCrossIndex(other, otherPath, await stat(otherPath), defaultIndexPath(source)),
    /does not match/);
  assert.equal(other.prepare("SELECT count(*) AS count FROM pragma_database_list WHERE name='cross_search'").get().count, 0);
});

test('an unquoted NAS95 word with an apostrophe is one phrase term', () => {
  const nas95 = (q) => parse(q).tree.right.groups;
  assert.deepEqual(nas95("GNT:λόγος AND NAS95:(God's word)"), [['God', 's'], ['word']]);
  assert.deepEqual(nas95('GNT:λόγος AND NAS95:God’s'), [['God', 's']]);
  assert.deepEqual(nas95("GNT:λόγος AND NAS95:Jesus'"), [['Jesus']]);
});

test('the index check hashes in small chunks and starts when the server does', async (context) => {
  const { createHash } = require('node:crypto');
  const { writeFileSync } = require('node:fs');
  const { hashChunkSize, hashFile } = require('./cross-index');
  const directory = mkdtempSync(join(tmpdir(), 'cross-hash-test-'));
  context.after(() => rmSync(directory, { force: true, recursive: true }));
  const file = join(directory, 'data.bin');
  const body = Buffer.alloc(3 * hashChunkSize + 17, 7);
  writeFileSync(file, body);
  assert.equal(await hashFile(file), createHash('sha256').update(body).digest('hex'));
  assert.ok(hashChunkSize <= 1024 * 1024, 'chunks stay small so requests run between them');

  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  await hashFile(file);
  clearInterval(timer);
  assert.ok(ticks > 0, 'other work runs while the file is hashed');

  const server = require('node:fs').readFileSync(join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /listen\(port, '127\.0\.0\.1', \(\) => \{[^}]*loadCrossSearch\(\)\.catch/s);
});
