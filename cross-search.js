const { readVerseKey, verseKey } = require('./cross-index');
const { parseCrossQuery, QueryError } = require('./cross-query');
const { groupEnglishWords, splitEnglishWords } = require('./text-search');

const pageSize = 25;
const timeBudget = Number(process.env.CROSS_SEARCH_TIMEOUT_MS) || 10000;
const tokenTable = 'cross_search.token_search_keys';
const columns = { surface: 'surface_key', exact: 'surface', lemma: 'lemma_key', strong: 'strong' };

class SearchTimeout extends Error {
  constructor() {
    super('Search took too long. Try a shorter query or choose one book.');
  }
}

function parseCrossRequest(params, books) {
  const book = params.get('book');
  const bookId = book === null ? null : Number(book);
  if (book !== null && (!/^\d{1,2}$/.test(book) || !books.has(bookId))) {
    return { error: 'Choose a book from the list.', field: 'book', offset: 0 };
  }
  const rawPage = params.get('page') ?? '1';
  const page = Number(rawPage);
  if (!/^[1-9]\d*$/.test(rawPage) || page > Math.floor(Number.MAX_SAFE_INTEGER / pageSize)) {
    return { error: 'Choose a valid results page.', field: 'page', offset: 0 };
  }
  try {
    return { tree: parseCrossQuery(params.get('q') ?? '', splitEnglishWords, groupEnglishWords), bookId, page };
  } catch (error) {
    if (!(error instanceof QueryError)) throw error;
    return { error: error.message, field: 'q', offset: error.offset };
  }
}

function termPredicate(term, alias) {
  if (term.field === 'exact') {
    return { sql: alias + '.surface_key = ? AND ' + alias + '.surface = ?', values: [term.key, term.value] };
  }
  return { sql: alias + '.' + columns[term.field] + ' = ?', values: [term.value] };
}

function intersect(first, second) {
  if (first.size > second.size) [first, second] = [second, first];
  return new Set([...first].filter((key) => second.has(key)));
}

function sameNative(a, b) {
  return a.native_chapter === b.native_chapter && a.native_verse === b.native_verse;
}

function matchedPositions({ terms, kind, distance }, rows, byPosition, result) {
  for (const row of rows) {
    if (row[columns[terms[0].field]] !== terms[0].value) continue;
    if (kind === 'term') {
      result.add(row.word_num);
    } else if (kind === 'phrase') {
      const found = terms.every((term, i) => {
        const other = byPosition.get(row.word_num + i);
        return other && sameNative(row, other) && other[columns[term.field]] === term.value;
      });
      if (found) terms.forEach((_, i) => result.add(row.word_num + i));
    } else {
      const start = kind === 'ordered' ? 1 : -distance;
      for (let delta = start; delta <= distance; delta++) {
        const other = byPosition.get(row.word_num + delta);
        if (delta && other && sameNative(row, other) && other[columns[terms[1].field]] === terms[1].value) {
          result.add(row.word_num);
          result.add(other.word_num);
        }
      }
    }
  }
}

