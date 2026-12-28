const { renderGrammar, greekLexicalPart, interlinearGloss } = require('./interlinear-grammar');

const editions = {
  WLC: { translation: 'Heb', name: 'Hebrew Bible (WLC)', lexiconLanguage: 'Heb' },
  LXX: { name: 'Septuagint (LXX)', lexiconLanguage: 'Grk' },
  GNT: { translation: 'GNT', name: 'Greek New Testament', lexiconLanguage: 'Grk' },
};

// Verses per page when listing a word's occurrences in every book.
const occurrencePageSize = 50;

// Keep the word boundaries consistent with the reader's clickable text.
const wordPattern = /[\p{L}\p{M}]+/gu;

function fold(word) {
  return word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

function repeatedKeys(keys) {
  const seen = new Set();
  const repeated = new Set();
  for (const key of keys) {
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  return repeated;
}

function alignTokens(words, tokens, verifiedOnly = false) {
  const indexed = tokens.flatMap((token) =>
    [...(token.surface ?? '').matchAll(wordPattern)].map(([word]) => ({ key: fold(word), token })));
  const keys = words.map(([word]) => fold(word));
  if (keys.length === indexed.length && keys.every((key, i) => key === indexed[i].key)) {
    return indexed.map(({ token }) => token);
  }
  const ambiguous = verifiedOnly
    ? new Set([...repeatedKeys(keys), ...repeatedKeys(indexed.map(({ key }) => key))])
    : null;

  // Align matching spellings in order when the text and tagged edition differ.
  const lengths = Array.from({ length: keys.length + 1 }, () => new Uint16Array(indexed.length + 1));
  for (let i = keys.length - 1; i >= 0; i--) {
    for (let j = indexed.length - 1; j >= 0; j--) {
      lengths[i][j] = keys[i] === indexed[j].key
        ? 1 + lengths[i + 1][j + 1]
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  const aligned = new Array(words.length);
  while (i < keys.length && j < indexed.length) {
    if (keys[i] === indexed[j].key) {
      if (!ambiguous?.has(keys[i])) aligned[i] = indexed[j].token;
      i++;
      j++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return aligned;
}

function createWordLookup(db, books) {
  const verseText = db.prepare('SELECT text FROM verses WHERE translation = ? AND book_id = ? AND chapter = ? AND verse = ?');
  const verseTokens = db.prepare(`
    SELECT word_num, word_num AS wordNum, surface, lemma, strong, translit, gloss, morph
    FROM tokens
    WHERE corpus = ? AND book_id = ? AND chapter = ? AND verse = ?
    ORDER BY word_num
  `);
  const chapterText = db.prepare(`
    SELECT verse, text FROM verses WHERE translation = ? AND book_id = ? AND chapter = ? ORDER BY verse
  `);
  const chapterTokens = db.prepare(`
    SELECT verse, word_num AS wordNum, surface, lemma, strong, gloss, morph
    FROM tokens WHERE corpus = ? AND book_id = ? AND chapter = ? ORDER BY verse, word_num
  `);
  const greekLexicalEntries = db.prepare(`SELECT lemma, morph FROM lex_brief WHERE estrong = ? AND lang = 'Grk'`);
  const dictionaries = `
    SELECT entry.source, entry.senses, sources.license, sources.attribution, sources.url, sources.changes
    FROM study_entries AS entry JOIN study_sources AS sources ON sources.id = entry.source
  `;
  const studyByStrong = db.prepare(dictionaries + `
    JOIN study_strongs AS links ON links.entry_id = entry.id
    WHERE links.strong = ? AND entry.lang = ?
    ORDER BY entry.source, entry.id
  `);
  const studyByLemma = db.prepare(dictionaries + `
    WHERE entry.lang = ? AND entry.lemma_key = ?
    ORDER BY entry.source, entry.id
  `);
  const briefByStrong = db.prepare(`
    SELECT DISTINCT meaning_plain
    FROM lex_brief
    WHERE estrong = ? AND lang = ? AND meaning_plain IS NOT NULL AND meaning_plain <> ''
  `);
  const counts = (column) => db.prepare(`
    SELECT book_id AS bookId, COUNT(*) AS occurrences,
      COUNT(CASE WHEN surface = ? THEN 1 END) AS exactForm
    FROM tokens
    WHERE ${column} = ? AND corpus = ?
    GROUP BY book_id
    ORDER BY book_id
  `);
  const countsByStrong = counts('strong');
  const countsByLemma = counts('lemma');
  const matchingVerses = (column) => db.prepare(`
    SELECT DISTINCT chapter, verse
    FROM tokens
    WHERE ${column} = ? AND corpus = ? AND book_id = ?
      AND (? IS NULL OR surface = ?)
    ORDER BY chapter, verse
  `);
  const versesByStrong = matchingVerses('strong');
  const versesByLemma = matchingVerses('lemma');
  const matchingVersesInAllBooks = (column) => db.prepare(`
    SELECT DISTINCT book_id AS bookId, chapter, verse
    FROM tokens
    WHERE ${column} = ? AND corpus = ?
      AND (? IS NULL OR surface = ?)
    ORDER BY book_id, chapter, verse
  `);
  const allVersesByStrong = matchingVersesInAllBooks('strong');
  const allVersesByLemma = matchingVersesInAllBooks('lemma');

  function definitions({ strong, lemma }, language) {
    let entries = strong ? studyByStrong.all(strong, language) : [];
    if (!entries.length && lemma) entries = studyByLemma.all(language, fold(lemma));
    const sources = new Map();
    for (const { senses, ...metadata } of entries) {
      const source = sources.get(metadata.source) ?? { ...metadata, definitions: new Set() };
      for (const { definition } of JSON.parse(senses)) {
        if (definition?.trim()) source.definitions.add(definition.trim());
      }
      if (source.definitions.size) sources.set(metadata.source, source);
    }
    if (!sources.size && strong) {
      const brief = briefByStrong.all(strong, language).map((row) => row.meaning_plain);
      if (brief.length) return [{ source: 'brief', definitions: brief }];
    }
    return [...sources.values()].map((source) => ({ ...source, definitions: [...source.definitions] }));
  }

  function readVerseWords(corpus, bookId, chapter, verse, tokens) {
    const translation = editions[corpus].translation;
    const text = translation
      ? verseText.get(translation, bookId, chapter, verse)?.text ?? ''
      : tokens.map((token) => token.surface).filter(Boolean).join(' ');
    return [...text.matchAll(wordPattern)];
  }

  function resolveWord(corpus, bookId, chapter, verse, offset) {
    const book = books.get(bookId);
    const edition = editions[corpus];
    if (!book || chapter < 1 || chapter > book.chapters || verse < 1 ||
        (corpus === 'GNT') !== (book.testament === 'NT')) return;

    const tokens = verseTokens.all(corpus, bookId, chapter, verse);
    const words = readVerseWords(corpus, bookId, chapter, verse, tokens);
    const selected = words.findIndex((word) => word.index === offset);
    if (selected < 0) return;

    const result = {
      form: words[selected][0],
      reference: book.name + ' ' + chapter + ':' + verse,
      edition: edition.name,
      language: edition.lexiconLanguage === 'Heb' ? 'he' : 'grc',
    };
    return { result, token: alignTokens(words, tokens)[selected] };
  }

  function findWordOffsets(corpus, bookId, chapter, verse, positions, displayText, preloadedTokens) {
    const tokens = preloadedTokens ?? verseTokens.all(corpus, bookId, chapter, verse);
    const words = displayText !== undefined
      ? [...displayText.matchAll(wordPattern)]
      : readVerseWords(corpus, bookId, chapter, verse, tokens);
    return alignTokens(words, tokens, true).flatMap((token, index) =>
      positions.has(token.word_num) ? [words[index].index] : []);
  }

  function lookUpWord(corpus, ...location) {
    const resolved = resolveWord(corpus, ...location);
    if (!resolved) return;
    const { result, token } = resolved;
    if (!token) return { ...result, matched: false };

    const { surface, lemma, strong, translit, morph } = token;
    const gloss = interlinearGloss(token) ?? token.gloss;
    return {
      ...result, matched: true, surface, lemma, strong, translit, gloss, morph,
      definitions: definitions(token, editions[corpus].lexiconLanguage),
    };
  }

  function lookUpInterlinearChapter(corpus, bookId, chapter) {
    const book = books.get(bookId);
    if (!book || !editions[corpus] || chapter < 1 || chapter > book.chapters ||
        (corpus === 'GNT') !== (book.testament === 'NT')) return;

    const byVerse = new Map();
    for (const token of chapterTokens.iterate(corpus, bookId, chapter)) {
      if (!byVerse.has(token.verse)) byVerse.set(token.verse, []);
      byVerse.get(token.verse).push(token);
    }
    const translation = editions[corpus].translation;
    const lines = translation ? chapterText.all(translation, bookId, chapter)
      : [...byVerse].map(([verse, tokens]) => ({ verse, text: tokens.map(({ surface }) => surface).filter(Boolean).join(' ') }));
    const lexicalEntries = new Map();
    return lines.map(({ verse, text }) => {
      const words = [...text.matchAll(wordPattern)];
      const tokens = alignTokens(words, byVerse.get(verse) ?? []);
      return { verse, text, words: words.map(([surface], i) => {
        const token = tokens[i];
        let lexicalPart;
        if (corpus === 'GNT' && token?.strong) {
          if (!lexicalEntries.has(token.strong)) lexicalEntries.set(token.strong, greekLexicalEntries.all(token.strong));
          lexicalPart = greekLexicalPart(token.lemma, lexicalEntries.get(token.strong));
        }
        const grammar = renderGrammar(corpus, token?.morph, lexicalPart);
        return {
          surface,
          start: words[i].index,
          end: words[i].index + surface.length,
          wordNum: token?.wordNum ?? null,
          lemma: token?.lemma || null,
          grammar: grammar?.short ?? null,
          grammarFull: grammar?.full ?? null,
          english: interlinearGloss(token),
        };
      }) };
    });
  }

  function lookUpUsage(corpus, ...location) {
    const token = resolveWord(corpus, ...location)?.token;
    if (!token || (!token.strong && !token.lemma)) return;
    const { strong, lemma, surface } = token;
    const query = strong ? countsByStrong : countsByLemma;
    const byBook = query.all(surface, strong || lemma, corpus).map(({ bookId, ...counts }) =>
      ({ bookId, book: books.get(bookId)?.name, ...counts }));
    return {
      basis: strong ? 'Strong’s ' + strong : 'Lemma',
      occurrences: byBook.reduce((total, book) => total + book.occurrences, 0),
      exactForm: byBook.reduce((total, book) => total + book.exactForm, 0),
      byBook,
    };
  }

  // `targetBookId` is a book ID, or 'all' for every book, a page at a time.
  function lookUpOccurrences(corpus, bookId, chapter, verse, offset, targetBookId, mode, page = 1) {
    const allBooks = targetBookId === 'all';
    const book = books.get(targetBookId);
    if (!allBooks && (!book || (corpus === 'GNT') !== (book.testament === 'NT'))) return;
    const token = resolveWord(corpus, bookId, chapter, verse, offset)?.token;
    if (!token || (!token.strong && !token.lemma)) return;
    const column = token.strong ? 'strong' : 'lemma';
    const key = token[column];
    const surface = mode === 'exact' ? token.surface : null;
    let matches;
    let paging = {};
    if (allBooks) {
      const all = (token.strong ? allVersesByStrong : allVersesByLemma).all(key, corpus, surface, surface);
      matches = all.slice((page - 1) * occurrencePageSize, page * occurrencePageSize);
      paging = { page, pageSize: occurrencePageSize, total: all.length };
    } else {
      matches = (token.strong ? versesByStrong : versesByLemma).all(key, corpus, targetBookId, surface, surface)
        .map((match) => ({ bookId: targetBookId, ...match }));
    }
    const verses = matches.map(({ bookId, chapter, verse }) => {
      const tokens = verseTokens.all(corpus, bookId, chapter, verse);
      const words = readVerseWords(corpus, bookId, chapter, verse, tokens);
      const offsets = [];
      alignTokens(words, tokens).forEach((candidate, index) => {
        if (candidate[column] === key && (surface === null || candidate.surface === surface)) {
          offsets.push(words[index].index);
        }
      });
      return { bookId, chapter, verse, offsets };
    });
    return { form: token.surface, edition: editions[corpus].name, corpus, verses, ...paging };
  }

  return { lookUpWord, lookUpUsage, lookUpOccurrences, findWordOffsets, lookUpInterlinearChapter };
}

module.exports = { createWordLookup };
