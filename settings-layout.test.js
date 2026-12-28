const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const html = readFileSync(join(__dirname, 'index.html'), 'utf8');
const dialog = html.slice(html.indexOf('<dialog id="settings-dialog"'), html.indexOf('</dialog>', html.indexOf('<dialog id="settings-dialog"')));
const section = (heading) => {
  const start = dialog.indexOf('<section class="settings-group" aria-labelledby="settings-' + heading + '-heading">');
  assert.ok(start >= 0, heading + ' section is missing');
  return dialog.slice(start, dialog.indexOf('</section>', start));
};

const groups = {
  reading: ['translation-settings', 'highlight-differences', 'name="theme"', 'verse-size', 'verse-spacing', 'english-font', 'hebrew-font', 'greek-font', 'font-preview'],
  lookup: ['sermon-mode', 'name="selectionMode"', 'picker-bubble-size', 'copy-without-numbers', 'copy-original', 'history-on-start'],
  data: ['manage-list', 'clear-history', 'offline-reading', 'offline-clear', 'clear-annotations'],
};

test('each Settings option appears in one group', () => {
  const sections = Object.fromEntries(Object.keys(groups).map((name) => [name, section(name)]));
  for (const [name, markers] of Object.entries(groups)) {
    for (const marker of markers) {
      const found = Object.keys(sections).filter((other) => sections[other].includes(marker));
      assert.deepEqual(found, [name], marker + ' belongs to ' + name);
    }
  }
  const afterData = dialog.slice(dialog.lastIndexOf('</section>'));
  assert.match(afterData, /<summary>Reading plan<\/summary>[\s\S]*<summary>Credits<\/summary>/);
});

test('group headings label their sections, in order', () => {
  const headings = [...dialog.matchAll(/<h3 id="settings-(\w+)-heading">(\w+)<\/h3>/g)].map(([, id, text]) => [id, text]);
  assert.deepEqual(headings, [['reading', 'Reading'], ['lookup', 'Lookup'], ['data', 'Data']]);
});

test('saved preferences keep their names and stay in a preferences group', () => {
  const names = ['highlightDifferences', 'theme', 'verseSize', 'verseSpacing', 'englishFont', 'hebrewFont', 'greekFont',
    'sermonMode', 'selectionMode', 'pickerBubbleSize', 'copyWithoutNumbers', 'copyOriginal', 'historyOnStart'];
  const preferenceHtml = [...dialog.matchAll(/<div (?:id="preferences" )?data-preferences>([\s\S]*?)<\/section>/g)].map(([, body]) => body).join('');
  for (const name of names) assert.match(preferenceHtml, new RegExp('name="' + name + '"'), name);
  assert.doesNotMatch(section('reading').slice(0, section('reading').indexOf('data-preferences')), /name="/,
    'translation checkboxes are not saved preferences');
});

test('the text preview sits beside the size and font controls', () => {
  const text = dialog.slice(dialog.indexOf('<div class="text-settings">'));
  const controls = text.indexOf('<div class="text-controls">');
  const preview = text.indexOf('<div class="font-preview"');
  assert.ok(controls >= 0 && preview > controls);
  for (const id of ['verse-size', 'verse-spacing', 'english-font', 'greek-font']) {
    const at = text.indexOf('id="' + id + '"');
    assert.ok(at > controls && at < preview, id + ' is with the preview');
  }
});
