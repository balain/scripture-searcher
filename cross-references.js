const pageSize = 4;
const excerptLength = 160;

function makeExcerpt(text) {
  if (!text?.trim()) return null;
  const normalized = text.trim().replace(/\s+/g, ' ');
  const characters = [...normalized];
  if (characters.length <= excerptLength) return normalized;
  const shortened = characters.slice(0, excerptLength - 1).join('');
  const lastSpace = shortened.lastIndexOf(' ');
  return (lastSpace > 0 ? shortened.slice(0, lastSpace) : shortened) + '…';
}

function createCrossReferenceLookup(db, verseCounts, verseQuery, translations = ['NASB']) {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'cross_refs'").get();
  const findTargets = hasTable && db.prepare(`
    SELECT source_verse AS sourceVerse, target_book_id AS bookId, target_chapter AS chapter,
      target_verse_start AS startVerse, COALESCE(target_verse_end, target_verse_start) AS endVerse
    FROM cross_refs
    WHERE source_book_id = ? AND source_chapter = ? AND source_verse BETWEEN ? AND ?
    GROUP BY sourceVerse, bookId, chapter, startVerse, endVerse
    HAVING COALESCE(MAX(votes), 0) >= 0
    ORDER BY sourceVerse, MAX(votes) DESC, bookId, chapter, startVerse, endVerse
  `);

  function validVerse(bookId, chapter, verse) {
    return verse > 0 && verse <= (verseCounts[bookId - 1]?.[chapter - 1] ?? 0);
  }

  function* validTargets(bookId, chapter, firstVerse, lastVerse) {
    for (const target of findTargets.iterate(bookId, chapter, firstVerse, lastVerse)) {
      const { bookId: destination, chapter: targetChapter, startVerse, endVerse } = target;
      if (endVerse >= startVerse && validVerse(destination, targetChapter, startVerse) &&
          validVerse(destination, targetChapter, endVerse)) yield target;
    }
  }

  function summarizeChapter(bookId, chapter) {
    if (!findTargets) return null;
    const byVerse = new Map();
    for (const { sourceVerse, bookId: targetBook } of validTargets(bookId, chapter, 1, verseCounts[bookId - 1][chapter - 1])) {
      if (!byVerse.has(sourceVerse)) byVerse.set(sourceVerse, { total: 0, books: new Set() });
      const summary = byVerse.get(sourceVerse);
      summary.total++;
      summary.books.add(targetBook);
    }
    return Object.fromEntries([...byVerse].map(([verse, { total, books }]) => [verse, { total, bookCount: books.size }]));
  }

  function lookUpCrossReferences(bookId, chapter, verse, params) {
    if (!validVerse(bookId, chapter, verse)) {
      return { status: 404, body: { error: 'Choose a valid verse.' } };
    }

    const translation = params.get('translation') ?? 'NASB';
    if (!translations.includes(translation)) {
      return { status: 400, body: { error: 'Choose a supported translation.' } };
    }
    const bookParam = params.get('book');
    const book = bookParam === null ? null : Number(bookParam);
    if (bookParam !== null && (!/^\d{1,2}$/.test(bookParam) || !verseCounts[book - 1])) {
      return { status: 400, body: { error: 'Choose a book from the list.' } };
    }
    const pageParam = params.get('page') ?? '1';
    const page = Number(pageParam);
    if (!/^[1-9]\d*$/.test(pageParam) || page > Math.floor(Number.MAX_SAFE_INTEGER / pageSize)) {
      return { status: 400, body: { error: 'Choose a valid results page.' } };
    }
    if (!findTargets) return { status: 503, body: { error: 'Cross-reference data is unavailable.' } };

    const counts = new Map();
    const filtered = [];
    let total = 0;
    for (const { sourceVerse, ...target } of validTargets(bookId, chapter, verse, verse)) {
      const { bookId: destination } = target;
      counts.set(destination, (counts.get(destination) ?? 0) + 1);
      total++;
      if (book === null || destination === book) filtered.push(target);
    }
    const books = [...counts].sort(([left], [right]) => left - right)
      .map(([bookId, count]) => ({ bookId, count }));
    const offset = (page - 1) * pageSize;
    const targets = filtered.slice(offset, offset + pageSize).map((target) => {
      const { bookId, chapter, startVerse } = target;
      const row = verseQuery.get(translation, bookId, chapter, startVerse, startVerse);
      return { ...target, excerpt: makeExcerpt(row?.text) };
    });

    return { status: 200, body: { translation, page, pageSize, total, filteredTotal: filtered.length, books, targets } };
  }

  return { lookUpCrossReferences, summarizeChapter };
}

module.exports = { createCrossReferenceLookup };
