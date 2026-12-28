const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { missingGreekMessage, versesWithoutGreek } = require('./greek-omissions.js');

test('verses the Greek edition leaves out say so', () => {
  for (const [book, chapter, verse] of [[43, 8, 1], [43, 8, 11], [43, 7, 53], [45, 16, 25], [45, 16, 27], [40, 17, 21], [44, 8, 37]]) {
    assert.equal(missingGreekMessage(book, chapter, verse), 'Not in this Greek edition.');
  }
});

test('Acts 19:41 points to the verse that holds it', () => {
  assert.equal(missingGreekMessage(44, 19, 41), 'In this Greek edition, this verse is part of verse 40.');
});

test('other missing Greek still reads as a problem', () => {
  assert.equal(missingGreekMessage(47, 13, 14), undefined, '2 Corinthians 13:14 is a numbering problem, not an omission');
  assert.equal(missingGreekMessage(43, 3, 16), undefined);
  assert.equal(versesWithoutGreek.size, 31);
});

test('the iOS app shows the same notes for the same verses', () => {
  const swift = readFileSync(join(__dirname, 'ios/ScriptureReader/Sources/PassageViews.swift'), 'utf8');
  const listed = swift.match(/static let absent: Set<String> = Set\("""([\s\S]*?)"""/)[1].trim().split(/\s+/);
  assert.deepEqual(new Set(listed), versesWithoutGreek);
  assert.match(swift, /"Not in this Greek edition\."/);
  assert.match(swift, /"In this Greek edition, this verse is part of verse \\\(target\)\."/);
  assert.match(swift, /\["44:19:41": 40\]/);
});

test('the reader uses the note in place of "Text unavailable."', () => {
  const view = readFileSync(join(__dirname, 'interlinear-view.js'), 'utf8');
  assert.match(view, /text \?\? absent \?\? 'Text unavailable\.'/);
});
