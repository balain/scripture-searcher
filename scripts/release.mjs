import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const read = path => readFileSync(path, 'utf8');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function nextVersion(current, bump) {
  if (!stable.test(current)) throw Error('Expected a stable version');
  if (bump === '1.0.0' && current === bump) return current;
  const index = ['major', 'minor', 'patch'].indexOf(bump);
  if (index < 0) throw Error('Use npm run release -- patch|minor|major');
  return current.split('.').map((n, i) => i < index ? n : i === index ? Number(n) + 1 : 0).join('.');
}

export function prepare(log, version, date) {
  const marker = '## [Unreleased]';
  const [intro, pending, ...extra] = log.split(marker);
  if (!pending || extra.length || log.includes('## [' + version + ']')) throw Error('Check changelog headings');
  const notes = pending.split(/^## /m)[0].trim();
  if (!/^- \S/m.test(notes)) throw Error('Add release notes under Unreleased first');
  return intro + marker + '\n\n## [' + version + '] - ' + date + pending.trimEnd() + '\n';
}

function release(mode) {
  const pkg = JSON.parse(read('package.json'));
  const log = read('CHANGELOG.md');
  const yaml = 'ios/project.yml';
  const project = 'ios/ScriptureReader.xcodeproj/project.pbxproj';
  const old = pkg.version;
  const y = 'MARKETING_VERSION: "' + old + '"';
  const x = 'MARKETING_VERSION = ' + old + ';';
  if (!read(yaml).includes(y) || !read(project).includes(x)) throw Error('iOS version mismatch');
  if (mode === '--notes') {
    const heading = log.split(/^## /m)[2] || '';
    if (!stable.test(old) || process.argv[3] !== 'v' + old || !heading.startsWith('[' + old + '] - ')) {
      throw Error('Tag, version and latest changelog heading must match');
    }
    const body = heading.slice(heading.indexOf('\n')).trim();
    if (!/^- \S/m.test(body)) throw Error('No release notes');
    console.log(body);
    return;
  }
  const version = nextVersion(old, mode);
  const tag = 'v' + version;
  const updated = prepare(log, version, new Date().toISOString().slice(0, 10));
  if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain')) throw Error('Use a clean main checkout');
  git('fetch', '--tags', 'gh', 'main');
  if (git('rev-parse', 'HEAD') !== git('rev-parse', 'FETCH_HEAD')) throw Error('Sync main with gh first');
  if (git('tag', '--list', tag)) throw Error('Tag already exists');
  const files = [yaml, project, 'package.json', 'CHANGELOG.md'];
  const originals = files.map(read);
  try {
    writeFileSync(yaml, originals[0].replace(y, y.replace(old, version)));
    writeFileSync(project, originals[1].replaceAll(x, x.replace(old, version)));
    writeFileSync('package.json', JSON.stringify({ ...pkg, version }, null, 2) + '\n');
    writeFileSync('CHANGELOG.md', updated);
    execFileSync('npm', ['test'], { stdio: 'inherit' });
  } catch (error) {
    files.forEach((file, i) => writeFileSync(file, originals[i]));
    throw error;
  }
  git('commit', '-m', 'chore: release ' + tag, '--', ...files);
  git('tag', '-a', tag, '-m', 'Scripture Reader ' + tag);
  git('push', '--atomic', 'gh', 'main', 'refs/tags/' + tag);
  console.log('Pushed ' + tag + '. Follow the Release workflow on GitHub.');
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) release(process.argv[2]);
