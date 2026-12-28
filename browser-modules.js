const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// The page loads app.js as a module, and each browser module imports its neighbors by relative
// path. Following those imports gives the server the exact set of modules to serve, so a new
// module needs no change to server.js. Only plain file names in this folder are followed, so
// nothing outside it, and nothing the page doesn't import, can be served.
const importPattern = /\b(?:from|import)\s*\(?\s*['"]\.\/([\w-]+(?:\.[\w-]+)*\.js)['"]/g;

function findBrowserModules(directory, entry = 'app.js', read = (file) => readFileSync(join(directory, file), 'utf8')) {
  const modules = [];
  const visit = (file) => {
    if (modules.includes(file)) return;
    if (/\.test\.js$/.test(file)) throw Error(file + ' is a test and must not be served');
    const source = read(file);
    // Server code is CommonJS. A browser module that imports it would publish it.
    if (/\bmodule\.exports\b|\brequire\(/.test(source)) throw Error(file + ' is server code and must not be served');
    modules.push(file);
    for (const [, imported] of source.matchAll(importPattern)) visit(imported);
  };
  visit(entry);
  return modules;
}

module.exports = { findBrowserModules };
