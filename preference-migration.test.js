const assert = require('node:assert/strict');
const test = require('node:test');
const { migratePreferences, preferenceVersion } = require('./preference-migration.js');

test('the old 12 px default gives way to the new default', () => {
  const migrated = migratePreferences({ verseSize: '12', theme: 'dark' });
  assert.equal(migrated.verseSize, undefined);
  assert.equal(migrated.theme, 'dark');
  assert.equal(migrated.preferenceVersion, preferenceVersion);
});

test('a size the reader chose stays', () => {
  assert.equal(migratePreferences({ verseSize: '20' }).verseSize, '20');
  assert.equal(migratePreferences({ verseSize: '12', preferenceVersion: 2 }).verseSize, '12');
  assert.deepEqual(migratePreferences({}), { preferenceVersion });
});

test('the page defaults to an 18 px passage size', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const html = readFileSync(join(__dirname, 'index.html'), 'utf8');
  const css = readFileSync(join(__dirname, 'styles.css'), 'utf8');
  assert.match(html, /id="verse-size" name="verseSize" min="10" max="48" value="18"/);
  assert.match(html, /<output for="verse-size" id="size-value">18 px<\/output>/);
  assert.match(css, /--verse-size: 18px;/);
});
