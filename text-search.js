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

// An unquoted word may end in * to match every word that starts with it, such as believ*.
const unquotedTerms = /([\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*)(\*?)/gu;
const minimumPrefix = 3;

// Common English endings, including the KJV's -eth and -est, so love also finds loves, loved,
// loving, loveth and lovest. Forms that no translation uses simply match nothing. Short words get
// fewer endings, because the, see and for would otherwise find thing, seed and forest.
function relatedForms(word) {
  const base = word.toLowerCase();
  if (base.length < 3 || !/^\p{L}+$/u.test(base)) return [base];
  const long = base.length >= 4;
  const forms = new Set([base, base + (/(?:[sxz]|[cs]h)$/.test(base) ? 'es' : 's')]);
  const add = (...items) => items.forEach((item) => forms.add(item));
  if (base.endsWith('ie')) {
    add(base + 'd', base.slice(0, -2) + 'ying', base + 'th');
  } else if (base.endsWith('e')) {
    if (long) add(base + 'd', base.slice(0, -1) + 'ing', base + 'th', base + 'st');
  } else if (/[^aeiou]y$/.test(base)) {
    const stem = base.slice(0, -1);
    add(stem + 'ies', stem + 'ied', base + 'ing', stem + 'ieth', stem + 'iest');
  } else {
    add(base + 'ed', base + 'ing');
    if (long) add(base + 'eth', base + 'est');
    if (/^[^aeiou]*[aeiou][bdglmnprt]$/.test(base)) add(base + base.at(-1) + 'ed', base + base.at(-1) + 'ing');
  }
  return [...forms];
}

// Groups are arrays of words that must appear together in order, { prefix } for a trailing *,
// and { anyOf } for a word's related forms.
function parseQuery(query, { related = false } = {}) {
  if (query.length > maxQueryLength) return { error: 'Enter up to 300 characters.' };

  const parts = query.replace(/[“”]/g, '"').split('"');
  if (parts.length % 2 === 0) return { error: 'Close the phrase with a double quote.' };

  let wordCount = 0;
  const groups = [];
  for (const [index, part] of parts.entries()) {
    const tokens = splitEnglishWords(part);
    wordCount += tokens.length;
    if (index % 2 === 1) {
      if (!tokens.length) return { error: 'Enter at least one word inside the quotes.' };
      groups.push(tokens);
      continue;
    }
    for (const [, term, star] of part.matchAll(unquotedTerms)) {
      const termWords = splitEnglishWords(term);
      if (star) {
        if (termWords.at(-1).length < minimumPrefix) return { error: 'Enter at least three letters before *.' };
        groups.push({ prefix: termWords });
      } else if (related && termWords.length === 1) {
        groups.push({ anyOf: relatedForms(termWords[0]) });
      } else {
        groups.push(termWords);
      }
    }
  }
  if (!wordCount) return { error: 'Enter a word or phrase to search for.' };
  if (wordCount > maxWords) return { error: 'Enter up to 32 words.' };
  return { groups };
}

const quote = (words) => '"' + words.join(' ') + '"';
const groupExpression = (group) => Array.isArray(group) ? quote(group)
  : group.prefix ? quote(group.prefix) + '*'
  : '(' + group.anyOf.map((word) => quote([word])).join(' OR ') + ')';
const matchExpression = (groups) => groups.map(groupExpression).join(' AND ');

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

    const forms = params.get('forms') ?? 'exact';
    if (forms !== 'exact' && forms !== 'related') return { error: 'Choose exact or related word forms.' };
    const { groups, error } = parseQuery(params.get('q') ?? '', { related: forms === 'related' });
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
    return { edition, forms, page, pageSize, total: hits.length, matches };
  };
}

module.exports = { createTextSearch, createIndexedVerseSearch, groupEnglishWords, relatedForms, splitEnglishWords };
