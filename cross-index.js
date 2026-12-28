const { createHash } = require('node:crypto');
const { createReadStream, existsSync } = require('node:fs');
const { stat } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const indexVersion = 1;
const defaultIndexPath = (source) => source + '.cross-search';
const verseKey = (bookId, chapter, verse) => (bookId << 16) | (chapter << 8) | verse;

function readVerseKey(key) {
  return { bookId: key >>> 16, chapter: (key >>> 8) & 255, verse: key & 255 };
}

// The server checks the whole database in the background after startup. Hashing is synchronous
// per chunk, so small chunks keep each pause of the event loop short (about a millisecond for
// 512 KiB) and keep memory low, while other requests run between them.
const hashChunkSize = 512 * 1024;

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { highWaterMark: hashChunkSize })) hash.update(chunk);
  return hash.digest('hex');
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

async function attachCrossIndex(db, source, sourceStat, indexPath) {
  if (!existsSync(indexPath)) throw new Error('Cross-language search index is unavailable.');
  const indexUrl = pathToFileURL(indexPath);
  indexUrl.searchParams.set('mode', 'ro');
  db.prepare('ATTACH DATABASE ? AS cross_search').run(indexUrl.href);
  try {
    const { version, source_hash: expected } = db.prepare('SELECT version, source_hash FROM cross_search.build').get() ?? {};
    if (version !== indexVersion || !expected || existsSync(source + '-wal') ||
        !sameFile(sourceStat, await stat(source)) || await hashFile(source) !== expected ||
        !sameFile(sourceStat, await stat(source)) || existsSync(source + '-wal')) {
      throw new Error('The cross-language search index does not match the Bible database.');
    }
  } catch (error) {
    db.exec('DETACH DATABASE cross_search');
    throw error;
  }
}

module.exports = { attachCrossIndex, defaultIndexPath, hashChunkSize, hashFile, indexVersion, readVerseKey, verseKey };
