// The word details, Occurrences by book, and Matching verses dialogs.
import { books } from './reference-parser.js';
import {
  primaryTranslation, wordLanguages, wordPattern, dictionaryNames, loadChapter, loadPassage,
  results, wordDialog, wordForm, wordContext, wordStatus, wordDetails, wordOccurrences,
  wordOccurrencesContext, wordOccurrencesStatus, wordOccurrencesTable, occurrenceResults,
  occurrenceResultsContext, occurrenceResultsStatus, occurrenceResultsList,
  occurrenceResultsPages, busy, englishTexts, showOccurrences,
} from './app.js';
import { element, verseLabel } from './page-helpers.js';

let wordRequest;
let usageRequest;

function renderWordDetails(word, wordPath) {
  const terms = element('dl', undefined, 'word-terms');
  const fields = [
    ['Tagged form', word.surface !== word.form ? word.surface : null, word.language],
    ['Lemma', word.lemma, word.language],
    ['Transliteration', word.translit],
    ['Gloss', word.gloss],
    ['Morphology', word.morph],
    ['Strong’s', word.strong],
  ];
  for (const [label, value, language] of fields) {
    if (!value || value === '-' || /^-+$/.test(value)) continue;
    const term = element('dd', value);
    if (language) {
      term.lang = language;
      term.dir = language === 'he' ? 'rtl' : 'ltr';
      term.classList.add('original');
    }
    terms.append(element('dt', label), term);
  }
  if (terms.childElementCount) wordDetails.append(terms);

  wordDetails.append(element('h3', 'Definitions'));
  if (!word.definitions.length) wordDetails.append(element('p', 'No dictionary definitions for this word.', 'muted'));
  for (const [index, source] of word.definitions.entries()) {
    const section = element('details', undefined, 'word-dictionary');
    section.open = index === 0;
    section.append(element('summary', dictionaryNames[source.source] ?? source.source));
    const list = element('ul');
    for (const definition of source.definitions) list.append(element('li', definition));
    section.append(list);
    if (source.attribution) {
      const credit = element('p', source.attribution + ' ', 'muted');
      if (source.url?.startsWith('https://')) {
        const link = element('a', source.license ?? 'Source');
        link.href = source.url;
        credit.append(link);
      } else if (source.license) {
        credit.append(source.license);
      }
      section.append(credit);
      if (source.changes) section.append(element('p', source.changes, 'muted'));
    }
    wordDetails.append(section);
  }

  if (word.strong || word.lemma) {
    const link = element('a', 'Occurrences by book');
    link.href = '#word-occurrences';
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openWordOccurrences(word, wordPath);
    });
    const usage = element('p', undefined, 'word-breakdown');
    usage.append(link);
    wordDetails.append(usage);
  }
}

const occurrencesLink = (wordPath, target, mode) => '/?occurrences=' + wordPath + '/occurrences/' + target + '/' + mode;

function renderUsageTable(byBook, wordPath, totals) {
  const table = element('table');
  const header = table.createTHead().insertRow();
  for (const label of ['Book', 'All forms', 'Exact form']) {
    const cell = element('th', label);
    cell.scope = 'col';
    header.append(cell);
  }
  const rows = table.createTBody();
  for (const book of byBook) {
    const row = rows.insertRow();
    const heading = element('th', book.book);
    heading.scope = 'row';
    row.append(heading);
    for (const [mode, count, label] of [
      ['all', book.occurrences, 'All forms'],
      ['exact', book.exactForm, 'Exact form'],
    ]) {
      const link = element('a', count.toLocaleString());
      link.href = occurrencesLink(wordPath, book.bookId, mode);
      link.setAttribute('aria-label', label + ' in ' + book.book + ' (' + link.textContent + ')');
      row.insertCell().append(link);
    }
  }
  const footer = table.createTFoot().insertRow();
  const heading = element('th', 'All books');
  heading.scope = 'row';
  footer.append(heading);
  for (const [mode, count, label] of [
    ['all', totals.occurrences, 'All forms'],
    ['exact', totals.exactForm, 'Exact form'],
  ]) {
    const link = element('a', count.toLocaleString());
    link.href = occurrencesLink(wordPath, 'all', mode);
    link.setAttribute('aria-label', label + ' in all books (' + link.textContent + ')');
    footer.insertCell().append(link);
  }
  wordOccurrencesTable.append(table);
}

