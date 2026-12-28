const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { findBrowserModules } = require('./browser-modules');

// The browser modules can't run under node --test, so check statically that every name a module
// imports is one that module exports. A wrong or stale import breaks the whole page.
const modules = findBrowserModules(__dirname);
const source = (file) => readFileSync(join(__dirname, file), 'utf8');
const names = (list) => list.split(',').map((name) => name.trim().split(/\s+as\s+/)[0]).filter(Boolean);

function exportsOf(file) {
  const text = source(file);
  const exported = new Set();
  for (const [, list] of text.matchAll(/^export \{([^}]*)\}/gm)) names(list).forEach((name) => exported.add(name));
  for (const [, name] of text.matchAll(/^export (?:async )?(?:function\*?|const|let|class) (\w+)/gm)) exported.add(name);
  return exported;
}

test('every name a browser module imports is exported by that module', () => {
  for (const file of modules) {
    for (const [, list, from] of source(file).matchAll(/^import \{([^}]*)\} from '\.\/([\w.-]+\.js)';/gm)) {
      const exported = exportsOf(from);
      for (const name of names(list)) assert.ok(exported.has(name), file + ' imports ' + name + ' from ' + from + ', which does not export it');
    }
  }
});

test('the shared page helpers need nothing from app.js', () => {
  assert.doesNotMatch(source('page-helpers.js'), /from '\.\/app\.js'/);
  assert.doesNotMatch(source('offline.js'), /from '\.\/app\.js'/);
  for (const name of ['element', 'plural', 'verseLabel']) assert.ok(!exportsOf('app.js').has(name), 'app.js still exports ' + name);
});
