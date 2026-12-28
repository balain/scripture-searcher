const { createFailureLimit, clientAddress } = require('./access-limit');
const { createHash, timingSafeEqual } = require('node:crypto');
const { mkdirSync, closeSync, openSync } = require('node:fs');
const { dirname } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const sessionTypes = new Set(['sunday-am-class', 'sunday-am-sermon', 'sunday-pm-class', 'wednesday-pm-class']);
const idPattern = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const notePath = new RegExp('^/api/session-notes(?:/(' + idPattern + ')(?:/entries/(' + idPattern + ')(/position)?)?)?$');
const entryIdPattern = new RegExp('^' + idPattern + '$');
const digest = (value) => createHash('sha256').update(value).digest();

function send(req, res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }).end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
}

async function readBody(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      return;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

function sessionData(input) {
  const { date, type, title, teacher } = input;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !sessionTypes.has(type) ||
      typeof title !== 'string' || title.length > 120 || typeof teacher !== 'string' || teacher.length > 120) return;
  const parsedDate = new Date(date);
  if (!Number.isFinite(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== date) return;
  return { date, type, title: title.trim(), teacher: teacher.trim() };
}

function entryData(input, verseCounts) {
  const { source, text, highlight, references } = input;
  if (!['teacher', 'personal'].includes(source) || typeof text !== 'string' || text.length > 8000 ||
      typeof highlight !== 'boolean' || !Array.isArray(references) || references.length > 20 ||
      (!references.length && (highlight || !text.trim()))) return;
  const validReference = ({ bookId, label, spans }) => {
    const counts = verseCounts[bookId - 1];
    return Number.isInteger(bookId) && counts &&
      typeof label === 'string' && label.length > 0 && label.length <= 300 &&
      Array.isArray(spans) && spans.length > 0 && spans.length <= 40 &&
      spans.every((span) => {
        if (!span) return false;
        const { startChapter, start, endChapter, end } = span;
        return Number.isInteger(startChapter) && Number.isInteger(endChapter) &&
          startChapter >= 1 && endChapter >= startChapter && endChapter <= counts.length &&
          Number.isInteger(start) && start >= 1 && start <= counts[startChapter - 1] &&
          (end === null || (Number.isInteger(end) && end >= (endChapter === startChapter ? start : 1) &&
            end <= counts[endChapter - 1]));
      });
  };
  if (!references.every((reference) => reference && validReference(reference))) return;
  return {
    source, text: text.trim(), highlight,
    references: references.map(({ bookId, label, spans }) => ({
      bookId, label, spans: spans.map(({ startChapter, start, endChapter, end }) => ({ startChapter, start, endChapter, end })),
    })),
  };
}

// A highlight, bookmark or note on one verse, or a tombstone for a verse that has none now.
// The newest `updated` wins, so deletions reach other devices too.
const highlightColors = new Set(['yellow', 'green', 'blue', 'pink']);

function annotationData(input, verseCounts) {
  const { ref, updated, deleted, label, highlight, bookmarked, note } = input ?? {};
  const [, book, chapter, verse] = (typeof ref === 'string' && /^(\d{1,2}):(\d{1,3}):(\d{1,3})$/.exec(ref)) || [];
  const count = verseCounts[book - 1]?.[chapter - 1];
  if (!count || Number(verse) < 1 || Number(verse) > count || !Number.isSafeInteger(updated) || updated < 0) return;
  if (deleted === true) return { ref, updated, deleted: true };
  if (typeof label !== 'string' || !label || label.length > 300 ||
      (highlight !== undefined && !highlightColors.has(highlight)) ||
      (bookmarked !== undefined && !(Number.isSafeInteger(bookmarked) && bookmarked > 0)) ||
      (note !== undefined && (typeof note !== 'string' || !note.trim() || note.length > 500)) ||
      (highlight === undefined && bookmarked === undefined && note === undefined)) return;
  return { ref, updated, label, ...(highlight && { highlight }), ...(bookmarked && { bookmarked }), ...(note && { note: note.trim() }) };
}

function decode(row) {
  return { id: row.id, revision: row.revision, ...JSON.parse(row.data) };
}

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const minimumKeyLength = 32;

function createSessionNotes({
  path, key, verseCounts, trustProxy = false,
  failureLimit = 10, failureWindowMs = 10 * 60 * 1000, now = Date.now, warn = console.warn,
}) {
  if (!key) {
    return (req, res) => send(req, res, 503, { error: 'Session Notes is not configured on this server.' });
  }
  if (key.length < minimumKeyLength) {
    warn(`SESSION_NOTES_KEY is ${key.length} characters long. Use at least ${minimumKeyLength}, ` +
      'for example from `openssl rand -hex 24`, so the key cannot be guessed.');
  }
  const failures = createFailureLimit({ limit: failureLimit, windowMs: failureWindowMs, now });
  const expectedKey = digest('Bearer ' + key);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 1500;
    CREATE TABLE IF NOT EXISTS note_sessions (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS note_entries (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES note_sessions(id),
      revision INTEGER NOT NULL DEFAULT 1,
      data TEXT NOT NULL,
      position INTEGER
    );
    CREATE INDEX IF NOT EXISTS note_entries_session ON note_entries(session_id);
    CREATE TABLE IF NOT EXISTS annotations (
      ref TEXT PRIMARY KEY,
      updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `);
  transaction(db, () => {
    if (!db.prepare('PRAGMA table_info(note_entries)').all().some(({ name }) => name === 'position')) {
      db.exec('ALTER TABLE note_entries ADD COLUMN position INTEGER; UPDATE note_entries SET position = rowid;');
    }
  });
  const list = db.prepare(`
    SELECT s.id, s.revision, s.data, e.id AS entry_id, e.revision AS entry_revision, e.data AS entry_data
    FROM note_sessions s LEFT JOIN note_entries e ON e.session_id = s.id AND e.position IS NOT NULL
    ORDER BY s.date DESC, s.rowid DESC, e.position
  `);
  const listAnnotations = db.prepare('SELECT data FROM annotations ORDER BY ref');
  const putAnnotation = db.prepare(`
    INSERT INTO annotations (ref, updated, data) VALUES (?, ?, ?)
    ON CONFLICT (ref) DO UPDATE SET updated = excluded.updated, data = excluded.data
    WHERE excluded.updated > annotations.updated
  `);
  const getSession = db.prepare('SELECT id, revision, data FROM note_sessions WHERE id = ?');
  const getEntry = db.prepare('SELECT id, revision, data FROM note_entries WHERE session_id = ? AND id = ? AND position IS NOT NULL');
  const sessionEntries = db.prepare(`
    SELECT id, revision, data, position FROM note_entries
    WHERE session_id = ? AND position IS NOT NULL ORDER BY position
  `);
  const insertSession = db.prepare('INSERT INTO note_sessions (id, date, data) VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
  const insertEntry = db.prepare(`
    INSERT INTO note_entries (id, session_id, data, position)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM note_entries WHERE session_id = ?))
    ON CONFLICT DO NOTHING
  `);
  const updateSession = db.prepare(`
    UPDATE note_sessions SET date = ?, data = ?, revision = revision + 1 WHERE id = ? AND revision = ? RETURNING revision
  `);
  const updateEntry = db.prepare(`
    UPDATE note_entries SET data = ?, revision = revision + 1
    WHERE session_id = ? AND id = ? AND revision = ? AND position IS NOT NULL RETURNING revision
  `);
  // Keep the ID so retrying a lost create response cannot recreate a deleted entry.
  const removeEntry = db.prepare(`
    UPDATE note_entries SET data = '{}', position = NULL
    WHERE session_id = ? AND id = ? AND revision = ? AND position IS NOT NULL
  `);
  const swapEntries = db.prepare(`
    UPDATE note_entries SET position = CASE id WHEN ? THEN ? ELSE ? END
    WHERE session_id = ? AND id IN (?, ?)
  `);

  function moveEntry(sessionId, entryId, adjacentId, direction) {
    return transaction(db, () => {
      const entries = sessionEntries.all(sessionId);
      const index = entries.findIndex(({ id }) => id === entryId);
      if (index === -1) return;
      const destination = index + direction;
      const adjacent = entries[destination];
      if (adjacent?.id === adjacentId) {
        const entry = entries[index];
        swapEntries.run(entryId, adjacent.position, entry.position, sessionId, entryId, adjacentId);
        entries[index] = adjacent;
        entries[destination] = entry;
      } else if (entries[index - direction]?.id !== adjacentId) {
        // A retry after a successful move sees the same neighbor on the opposite side.
        return;
      }
      return entries.map(decode);
    });
  }

  return async (req, res, pathname) => {
    const client = clientAddress(req, trustProxy);
    const retryAfter = failures.retryAfter(client);
    if (retryAfter) {
      res.setHeader('Retry-After', String(retryAfter));
      return send(req, res, 429, {
        error: `Too many wrong access keys. Try again in ${Math.ceil(retryAfter / 60)} minute${retryAfter > 60 ? 's' : ''}.`,
      });
    }
    const authorization = req.headers.authorization ?? '';
    if (!timingSafeEqual(expectedKey, digest(authorization))) {
      // The browser checks for notes with an empty key before asking for one. That isn't a guess.
      if (authorization.replace(/^Bearer\s*/i, '').trim()) failures.fail(client);
      return send(req, res, 401, { error: 'Enter the notes access key.' });
    }
    if (pathname === '/api/session-notes/annotations') {
      if (!['GET', 'HEAD', 'PUT'].includes(req.method)) {
        res.setHeader('Allow', 'GET, HEAD, PUT');
        return send(req, res, 405, { error: 'Method not allowed.' });
      }
      // PUT sends this device's changes; both methods answer with every verse's newest version.
      if (req.method === 'PUT') {
        const input = await readBody(req, 2 * 1024 * 1024);
        const records = Array.isArray(input?.records) && input.records.length <= 10000 &&
          input.records.map((record) => annotationData(record, verseCounts));
        if (!records || !records.every(Boolean)) return send(req, res, 400, { error: 'Invalid highlights, bookmarks or notes.' });
        transaction(db, () => {
          for (const record of records) putAnnotation.run(record.ref, record.updated, JSON.stringify(record));
        });
      }
      return send(req, res, 200, { records: listAnnotations.all().map(({ data }) => JSON.parse(data)) });
    }
    const match = notePath.exec(pathname);
    if (!match) return send(req, res, 404, { error: 'Notes route not found.' });
    const [, sessionId, entryId, positionPath] = match;
    const allowed = !sessionId ? ['GET', 'HEAD'] : entryId && !positionPath ? ['PUT', 'DELETE'] : ['PUT'];
    if (!allowed.includes(req.method)) {
      res.setHeader('Allow', allowed.join(', '));
      return send(req, res, 405, { error: 'Method not allowed.' });
    }
    if (!sessionId) {
      const sessions = new Map();
      for (const row of list.iterate()) {
        if (!sessions.has(row.id)) sessions.set(row.id, { ...decode(row), entries: [] });
        if (row.entry_id) {
          sessions.get(row.id).entries.push(decode({ id: row.entry_id, revision: row.entry_revision, data: row.entry_data }));
        }
      }
      return send(req, res, 200, { sessions: [...sessions.values()] });
    }

    const input = await readBody(req);
    if (positionPath) {
      const { adjacentId, direction } = input ?? {};
      if (typeof adjacentId !== 'string' || !entryIdPattern.test(adjacentId) || adjacentId === entryId ||
          (direction !== -1 && direction !== 1)) {
        return send(req, res, 400, { error: 'Invalid entry move.' });
      }
      const entries = moveEntry(sessionId, entryId, adjacentId, direction);
      if (!entries) return send(req, res, 409, { error: 'The entry order changed on another device. Reopen the session and try again.' });
      return send(req, res, 200, { entries });
    }
    if (!input || !Number.isSafeInteger(input.revision) || input.revision < 0) {
      return send(req, res, 400, { error: 'Invalid notes request.' });
    }
    if (req.method === 'DELETE') {
      if (!input.revision) return send(req, res, 400, { error: 'Invalid entry revision.' });
      const removed = removeEntry.run(sessionId, entryId, input.revision);
      if (!removed.changes && getEntry.get(sessionId, entryId)) {
        return send(req, res, 409, { error: 'This entry changed on another device. Reopen the session before deleting it.' });
      }
      return send(req, res, 200, { id: entryId });
    }
    const data = entryId ? entryData(input, verseCounts) : sessionData(input);
    if (!data) return send(req, res, 400, {
      error: entryId ? 'Check the entry text and Scripture references.' : 'Check the session date and details.',
    });
    if (entryId && !getSession.get(sessionId)) return send(req, res, 404, { error: 'Session not found.' });

    const id = entryId ?? sessionId;
    const json = JSON.stringify(data);
    let revision;
    if (input.revision === 0) {
      const result = entryId ? insertEntry.run(id, sessionId, json, sessionId) : insertSession.run(id, data.date, json);
      if (result.changes) revision = 1;
    } else {
      const updated = entryId ? updateEntry.get(json, sessionId, id, input.revision)
        : updateSession.get(data.date, json, id, input.revision);
      revision = updated?.revision;
    }
    if (revision === undefined) {
      // A retry can follow a successful save whose response never reached the browser.
      const stored = entryId ? getEntry.get(sessionId, id) : getSession.get(id);
      if (stored?.data === json) revision = stored.revision;
    }
    if (revision === undefined) {
      return send(req, res, 409, { error: 'This item changed on another device. Refresh before editing it again.' });
    }
    return send(req, res, 200, { id, revision, ...data });
  };
}

module.exports = { createSessionNotes };
