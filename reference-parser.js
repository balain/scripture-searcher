// Bible books and reference parsing. Pure, so `node --test` can check it; the iOS app's
// ReferenceParser.swift follows the same rules.
import { formatSpans } from './passage-expansion.js';

// Canonical order matches book_meta.id in the SQLite database.
const books = [
  ['GEN', 'Genesis', 50, 'ge gn'], ['EXO', 'Exodus', 40, 'ex exod'],
  ['LEV', 'Leviticus', 27, 'lv'], ['NUM', 'Numbers', 36, 'nu nm nb'],
  ['DEU', 'Deuteronomy', 34, 'deut dt'], ['JOS', 'Joshua', 24, 'josh'],
  ['JDG', 'Judges', 21, 'judg jgs'], ['RUT', 'Ruth', 4, 'ru'],
  ['1SA', '1 Samuel', 31, '1sam 1sm'], ['2SA', '2 Samuel', 24, '2sam 2sm'],
  ['1KI', '1 Kings', 22, '1kgs 1kg 1k'], ['2KI', '2 Kings', 25, '2kgs 2kg 2k'],
  ['1CH', '1 Chronicles', 29, '1chr 1chron'], ['2CH', '2 Chronicles', 36, '2chr 2chron'],
  ['EZR', 'Ezra', 10, 'ezr'], ['NEH', 'Nehemiah', 13, 'ne'],
  ['EST', 'Esther', 10, 'esth'], ['JOB', 'Job', 42, 'jb'],
  ['PSA', 'Psalms', 150, 'ps pss psalm'], ['PRO', 'Proverbs', 31, 'pr prov prv'],
  ['ECC', 'Ecclesiastes', 12, 'ec eccl qoh qoheleth'], ['SNG', 'Song of Solomon', 8, 'song songs sos cant canticles songofsongs'],
  ['ISA', 'Isaiah', 66, 'is'], ['JER', 'Jeremiah', 52, 'je jr'],
  ['LAM', 'Lamentations', 5, 'la'], ['EZK', 'Ezekiel', 48, 'ez ezek'],
  ['DAN', 'Daniel', 12, 'da dn'], ['HOS', 'Hosea', 14, 'ho'],
  ['JOL', 'Joel', 3, 'jl'], ['AMO', 'Amos', 9, 'am'],
  ['OBA', 'Obadiah', 1, 'ob obad'], ['JON', 'Jonah', 4, 'jnh'],
  ['MIC', 'Micah', 7, 'mi'], ['NAM', 'Nahum', 3, 'na nah'],
  ['HAB', 'Habakkuk', 3, 'hb'], ['ZEP', 'Zephaniah', 3, 'zeph zep'],
  ['HAG', 'Haggai', 2, 'hg'], ['ZEC', 'Zechariah', 14, 'zech zc'],
  ['MAL', 'Malachi', 4, 'ml'], ['MAT', 'Matthew', 28, 'mt matt'],
  ['MRK', 'Mark', 16, 'mk mr mar'], ['LUK', 'Luke', 24, 'lk lu'],
  ['JHN', 'John', 21, 'jn joh'], ['ACT', 'Acts', 28, 'ac actsoftheapostles'],
  ['ROM', 'Romans', 16, 'ro rm'], ['1CO', '1 Corinthians', 16, '1cor'], ['2CO', '2 Corinthians', 13, '2cor'],
  ['GAL', 'Galatians', 6, 'ga'], ['EPH', 'Ephesians', 6, 'ep'],
  ['PHP', 'Philippians', 4, 'phil phlp'], ['COL', 'Colossians', 4, 'co'],
  ['1TH', '1 Thessalonians', 5, '1thess 1thes'], ['2TH', '2 Thessalonians', 3, '2thess 2thes'],
  ['1TI', '1 Timothy', 6, '1tim 1tm'], ['2TI', '2 Timothy', 4, '2tim 2tm'], ['TIT', 'Titus', 3, 'ti'],
  ['PHM', 'Philemon', 1, 'phile philem phlm pm'], ['HEB', 'Hebrews', 13, 'he'],
  ['JAS', 'James', 5, 'jam jm'], ['1PE', '1 Peter', 5, '1pet 1pt'], ['2PE', '2 Peter', 3, '2pet 2pt'],
  ['1JN', '1 John', 5, '1jhn 1joh'], ['2JN', '2 John', 1, '2jhn 2joh'], ['3JN', '3 John', 1, '3jhn 3joh'],
  ['JUD', 'Jude', 1, 'jd'], ['REV', 'Revelation', 22, 're rv revelations apocalypse'],
];
const oldTestamentBookCount = 39;
const normalizeBook = (name) => name.toLowerCase().replace(/[\s.]+/g, '');
const aliases = new Map(books.flatMap((book) => {
  const [code, name, , shortNames] = book;
  return [code, name, ...shortNames.split(' ')].map((alias) => [normalizeBook(alias), book]);
}));
function splitReferences(raw) {
  return raw.split(/[;\n]+|,(?=\s*(?:[1-3]\s*)?\p{L})/u).map((value) => value.trim()).filter(Boolean);
}
function findBook(text) {
  let bookName = text.trim().toLowerCase();
  for (const [number, prefix] of [[1, 'first|1st|i'], [2, 'second|2nd|ii'], [3, 'third|3rd|iii']]) {
    bookName = bookName.replace(new RegExp('^(?:' + prefix + ')[.\\s]+'), number + ' ');
  }
  const normalized = normalizeBook(bookName);
  const possibleBooks = books.filter(([, name]) => normalizeBook(name).startsWith(normalized));
  return aliases.get(normalized) ?? (normalized.length >= 2 && possibleBooks.length === 1 ? possibleBooks[0] : null);
}
function parseReference(input) {
  const [, bookText, numbers] = input.replace(/[–—]/g, '-').trim().match(/^(\d?\D+)(.*)$/) ?? [];
  const book = bookText && findBook(bookText);
  if (numbers && !book) throw new Error('Use a full book name or an unambiguous abbreviation.');
  // `and` and `&` join verses, as in `Rom 8:1 and 28`. A book name alone opens its first chapter.
  let location = numbers?.replace(/(?:\s*&|\s+and)\s*(?=\d)/gi, ', ') || '1';
  // In a one-chapter book, `Jude 3` is verse 3. `Jude 1` stays the chapter.
  if (book?.[2] === 1 && !/^(?:0*1(?:\s*-\s*0*1)?\s*:?|\d{1,3}(?:\s*[:.v]|\s+\d).*)$/i.test(location)) location = '1:' + location;
  const match = location.match(/^(\d{1,3})(?:\s*-\s*(\d{1,3}))?(?:(?:\s*[:.]|\s*v\.?|\s)\s*(.*))?$/i);
  if (!book || !match) throw new Error('Enter a book and chapter, such as John 3 or John 3:16.');

  const [, name, lastChapter] = book;
  const bookId = books.indexOf(book) + 1;
  const firstChapter = Number(match[1]);
  const secondChapter = match[2] ? Number(match[2]) : null;
  if (firstChapter < 1 || firstChapter > lastChapter ||
      (secondChapter !== null && (secondChapter < firstChapter || secondChapter > lastChapter))) {
    throw new Error('This chapter is outside the book’s range.');
  }
  const verseInput = match[3];
  if (secondChapter !== null) {
    if (verseInput) {
      throw new Error('Use chapter:verse-chapter:verse for cross-chapter verse ranges.');
    }
    const label = name + ' ' + firstChapter + (secondChapter === firstChapter ? '' : '-' + secondChapter);
    return { bookId, label, spans: [{ startChapter: firstChapter, start: 1, endChapter: secondChapter, end: null }] };
  }
  const label = name + ' ' + firstChapter;
  if (!verseInput) {
    return { bookId, label, spans: [{ startChapter: firstChapter, start: 1, endChapter: firstChapter, end: null }] };
  }
  const spans = [];
  let chapter = firstChapter;
  for (const item of verseInput.split(',')) {
    // A letter such as the `a` in `16a` names part of a verse, so the whole verse is shown.
    const range = item.trim()
      .match(/^(?:(\d{1,3})\s*[:.]\s*)?(\d{1,3})(?:[a-e]?(?:\s*-\s*(?:(\d{1,3})\s*[:.]\s*)?(\d{1,3})[a-e]?)?|\s*(ff?)\.?)$/i);
    if (!range || (!spans.length && range[1])) {
      throw new Error('Use a verse number, comma-separated verses, or a range.');
    }
    const startChapter = range[1] ? Number(range[1]) : chapter;
    const endChapter = range[3] ? Number(range[3]) : startChapter;
    const start = Number(range[2]);
    // `16f` adds the next verse. `16ff` runs to the end of the chapter.
    const following = range[5]?.toLowerCase();
    const end = following === 'ff' ? null : following ? start + 1 : Number(range[4] ?? range[2]);
    if (startChapter < 1 || endChapter > lastChapter ||
        start < 1 || (end !== null && end < 1) || endChapter < startChapter ||
        (endChapter === startChapter && end !== null && end < start)) {
      throw new Error('Check the chapter and verse numbers and the order of the range.');
    }
    spans.push({ startChapter, start, endChapter, end });
    chapter = endChapter;
  }
  return { bookId, label: label + ':' + formatSpans(spans), spans };
}
function referenceLabel(bookId, spans) {
  return books[bookId - 1][1] + ' ' + spans[0].startChapter + ':' + formatSpans(spans);
}
// Shorthand reuses the last reference: `:18-21` or `v20` keeps its book and chapter, and
// `ch 4` or `4:1` keeps its book.
function expandShorthand(text, last) {
  const verses = text.match(/^(?::|vv?\.?|verses?)\s*(\d.*)$/i);
  const chapter = verses ? null : text.match(/^(?:ch\.?|chapters?)\s*(\d.*)$|^(\d{1,3}\s*:.*)$/i);
  if (!verses && !chapter) return text;
  if (!last) throw new Error('Enter a book and chapter first.');
  const book = books[last.bookId - 1][1];
  return verses ? book + ' ' + last.chapter + ':' + verses[1] : book + ' ' + (chapter[1] ?? chapter[2]);
}

export {
  books, oldTestamentBookCount, splitReferences, parseReference, referenceLabel, expandShorthand,
};