function mergeRanges(ranges) {
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [start, end] of ranges) {
    const previous = merged.at(-1);
    if (previous && start < previous[1]) previous[1] = Math.max(previous[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function matchingClauses(node, key, result) {
  if (!node.hits.has(key)) return;
  if (node.edition) {
    result.push(node);
  } else {
    matchingClauses(node.left, key, result);
    if (node.op !== 'exclude') matchingClauses(node.right, key, result);
  }
}

function createCrossSearch(db, getEnglishSearch, readVerse, findWordOffsets) {
  const coverage = db.prepare('SELECT fields FROM cross_search.verse_coverage WHERE corpus = ? AND verse_key = ?');
  const verseTokens = db.prepare('SELECT word_num, native_chapter, native_verse, surface, surface_key, lemma_key, strong ' +
    'FROM ' + tokenTable + ' WHERE corpus = ? AND verse_key = ? ORDER BY word_num');
  let englishCoverage;

  function originalHits(corpus, { kind, distance, terms }, bounds, checkTime) {
    let anchor = 0;
    if (terms.length > 1) {
      let smallest = Infinity;
      terms.forEach((term, i) => {
        const { sql, values } = termPredicate(term, 'a');
        const { count } = db.prepare('SELECT count(*) AS count FROM ' + tokenTable +
          ' a WHERE a.corpus = ? AND a.verse_key BETWEEN ? AND ? AND ' + sql).get(corpus, ...bounds, ...values);
        if (count < smallest) {
          anchor = i;
          smallest = count;
        }
        checkTime();
      });
      if (smallest === 0) return new Set();
    }
    const seed = termPredicate(terms[anchor], 'a');
    const parameters = [];
    const conditions = [];
    for (const [i, term] of terms.entries()) {
      if (i === anchor) continue;
      const { sql, values } = termPredicate(term, 'b');
      let position;
      if (kind === 'phrase') {
        position = 'b.word_num = a.word_num + ?';
        parameters.push(i - anchor);
      } else if (kind === 'ordered') {
        position = 'b.word_num BETWEEN a.word_num + ? AND a.word_num + ?';
        parameters.push(...(anchor === 0 ? [1, distance] : [-distance, -1]));
      } else {
        position = 'b.word_num BETWEEN a.word_num - ? AND a.word_num + ? AND b.word_num <> a.word_num';
        parameters.push(distance, distance);
      }
      conditions.push('EXISTS (SELECT 1 FROM ' + tokenTable + ' b WHERE b.corpus = a.corpus AND b.verse_key = a.verse_key' +
        ' AND b.native_chapter = a.native_chapter AND b.native_verse = a.native_verse AND ' + position + ' AND ' + sql + ')');
      parameters.push(...values);
    }
    const hits = new Set();
    // Stream candidate positions so the deadline also applies to frequent terms with few verse hits.
    const query = db.prepare('SELECT a.verse_key, (' + (conditions.join(' AND ') || '1') + ') AS matches FROM ' + tokenTable +
      ' a WHERE a.corpus = ? AND a.verse_key BETWEEN ? AND ? AND ' + seed.sql);
    let scanned = 0;
    for (const row of query.iterate(...parameters, corpus, ...bounds, ...seed.values)) {
      if (row.matches) hits.add(row.verse_key);
      if (++scanned % 256 === 0) checkTime();
    }
    return hits;
  }

  function hasCoverage(node, key) {
    if (node.edition === 'NAS95') {
      // Read the NASB one verse at a time, so its whole text is never in memory at once.
      if (!englishCoverage) {
        englishCoverage = new Set();
        for (const row of db.prepare("SELECT book_id, chapter, verse, text FROM verses WHERE translation = 'NASB'").iterate()) {
          if (splitEnglishWords(row.text ?? '').length) englishCoverage.add(verseKey(row.book_id, row.chapter, row.verse));
        }
      }
      return englishCoverage.has(key);
    }
    const available = coverage.get(node.edition, key);
    return available && (available.fields & node.fields) === node.fields;
  }

  function evaluate(node, bookId, bounds, checkTime) {
    checkTime();
    if (node.edition === 'NAS95') {
      const { match, hits } = getEnglishSearch().find(node.groups, bookId, checkTime);
      node.expression = match;
      node.rows = new Map(hits.map((row) => [verseKey(row.bookId, row.chapter, row.verse), row.rowId]));
      node.hits = new Set(node.rows.keys());
    } else if (node.edition) {
      let combined;
      for (const pattern of node.patterns) {
        const hits = originalHits(node.edition, pattern, bounds, checkTime);
        combined = combined ? intersect(combined, hits) : hits;
        if (!combined.size) break;
      }
      node.hits = combined;
    } else {
      const left = evaluate(node.left, bookId, bounds, checkTime);
      const right = evaluate(node.right, bookId, bounds, checkTime);
      if (node.op === 'and') node.hits = intersect(left, right);
      else if (node.op === 'or') node.hits = new Set([...left, ...right]);
      else {
        node.hits = new Set();
        let scanned = 0;
        for (const key of left) {
          if (!right.has(key) && hasCoverage(node.right, key)) node.hits.add(key);
          if (++scanned % 256 === 0) checkTime();
        }
      }
    }
    return node.hits;
  }

  return ({ tree, bookId, page }) => {
    const deadline = performance.now() + timeBudget;
    const checkTime = () => {
      if (performance.now() >= deadline) throw new SearchTimeout();
    };
    const bounds = [verseKey(bookId ?? 1, 0, 0), verseKey(bookId ?? 66, 255, 255)];
    const keys = [...evaluate(tree, bookId, bounds, checkTime)].sort((a, b) => a - b);
    const offset = (page - 1) * pageSize;
    const matches = keys.slice(offset, offset + pageSize).map((key) => {
      checkTime();
      const reference = readVerseKey(key);
      const { bookId, chapter, verse } = reference;
      const clauses = [];
      matchingClauses(tree, key, clauses);
      const editions = {};
      const byEdition = Map.groupBy(clauses, (clause) => clause.edition);
      const text = readVerse(bookId, chapter, verse);
      for (const [edition, evidence] of byEdition) {
        if (edition === 'NAS95') {
          const ranges = evidence.flatMap((node) => getEnglishSearch().highlight(node.expression, node.rows.get(key)).highlights);
          editions.NAS95 = { ranges: mergeRanges(ranges) };
        } else {
          const rows = verseTokens.all(edition, key);
          const byPosition = new Map(rows.map((row) => [row.word_num, row]));
          const matched = new Set();
          for (const { patterns } of evidence) {
            for (const pattern of patterns) matchedPositions(pattern, rows, byPosition, matched);
          }
          const positions = [...matched].sort((a, b) => a - b);
          const displayText = (edition === 'LXX' ? text.lxx : text.original) ?? '';
          editions[edition] = { positions, offsets: findWordOffsets(edition, bookId, chapter, verse, matched, displayText, rows) };
        }
      }
      return { ...reference, ...text, editions };
    });
    checkTime();
    return { page, pageSize, total: keys.length, matches };
  };
}

module.exports = { createCrossSearch, parseCrossRequest, SearchTimeout };
