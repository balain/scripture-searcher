const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openStore, prepare } = require('./translation-store');
const { createIndexedVerseSearch } = require('./text-search');

test('source formats preserve punctuation, normalize spaces and identify gaps', () => {
  const counts = [[4]];
  for (const [format, source] of [
    ['csv', '\ufeffbook,chapter,verse,text\r\nGEN,1,2,"A,  ""quote"""'],
    ['tsv', '1\t1\t2\tA, "quote"'],
    ['text', 'Genesis 1:2 A, "quote"'],
  ]) {
    const { rows, report } = prepare(source, format, counts);
    assert.deepEqual(rows, [[1, 1, 2, 'A, "quote"']]);
    assert.deepEqual(report.gaps, ['GEN 1:1', 'GEN 1:3–4']);
  }
  const source = 'Gen,1,1,a\n1,1,1,b\n1,1,0,c\n1,2,1,d\n1,1,2,"unfinished\n1,1,3,';
  assert.equal(prepare(source, 'csv', counts).report.invalid, 5);
});

test('publishing, replacing and removing update registration and search atomically', (t) => {
  const base = new DatabaseSync(':memory:');
  const { db, run, list } = openStore(':memory:', base, [[2]], new Set(['NASB']));
  t.after(() => { db.close(); base.close(); });
  const item = { id: 'TST', name: 'Test', url: 'https://example.org/', credit: 'Example',
    action: 'import', format: 'text', source: 'Gen 1:1 Alpha' };
  assert.throws(() => run({ ...item, id: 'NASB' }), /unique/);
  assert.throws(() => run(item), /gaps/);
  assert.equal(run({ ...item, action: 'preview' }).missing, 1);
  assert.deepEqual(list(), []);
  run({ ...item, acceptGaps: true });
  const hits = (word) => createIndexedVerseSearch(db, 'TST').find([[word]], null).hits.length;
  const replacement = { ...item, revision: list()[0].revision, source: 'Gen 1:2 Beta\nGen 1:1 Gamma' };
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON verses BEGIN SELECT RAISE(ABORT, 'failure'); END");
  assert.throws(() => run(replacement), /failure/);
  assert.equal(hits('alpha'), 1);
  db.exec('DROP TRIGGER fail');
  run(replacement);
  assert.throws(() => run(replacement), /changed/);
  assert.equal(hits('alpha'), 0);
  assert.equal(hits('beta'), 1);
  run({ ...list()[0], name: 'Updated', action: 'edit' });
  assert.equal(list()[0].name, 'Updated');
  run({ action: 'validate' });
  run({ ...list()[0], action: 'remove' });
  assert.deepEqual(list(), []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM verses').get().n, 0);
});
