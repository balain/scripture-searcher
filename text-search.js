const pageSize = 25;
const maxQueryLength = 300;
const maxWords = 32;
const words = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const highlightStart = '\u0001';
const highlightEnd = '\u0002';
const splitEnglishWords = (value) => value.match(words) ?? [];
// A word with an inner apostrophe, such as God's or God’s, is one search term. The index splits
// it at the apostrophe, so search its parts as a phrase rather than as separate words.
const apostropheWords = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/gu;
const groupEnglishWords = (value) => (value.match(apostropheWords) ?? []).map(splitEnglishWords);

function parseQuery(query) {
  if (query.length > maxQueryLength) return { error: 'Enter up to 300 characters.' };

  const parts = query.replace(/[“”]/g, '"').split('"');
  if (parts.length % 2 === 0) return { error: 'Close the phrase with a double quote.' };

  let wordCount = 0;
  const groups = [];
  for (const [index, part] of parts.entries()) {
    const tokens = splitEnglishWords(part);
    wordCount += tokens.length;
    if (index % 2 === 0) {
      groups.push(...groupEnglishWords(part));
    } else if (tokens.length) {
      groups.push(tokens);
    } else {
      return { error: 'Enter at least one word inside the quotes.' };
    }
  }
  if (!wordCount) return { error: 'Enter a word or phrase to search for.' };
  if (wordCount > maxWords) return { error: 'Enter up to 32 words.' };
  return { groups };
}

const matchExpression = (groups) => groups.map((group) => '"' + group.join(' ') + '"').join(' AND ');

function readHighlights(marked) {
  let text = '';
  const highlights = [];
  for (const [index, part] of marked.split(highlightStart).entries()) {
    if (index === 0) {
      text = part;
      continue;
    }
    const end = part.indexOf(highlightEnd);
    highlights.push([text.length, text.length + end]);
    text += part.slice(0, end) + part.slice(end + 1);
  }
  return { text, highlights };
}

function createIndexedVerseSearch(db, translation) {
  // Keep coordinates in memory so common searches only read verse text for the visible page.
  const verses = new Map();
  let firstRowId = Infinity;
  let lastRowId = -Infinity;
  for (const verse of db.prepare(`
    SELECT rowid AS rowId, book_id AS bookId, chapter, verse
    FROM verses WHERE translation = ?
  `).iterate(translation)) {
    verses.set(verse.rowId, verse);
    firstRowId = Math.min(firstRowId, verse.rowId);
    lastRowId = Math.max(lastRowId, verse.rowId);
  }
  // Node binds JavaScript numbers as REAL. FTS5 requires integers for rowid constraints.
  const findMatches = db.prepare(`
    SELECT rowid FROM verses_fts
    WHERE verses_fts MATCH ? AND rowid BETWEEN CAST(? AS INTEGER) AND CAST(? AS INTEGER)
  `);
  // Each FTS5 MATCH has a fixed setup cost (about 40 ms for a common word), so highlight a
  // whole page with one query over the page's rowid range instead of one query per verse.
  const highlightMatches = db.prepare(`
    SELECT rowid AS rowId, highlight(verses_fts, 0, ?, ?) AS marked
    FROM verses_fts
    WHERE verses_fts MATCH ? AND rowid BETWEEN CAST(? AS INTEGER) AND CAST(? AS INTEGER)
  `);

  function find(groups, bookId, checkTime = () => {}) {
    const match = matchExpression(groups);
    const hits = [];
    if (verses.size) {
      let scanned = 0;
      for (const { rowid } of findMatches.iterate(match, firstRowId, lastRowId)) {
        const verse = verses.get(rowid);
        if (verse && (bookId === null || verse.bookId === bookId)) hits.push(verse);
        if (++scanned % 256 === 0) checkTime();
      }
    }
    return { match, hits };
  }
  function highlightMany(match, rowIds) {
    const wanted = new Set(rowIds);
    const highlighted = new Map();
    if (!wanted.size) return highlighted;
    const first = Math.min(...wanted);
    const last = Math.max(...wanted);
    for (const { rowId, marked } of highlightMatches.iterate(highlightStart, highlightEnd, match, first, last)) {
      if (wanted.has(rowId)) highlighted.set(rowId, readHighlights(marked));
    }
    return highlighted;
  }
  function highlight(match, rowId) {
    return highlightMany(match, [rowId]).get(rowId);
  }
  return { find, highlight, highlightMany };
}

const cachedSearchLimit = 32;

function createTextSearch(db, books, getSearch, editions = ['NASB']) {
  const searches = new Map();
  // Sorted hits for recent searches, oldest first, so paging and repeats skip the FTS scan.
  const recentHits = new Map();
  getSearch ??= (edition) => createIndexedVerseSearch(db, edition);

  return (params) => {
    const edition = params.get('edition') ?? 'NASB';
    if (!editions.includes(edition)) return { error: 'Choose a supported search edition.' };

    const book = params.get('book');
    const bookId = book === null ? null : Number(book);
    if (book !== null && (!/^\d{1,2}$/.test(book) || !books.has(bookId))) {
      return { error: 'Choose a book from the list.' };
    }
    const pageParam = params.get('page') ?? '1';
    const page = Number(pageParam);
    if (!/^[1-9]\d*$/.test(pageParam) || page > Math.floor(Number.MAX_SAFE_INTEGER / pageSize)) {
      return { error: 'Choose a valid results page.' };
    }

    const { groups, error } = parseQuery(params.get('q') ?? '');
    if (error) return { error };
    if (!searches.has(edition)) searches.set(edition, getSearch(edition));
    const search = searches.get(edition);
    const match = matchExpression(groups);
    const key = edition + '\n' + bookId + '\n' + match;
    let hits = recentHits.get(key);
    if (hits) {
      recentHits.delete(key);
    } else {
      hits = search.find(groups, bookId).hits;
      hits.sort((a, b) => a.bookId - b.bookId || a.chapter - b.chapter || a.verse - b.verse);
      if (recentHits.size === cachedSearchLimit) recentHits.delete(recentHits.keys().next().value);
    }
    recentHits.set(key, hits);
    const offset = (page - 1) * pageSize;
    const pageHits = hits.slice(offset, offset + pageSize);
    const highlighted = search.highlightMany(match, pageHits.map(({ rowId }) => rowId));
    const matches = pageHits.map(({ rowId, ...reference }) => ({ ...reference, ...highlighted.get(rowId) }));
    return { edition, page, pageSize, total: hits.length, matches };
  };
}

module.exports = { createTextSearch, createIndexedVerseSearch, groupEnglishWords, splitEnglishWords };
