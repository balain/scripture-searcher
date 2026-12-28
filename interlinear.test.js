const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, writeFileSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { renderGrammar, greekLexicalPart, interlinearGloss } = require('./interlinear-grammar');
const { tokenizerVersion, nas95Words, fingerprints, createAlignmentIndex } = require('./nas95-alignments');
const { importGroups } = require('./scripts/build-nas95-alignments');

test('grammar uses attributes from each corpus and leaves absent fields empty', () => {
  assert.deepEqual(renderGrammar('WLC', 'Article | Noun - masculine plural'), {
    short: 'Art | N-mp',
    full: 'Article · Noun - masculine plural',
  });
  assert.deepEqual(renderGrammar('WLC', 'Conjunctive waw | Verb - Qal - Consecutive imperfect - third person masculine singular'), {
    short: 'Conj-w | V-Qal-ConsecImpf-3ms',
    full: 'Conjunctive waw · Verb - Qal - Consecutive imperfect - third person masculine singular',
  });
  assert.deepEqual(renderGrammar('WLC', 'Preposition-b, Article | Noun - masculine singular construct | first person common singular'), {
    short: 'Prep-b, Art | N-msc | 1cs',
    full: 'Preposition-b, Article · Noun - masculine singular construct · first person common singular',
  });
  assert.deepEqual(renderGrammar('WLC', 'Article | Noun - md'), {
    short: 'Art | N-md',
    full: 'Article · Noun - masculine dual',
  });
  assert.deepEqual(renderGrammar('WLC', 'Verb - Qal - QalPassParticiple - feminine singular'), {
    short: 'V-Qal-QalPassPtc-fs',
    full: 'Verb - Qal - Qal passive participle - feminine singular',
  });
  assert.deepEqual(renderGrammar('LXX', 'V.AAI3S'), {
    short: 'V-AAI-3S',
    full: 'verb · aorist · active · indicative · third person · singular',
  });
  assert.deepEqual(renderGrammar('LXX', 'RA.NSM'), {
    short: 'Art-NSM',
    full: 'definite article · nominative · singular · masculine',
  });
  assert.deepEqual(renderGrammar('LXX', 'V.PAPNSM'), {
    short: 'V-PAP-NSM',
    full: 'verb · present · active · participle · nominative · singular · masculine',
  });
  assert.deepEqual(renderGrammar('LXX', 'A.ASMC'), {
    short: 'Adj-ASM-C',
    full: 'adjective · accusative · singular · masculine · comparative',
  });
  assert.deepEqual(renderGrammar('LXX', 'C+RP.NS'), {
    short: 'Conj+PersPron-NS',
    full: 'conjunction · personal pronoun · nominative · singular',
  });
  assert.deepEqual(renderGrammar('LXX', 'RI.NSM'), {
    short: 'IntPron-NSM',
    full: 'interrogative pronoun · nominative · singular · masculine',
  });
  assert.deepEqual(renderGrammar('LXX', 'RX.NSF'), {
    short: 'IndefRelPron-NSF',
    full: 'indefinite relative pronoun · nominative · singular · feminine',
  });
  assert.deepEqual(renderGrammar('GNT', '3IAI-S--'), {
    short: 'V-IAI-3S',
    full: 'verb · third person · imperfect · active · indicative · singular',
  });
  assert.deepEqual(renderGrammar('GNT', '----NSM-', 'noun'), {
    short: 'N-NSM',
    full: 'noun · nominative · singular · masculine',
  });
  assert.deepEqual(renderGrammar('GNT', '-PAPNSM-'), {
    short: 'V-PAP-NSM',
    full: 'verb · present · active · participle · nominative · singular · masculine',
  });
  assert.deepEqual(renderGrammar('GNT', '--------', 'preposition'), {
    short: 'Prep',
    full: 'preposition',
  });
  assert.equal(renderGrammar('GNT', '--------'), null);
  assert.equal(greekLexicalPart('λόγος', [{ lemma: 'λόγος', morph: 'G:N-M' }]), 'noun');
  assert.equal(greekLexicalPart('εἰμί', [{ lemma: 'εἶμι', morph: 'G:V' }]), undefined);
  assert.equal(interlinearGloss({ gloss: ' to be ' }), 'to be');
  assert.equal(interlinearGloss({ gloss: '-' }), null);
});

test('reviewed NAS95 groups round trip with UTF-16 spans and reject stale data', async (context) => {
  const path = mkdtempSync(join(tmpdir(), 'nas95-test-'));
  const db = new DatabaseSync(':memory:');
  context.after(() => {
    db.close();
    rmSync(path, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE verses (book_id INTEGER, chapter INTEGER, verse INTEGER, translation TEXT, text TEXT);
    CREATE TABLE tokens (id INTEGER PRIMARY KEY, book_id INTEGER, chapter INTEGER, verse INTEGER,
      word_num INTEGER, corpus TEXT, surface TEXT, lemma TEXT, src_chapter INTEGER, src_verse INTEGER, src_part TEXT);
    INSERT INTO verses VALUES (43, 1, 1, 'NASB', '😀 The living Word was there.');
    INSERT INTO tokens VALUES (1, 43, 1, 1, 1, 'GNT', 'ὁ', 'ὁ', 1, 1, NULL),
      (2, 43, 1, 1, 2, 'GNT', 'λόγος', 'λόγος', 1, 1, NULL);
  `);
  const ref = [43, 1, 1];
  const words = nas95Words('😀 The living Word was there.');
  const group = {
    id: 'group-1',
    relation: 'translation',
    source: [1, 2].map((wordNum) => ({ corpus: 'GNT', canonicalRef: ref, nativeRef: ref, nativePart: null, wordNum, upstreamIds: [] })),
    target: [0, 2].map((index) => {
      const { wordNum, start, end } = words[index];
      return { edition: 'NAS95', canonicalRef: ref, wordNum, start, end };
    }),
    provenance: { method: 'direct_review', clearBibleGroupIds: [], reviewId: 'fixture' },
  };
  const input = join(path, 'groups.jsonl');
  const manifest = join(path, 'manifest.json');
  const output = join(path, 'nas95.db');
  function writePackage(record) {
    const jsonl = JSON.stringify(record) + '\n';
    writeFileSync(input, jsonl);
    writeFileSync(manifest, JSON.stringify({
      version: 1, tokenizerVersion, releaseId: 'fixture',
      fingerprints: fingerprints(db), fileSha256: createHash('sha256').update(jsonl).digest('hex'),
    }));
  }
  writePackage(group);
  assert.equal(await importGroups(db, manifest, input, output), 1);
  const index = createAlignmentIndex(output, db);
  const chapter = index.chapter('GNT', 43, 1);
  index.close();
  assert.equal(chapter.groups['group-1'].text, 'The … Word');
  assert.deepEqual(chapter.byWord.get('1:2'), ['group-1']);

  const invalid = join(path, 'invalid.db');
  writePackage({ ...group, target: [{ ...group.target[0], start: 2 }] });
  await assert.rejects(importGroups(db, manifest, input, invalid), /Target span does not match/);
  assert.equal(existsSync(invalid), false);
  db.exec("UPDATE verses SET text = 'Changed'");
  assert.throws(() => createAlignmentIndex(output, db), /NAS95 alignment fingerprint/);
});
