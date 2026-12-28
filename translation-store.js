const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { books } = require('./reference-parser.js');

const normalize = (name) => name.toLowerCase().replace(/[.\s]/g, '');
const ids = new Map(books.flatMap(([code, name, , aliases], i) =>
  [code, name, ...aliases.split(' ')].map((value) => [normalize(value), i + 1])));

function columns(line, separator) {
  if (separator === '\t') return line.split(separator).map((field) => field.trim());
  const fields = [];
  let value = '', quoted = false, closed = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (line[i + 1] === '"') { value += c; i++; }
      else { quoted = false; closed = true; }
    } else if (c === separator) {
      fields.push(value.trim());
      value = '';
      closed = false;
    } else if (c === '"' && !value.trim() && !closed) {
      quoted = true;
      value = '';
    } else if ((closed && c.trim()) || c === '"') {
      throw Error('Invalid quoting');
    } else value += c;
  }
  if (quoted) throw Error('Unclosed quote');
  return [...fields, value.trim()];
}

function prepare(source, format, counts) {
  const rows = [], errors = [], seen = new Set(), gaps = [];
  let invalid = 0;
  const separator = { csv: ',', tsv: '\t', text: '' }[format];
  if (typeof separator !== 'string' || typeof source !== 'string') throw Error('Choose a source format.');
  let first = true;
  for (const [i, raw] of source.split(/\r\n?|\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const fields = separator ? columns(line, separator) :
        line.match(/^(.+?)\s+(\d+):(\d+)\s+(.+)$/u)?.slice(1);
      if (first && /^book(_id)?,chapter,verse,text$/i.test(fields?.join(','))) continue;
      if (fields?.length !== 4) throw Error('Expected book, chapter, verse and text');
      const [name, ch, v, value] = fields;
      const book = /^\d+$/.test(name) ? Number(name) : ids.get(normalize(name));
      const chapter = Number(ch), verse = Number(v);
      if (!/^\d+$/.test(ch) || !/^\d+$/.test(v) || verse < 1 ||
          !(verse <= counts[book - 1]?.[chapter - 1])) throw Error('Unknown reference');
      const text = value.normalize('NFC').replace(/[ \t]+/g, ' ');
      if (!text || /[\x00-\x1f\ufffd]/u.test(text)) throw Error('Empty or damaged text');
      const key = [book, chapter, verse].join('.');
      if (seen.has(key)) throw Error('Duplicate verse');
      seen.add(key);
      rows.push([book, chapter, verse, text]);
    } catch (error) {
      if (++invalid <= 30) errors.push('Line ' + (i + 1) + ' • ' + error.message);
    } finally { first = false; }
  }
  if (!rows.length && !invalid) throw Error('Enter verse text.');
  let missing = 0;
  counts.forEach((chapters, b) => chapters.forEach((last, c) => {
    let start;
    for (let v = 1; v <= last + 1; v++) {
      if (v <= last && !seen.has([b + 1, c + 1, v].join('.'))) {
        missing++;
        start ??= v;
      } else if (start) {
        gaps.push(books[b][0] + ' ' + (c + 1) + ':' + start + (v > start + 1 ? '–' + (v - 1) : ''));
        start = undefined;
      }
    }
  }));
  rows.sort(([a,b,c], [x,y,z]) => a-x || b-y || c-z);
  return { rows, report: { invalid, errors, missing, gaps, count: rows.length, sample: rows.slice(0, 3) } };
}

