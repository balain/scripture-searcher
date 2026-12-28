const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { databaseVersion, upgradeDatabase } = require('./reader-database.js');

function fakeDatabase(stores) {
  const names = new Set(stores);
  const calls = [];
  return {
    calls,
    names,
    objectStoreNames: { contains: (name) => names.has(name) },
    createObjectStore(name) {
      calls.push('create ' + name);
      names.add(name);
      return { createIndex: (index) => calls.push('index ' + index) };
    },
    deleteObjectStore(name) {
      calls.push('delete ' + name);
      names.delete(name);
    },
  };
}

test('a new browser gets history and annotations, and no passage store', () => {
  const database = fakeDatabase([]);
  upgradeDatabase(database, 0);
  assert.deepEqual([...database.names].sort(), ['annotations', 'history']);
  assert.deepEqual(database.calls, ['create history', 'index requested', 'create annotations']);
});

test('upgrading drops the passage copy and keeps history, highlights, bookmarks and notes', () => {
  for (const [oldVersion, stores] of [[5, ['history', 'passages', 'annotations']], [4, ['history', 'passages']], [3, ['history', 'passages']]]) {
    const database = fakeDatabase(stores);
    upgradeDatabase(database, oldVersion);
    assert.deepEqual([...database.names].sort(), ['annotations', 'history'], 'from version ' + oldVersion);
    assert.ok(!database.calls.some((call) => call.startsWith('delete ') && call !== 'delete passages'));
  }
  assert.equal(databaseVersion, 6);
});

test('passage text has one cache and one place to clear it', () => {
  const app = readFileSync(join(__dirname, 'app.js'), 'utf8');
  const html = readFileSync(join(__dirname, 'index.html'), 'utf8');
  assert.doesNotMatch(app, /objectStore\('passages'\)|write\('passages'/);
  assert.doesNotMatch(html, /id="clear-all"|id="clear-selected"/);
  assert.match(html, /id="offline-clear">Clear saved chapters</);
  assert.doesNotMatch(app, /'Cached'|'Uncached'/);
});
