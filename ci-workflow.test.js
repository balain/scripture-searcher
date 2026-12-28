const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

// docs/app-spec.md promises that GitHub Actions runs the tests, so keep the workflow honest.
const workflow = readFileSync(join(__dirname, '.github/workflows/test.yml'), 'utf8');

test('the test workflow runs on pushes to main and on pull requests', () => {
  assert.match(workflow, /^on:\n  push:\n    branches: \[main\]\n  pull_request:/m);
});

test('the test workflow covers the minimum and a current Node.js', () => {
  assert.match(workflow, /node-version: \['22\.16', '24'\]/);
  assert.match(workflow, /run: npm test/);
});

test('the test workflow only reads the repository', () => {
  assert.match(workflow, /^permissions:\n  contents: read\n/m);
  assert.doesNotMatch(workflow, /write/);
});