async function openWordOccurrences(word, wordPath) {
  if (wordOccurrences.open) return;
  usageRequest?.abort();
  const request = new AbortController();
  usageRequest = request;
  const form = element('bdi', word.form);
  form.lang = word.language;
  wordOccurrencesContext.replaceChildren(form, ' · ' + word.edition);
  wordOccurrencesTable.replaceChildren();
  wordOccurrencesStatus.textContent = 'Loading occurrence counts…';
  wordOccurrences.showModal();
  try {
    const response = await fetch('/api/words/' + wordPath + '/usage', {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
    });
    if (!response.ok) throw new Error('Usage lookup failed');
    const { basis, occurrences, exactForm, byBook } = await response.json();
    if (request.signal.aborted || !wordOccurrences.open) return;
    wordOccurrencesStatus.textContent = basis + ' · ' + occurrences.toLocaleString() + ' occurrences in this edition · ' +
      exactForm.toLocaleString() + ' exact tagged-form matches';
    if (byBook.length) renderUsageTable(byBook, wordPath, { occurrences, exactForm });
  } catch {
    if (!request.signal.aborted && wordOccurrences.open) {
      wordOccurrencesStatus.textContent = 'Could not load occurrence counts. Reopen this popup to try again.';
    }
  }
}

const occurrencePathPattern = /^(?:WLC|LXX|GNT)\/\d{1,2}\/\d{1,3}\/\d{1,3}\/\d{1,5}\/occurrences\/(\d{1,2}|all)\/(all|exact)$/;

// Read an occurrence path such as GNT/43/3/16/10/occurrences/all/exact.
function parseOccurrencePath(path) {
  const match = path.match(occurrencePathPattern);
  if (!match || (match[1] !== 'all' && !books[Number(match[1]) - 1])) return;
  return {
    bookId: match[1] === 'all' ? null : Number(match[1]),
    scope: match[2] === 'exact' ? 'Exact form' : 'All forms',
  };
}

// Fetch one page of matching verses and their chapter text, grouped by book.
async function loadOccurrences(path, page, signal) {
  const response = await fetch('/api/words/' + path + (page > 1 ? '?page=' + page : ''), {
    signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(12000)]),
  });
  if (!response.ok) throw new Error('Occurrence lookup failed');
  const occurrences = await response.json();
  const byBook = new Map();
  for (const match of occurrences.verses) {
    if (!byBook.has(match.bookId)) byBook.set(match.bookId, []);
    byBook.get(match.bookId).push(match);
  }
  // Load every chapter the page needs at once rather than one after another.
  const chapters = new Map();
  await Promise.all([...new Set(occurrences.verses.map(({ bookId, chapter }) => bookId + '/' + chapter))]
    .map(async (key) => chapters.set(key, await loadChapter(key))));
  occurrences.passages = [];
  for (const [bookId, matches] of byBook) {
    const spans = matches.map(({ chapter, verse }) => ({ startChapter: chapter, start: verse, endChapter: chapter, end: verse }));
    occurrences.passages.push({
      bookId,
      verses: await loadPassage({ bookId, spans }, chapters),
      byVerse: new Map(matches.map(({ chapter, verse, offsets }) => [chapter + ':' + verse, new Set(offsets)])),
    });
  }
  return occurrences;
}

function occurrenceSummary({ verses, total, page, pageSize, edition }) {
  const count = total ?? verses.length;
  const pages = total === undefined ? 1 : Math.max(1, Math.ceil(total / pageSize));
  return count.toLocaleString() + (count === 1 ? ' matching verse' : ' matching verses') + ' · ' + edition +
    (pages > 1 ? ' · Page ' + page + ' of ' + pages : '');
}

function syncOccurrencePages(nav, { total, page, pageSize }) {
  nav.hidden = total === undefined || total <= pageSize;
  nav.querySelector('[data-occurrence-page="-1"]').disabled = page <= 1;
  nav.querySelector('[data-occurrence-page="1"]').disabled = page * pageSize >= (total ?? 0);
}

// Original text with the matching words marked. Words aren't buttons here: the popup is a preview.
function occurrenceOriginal(text, corpus, offsets) {
  const line = element('p', undefined, 'original');
  [line.lang, line.dir] = wordLanguages[corpus];
  let previous = 0;
  for (const { 0: word, index } of text.matchAll(wordPattern)) {
    if (!offsets.has(index)) continue;
    line.append(text.slice(previous, index), element('mark', word, 'word-match'));
    previous = index + word.length;
  }
  line.append(text.slice(previous));
  return line;
}

const occurrencePopup = { path: null, page: 1, opener: null, request: null };

