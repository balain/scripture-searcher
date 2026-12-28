const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const template = readFileSync(join(__dirname, 'sw.js'), 'utf8');

// Activates a worker with these versions and returns the names of the caches it keeps.
async function activate(version, chaptersVersion, names) {
  const kept = new Set(names);
  const listeners = {};
  const source = template
    .replace("'__VERSION__'", JSON.stringify(version))
    .replace("'__CHAPTERS_VERSION__'", JSON.stringify(chaptersVersion))
    .replace('__APP_FILES__', '["/"]');
  vm.runInNewContext(source, {
    self: { addEventListener: (type, listener) => { listeners[type] = listener; }, clients: { claim() {} } },
    caches: { keys: async () => [...kept], delete: async (name) => kept.delete(name) },
  });
  let done;
  listeners.activate({ waitUntil: (promise) => { done = promise; } });
  await done;
  return [...kept];
}

test('activating a worker keeps chapters saved under the same chapter version and clears others', async () => {
  const saved = ['app-1', 'chapters-a'];
  assert.deepEqual(await activate('2', 'a', saved), ['chapters-a']);
  assert.deepEqual(await activate('2', 'b', saved), []);
});
