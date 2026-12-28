const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { findBrowserModules } = require('./browser-modules');

const modules = findBrowserModules(__dirname);

test('every module the page imports is served, starting with app.js', () => {
  assert.equal(modules[0], 'app.js');
  for (const file of ['session-notes.js', 'reference-parser.js', 'picker.js', 'offline.js']) {
    assert.ok(modules.includes(file), file + ' is missing');
  }
  for (const file of modules) {
    for (const [, imported] of readFileSync(join(__dirname, file), 'utf8').matchAll(/from '\.\/([\w-]+\.js)'/g)) {
      assert.ok(modules.includes(imported), imported + ', imported by ' + file + ', is missing');
    }
  }
});

test('server code, tests, data and other private files are never served', () => {
  const serverFiles = readdirSync(__dirname).filter((file) => file.endsWith('.js') &&
    /\bmodule\.exports\b|\brequire\(/.test(readFileSync(join(__dirname, file), 'utf8')));
  assert.ok(serverFiles.includes('server.js'));
  for (const file of [...serverFiles, 'package.json', 'translations.json', 'reference-cases.json']) {
    assert.ok(!modules.includes(file), file + ' would be served');
  }
  assert.ok(modules.every((file) => /^[\w-]+\.js$/.test(file)));
});

test('imports outside the folder, of tests or of server code are refused', () => {
  const files = {
    'app.js': "import { a } from './a.js';\nimport '../secret.js';\nimport x from './data/bcv.js';",
    'a.js': 'export const a = 1;',
  };
  const read = (file) => files[file];
  assert.deepEqual(findBrowserModules('', 'app.js', read), ['app.js', 'a.js']);
  files['a.js'] = "import './a.test.js';";
  assert.throws(() => findBrowserModules('', 'app.js', read), /test/);
  files['a.js'] = "import './server.js';";
  files['server.js'] = "const db = require('node:sqlite');";
  assert.throws(() => findBrowserModules('', 'app.js', read), /server code/);
});

test('the server builds its module list from the imports', () => {
  const server = readFileSync(join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /findBrowserModules\(__dirname\)/);
  assert.doesNotMatch(server, /\['\/picker\.js'/);
});