async function openOccurrenceResults(path, page = 1, opener = occurrencePopup.opener) {
  const target = parseOccurrencePath(path);
  if (!target) return;
  occurrencePopup.request?.abort();
  const request = new AbortController();
  Object.assign(occurrencePopup, { path, page, opener, request });
  occurrenceResultsContext.textContent = (target.bookId ? books[target.bookId - 1][1] : 'All books') + ' · ' + target.scope;
  occurrenceResultsStatus.textContent = 'Loading matching verses…';
  occurrenceResultsList.replaceChildren();
  occurrenceResultsPages.hidden = true;
  if (!occurrenceResults.open) occurrenceResults.showModal();
  try {
    const occurrences = await loadOccurrences(path, page, request.signal);
    if (request.signal.aborted || !occurrenceResults.open) return;
    const { form, corpus } = occurrences;
    const formLabel = element('bdi', form);
    formLabel.lang = wordLanguages[corpus][0];
    occurrenceResultsContext.replaceChildren(formLabel, ' · ' + occurrenceResultsContext.textContent);
    occurrenceResultsStatus.textContent = occurrenceSummary(occurrences);
    const translation = primaryTranslation();
    for (const { bookId, verses, byVerse } of occurrences.passages) {
      for (const verse of verses) {
        const item = element('li', undefined, 'search-match');
        item.append(element('strong', verseLabel(bookId, verse.chapter, verse.number)));
        const english = englishTexts(verse)[translation];
        item.append(english
          ? element('p', english, 'english')
          : element('p', 'Not in the ' + translation + ' text.', 'missing'));
        const original = corpus === 'LXX' ? verse.lxx : verse.original;
        if (original) item.append(occurrenceOriginal(original, corpus, byVerse.get(verse.chapter + ':' + verse.number) ?? new Set()));
        occurrenceResultsList.append(item);
      }
    }
    syncOccurrencePages(occurrenceResultsPages, occurrences);
  } catch {
    if (!request.signal.aborted && occurrenceResults.open) {
      occurrenceResultsStatus.textContent = 'Could not load matching verses. Try again.';
    }
  }
}

function initWordDialogs() {
  wordOccurrences.addEventListener('close', () => {
    if (!wordOccurrences.open) usageRequest?.abort();
  });

  results.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-word]');
    if (!button || wordDialog.open) return;
    wordRequest?.abort();
    const request = new AbortController();
    wordRequest = request;
    wordForm.textContent = button.textContent;
    wordForm.lang = button.closest('[lang]').lang;
    wordForm.dir = button.closest('[dir]').dir;
    wordContext.textContent = '';
    wordStatus.textContent = 'Loading word details…';
    wordDetails.replaceChildren();
    wordDialog.showModal();

    try {
      const response = await fetch('/api/words/' + button.dataset.word, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
      });
      if (!response.ok) throw new Error('Word lookup failed');
      const word = await response.json();
      if (request.signal.aborted || !wordDialog.open) return;
      wordContext.textContent = word.reference + ' · ' + word.edition;
      wordStatus.textContent = word.matched ? '' : 'Lexical data is unavailable for this occurrence.';
      if (word.matched) renderWordDetails(word, button.dataset.word);
    } catch {
      if (!request.signal.aborted && wordDialog.open) wordStatus.textContent = 'Could not load word details. Try again.';
    }
  });
  wordDialog.addEventListener('close', () => {
    if (!wordDialog.open) wordRequest?.abort();
  });

  wordOccurrencesTable.addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="/?occurrences="]');
    // Modified clicks still open the link in a new tab or window.
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openOccurrenceResults(new URL(link.href).searchParams.get('occurrences'), 1, link);
  });
  occurrenceResultsPages.addEventListener('click', (event) => {
    const step = Number(event.target.closest('[data-occurrence-page]')?.dataset.occurrencePage);
    if (step) openOccurrenceResults(occurrencePopup.path, occurrencePopup.page + step);
  });
  document.querySelector('#occurrence-results-main').addEventListener('click', () => {
    const { path, page } = occurrencePopup;
    if (busy) {
      occurrenceResultsStatus.textContent = 'The reader is still loading. Try again in a moment.';
      return;
    }
    occurrencePopup.opener = null;
    occurrenceResults.close();
    wordOccurrences.close();
    wordDialog.close();
    showOccurrences(path, page);
  });
  occurrenceResults.addEventListener('close', () => {
    occurrencePopup.request?.abort();
    occurrencePopup.opener?.focus();
  });
}

export {
  parseOccurrencePath, loadOccurrences, occurrenceSummary, syncOccurrencePages, initWordDialogs,
};
