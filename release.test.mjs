import test from 'node:test';
import assert from 'node:assert/strict';
import { nextVersion, prepare } from './scripts/release.mjs';

test('stable release bumps reset subordinate versions', () => {
  assert.equal(nextVersion('1.0.0', '1.0.0'), '1.0.0');
  assert.deepEqual(['patch', 'minor', 'major'].map(b => nextVersion('1.2.9', b)), ['1.2.10', '1.3.0', '2.0.0']);
  assert.throws(() => nextVersion('1.2.3', 'beta'));
});

test('release preserves previous notes and leaves Unreleased empty', () => {
  const old = '## [1.0.0] - 2026-01-01\n\n- First release.\n';
  const log = '## [Unreleased]\n\n### Fixed\n\n- Fixed lookup.\n\n' + old;
  const result = prepare(log, '1.0.1', '2026-01-02');
  assert.equal(result, log.replace('[Unreleased]', '[Unreleased]\n\n## [1.0.1] - 2026-01-02'));
  assert.throws(() => prepare(result, '1.0.2', '2026-01-03'));
  assert.throws(() => prepare(log, '1.0.0', '2026-01-03'));
});