function openStore(path, base, counts, reserved) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS editions(id TEXT PRIMARY KEY, metadata TEXT NOT NULL, revision TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS verses(translation TEXT REFERENCES editions(id) ON DELETE CASCADE,
      book_id INTEGER, chapter INTEGER, verse INTEGER, text TEXT NOT NULL,
      PRIMARY KEY(translation,book_id,chapter,verse));
    CREATE VIRTUAL TABLE IF NOT EXISTS verses_fts USING fts5(text, content='verses', tokenize='unicode61 remove_diacritics 2');
  `);
  const list = () => db.prepare('SELECT * FROM editions ORDER BY rowid').all()
    .map(({ metadata, revision }) => ({ ...JSON.parse(metadata), revision }));
  for (const { id } of list()) {
    if (reserved.has(id)) throw Error('Imported translation conflicts with the Bible database: ' + id);
  }
  function check(connection) {
    const result = connection.prepare('PRAGMA integrity_check').get();
    if (result.integrity_check !== 'ok' || connection.prepare('PRAGMA foreign_key_check').get()) {
      throw Error('Database integrity check failed.');
    }
  }
  function verify() {
    check(db);
    db.exec("INSERT INTO verses_fts(verses_fts, rank) VALUES('integrity-check', 1)");
    for (const row of db.prepare('SELECT book_id,chapter,verse FROM verses').iterate()) {
      if (!(row.verse > 0 && row.verse <= counts[row.book_id - 1]?.[row.chapter - 1])) {
        throw Error('Imported verse outside the current Bible coverage.');
      }
    }
    for (const { id } of list()) {
      if (!db.prepare('SELECT 1 FROM verses WHERE translation=?').get(id)) throw Error('Empty translation ' + id);
    }
  }
  function run({ action, id, revision, source, format, acceptGaps, ...details }) {
    if (action === 'list') return { editions: list() };
    if (action === 'validate') {
      check(base);
      verify();
      return { message: 'Bible and translation database checks passed. Imported search index verified.' };
    }
    if (!/^[A-Z][A-Z0-9]{0,15}$/.test(id) || typeof id !== 'string' || reserved.has(id)) {
      throw Error('Use a unique ID of 1–16 uppercase letters or digits starting with a letter.');
    }
    const current = list().find((item) => item.id === id);
    if (current?.revision !== revision) throw Error('Edition changed or ID already exists. Reload the list.');
    const metadata = { id };
    if (action !== 'remove') {
      for (const key of ['name', 'edition', 'credit', 'url']) {
        const value = details[key]?.trim();
        if (!value && key === 'edition') continue;
        if (!value || value.length > 2000) throw Error('Check ' + key);
        metadata[key] = value;
      }
      if (!['http:', 'https:'].includes(new URL(metadata.url).protocol)) throw Error('Use an HTTP or HTTPS link.');
    }
    const parsed = ['preview', 'import'].includes(action) ? prepare(source, format, counts) : null;
    if (action === 'preview') return parsed.report;
    if (action === 'import') {
      if (parsed.report.invalid || (parsed.report.missing && !acceptGaps)) throw Error('Resolve errors and review gaps first.');
    } else if (!current || !['edit', 'remove'].includes(action)) throw Error('Unknown operation.');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (action === 'remove') db.prepare('DELETE FROM editions WHERE id=?').run(id);
      else db.prepare('INSERT INTO editions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata, revision=excluded.revision')
        .run(id, JSON.stringify(metadata), randomUUID());
      if (parsed) {
        db.prepare('DELETE FROM verses WHERE translation=?').run(id);
        const insert = db.prepare('INSERT INTO verses VALUES(?,?,?,?,?)');
        for (const row of parsed.rows) insert.run(id, ...row);
        let i = 0;
        for (const row of db.prepare('SELECT book_id,chapter,verse,text FROM verses WHERE translation=? ORDER BY book_id,chapter,verse').iterate(id)) {
          if (Object.values(row).some((value, j) => value !== parsed.rows[i][j])) throw Error('Verse verification failed.');
          i++;
        }
        if (i !== parsed.rows.length) throw Error('Verse count mismatch.');
      }
      if (action !== 'edit') db.exec("INSERT INTO verses_fts(verses_fts) VALUES('rebuild')");
      verify();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return { changed: true, message: id + (parsed ? ' • ' + parsed.rows.length + ' verses verified and indexed.' :
      action === 'remove' ? ' removed.' : ' details updated.') };
  }
  return { db, list, run };
}

module.exports = { openStore, prepare };
