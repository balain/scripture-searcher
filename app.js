import { captureButton, initSessionNotes } from './session-notes.js';
import { expansionControls } from './passage-expansion.js';
import {
  differingRanges, extractTranslationTags, formatTranslationTags, normalizeTranslationChoice,
  resolveTranslationTags,
} from './translations.js';
import {
  books, oldTestamentBookCount, splitReferences, parseReference, referenceLabel, expandShorthand,
} from './reference-parser.js';
import { normalizeQuery, historyQuery, historyText } from './history.js';
import {
  pickerState, updatePickerUI, syncVerseWheelVisuals, closePicker, initPicker,
} from './picker.js';
import { originalText, refreshInterlinear, initInterlinear } from './interlinear-view.js';
import {
  parseOccurrencePath, loadOccurrences, occurrenceSummary, syncOccurrencePages, initWordDialogs,
} from './word-dialogs.js';
import {
  activeCrossReferences, resetCrossReferenceView, setCrossReferenceTooltip, loadCrossReferences,
  toggleCrossReferences, syncCrossReferenceTranslation, filterCrossReferences, loadContextChapter,
  showContextChapter, openCrossReferenceTarget, initCrossReferencePanel,
} from './cross-reference-panel.js';
import { initOffline } from './offline.js';
import { readingPlanCard, initReadingPlans } from './reading-plan-view.js';
import { createQueryEmbedder, readMeaningConfig } from './meaning-search.js';
import {
  showAnnotation, renderBookmarks, loadAnnotations, initAnnotations,
} from './annotations.js';
import {
  pastSearchItems, pastSearchActive, closePastSearches, setPastSearchActive, choosePastSearch,
  removePastSearch, initPastSearches,
} from './past-searches.js';

// English translations offered by the server, in registry order.
const translationList = (() => {
  try {
    const list = JSON.parse(document.documentElement.dataset.translations || '[]');
    if (Array.isArray(list) && list.length) return list;
  } catch {
    // Fall back to the NASB when the page lacks the registry.
  }
  return [{ id: 'NASB', name: 'New American Standard Bible', url: 'https://www.lockman.org/new-american-standard-bible-nasb/' }];
})();
const translationIds = translationList.map(({ id }) => id);
const translationInfo = new Map(translationList.map((translation) => [translation.id, translation]));
let translationChoice = normalizeTranslationChoice(null, translationIds);
let highlightDifferences = false;

const primaryTranslation = () => translationChoice.selected[0];

// A reference may end with translation tags, e.g. `John 3:16 @KJV @LEB`.
function parseTaggedReference(value, last) {
  const { reference: text, tags } = extractTranslationTags(value);
  const { translations, error } = resolveTranslationTags(tags, translationIds);
  if (error) throw new Error(error);
  const reference = parseReference(expandShorthand(text, last));
  if (translations.length) reference.translations = translations;
  return reference;
}

// History and cache key: the canonical reference plus any translation tags.
function taggedLabel({ label, translations }) {
  return label + formatTranslationTags(translations);
}

const wordLanguages = { WLC: ['he', 'rtl'], LXX: ['grc', 'ltr'], GNT: ['grc', 'ltr'] };
const wordPattern = /[\p{L}\p{M}]+/gu;
const dictionaryNames = {
  bdb: 'Brown–Driver–Briggs',
  lsj: 'Liddell–Scott–Jones',
  'ubs-hebrew': 'UBS Dictionary of Biblical Hebrew',
  'ubs-greek': 'UBS Dictionary of New Testament Greek',
  brief: 'Brief lexicon',
};

let verseCounts;
let verseCountsRequest;
const crossReferenceCountRequests = new Map();
const noCrossReferences = { total: 0, bookCount: 0 };

function loadVerseCounts() {
  if (verseCounts) return Promise.resolve(verseCounts);
  if (!verseCountsRequest) {
    verseCountsRequest = fetch(document.documentElement.dataset.verseCountsUrl, { signal: AbortSignal.timeout(12000) })
      .then((response) => {
        if (!response.ok) throw new Error('Could not load verse counts.');
        return response.json();
      })
      .then((counts) => {
        if (!Array.isArray(counts) || counts.length !== books.length) {
          throw new Error('Invalid verse counts response.');
        }
        verseCounts = counts;
        return verseCounts;
      })
      .catch((error) => {
        verseCountsRequest = undefined;
        throw error;
      });
  }
  return verseCountsRequest;
}

function loadChapterCrossReferenceCounts(path) {
  if (!crossReferenceCountRequests.has(path)) {
    const request = fetch('/api/cross-references/' + path, { signal: AbortSignal.timeout(12000) })
      .then((response) => {
        if (!response.ok) throw new Error('Could not load cross-reference counts.');
        return response.json();
      })
      .catch(() => {
        crossReferenceCountRequests.delete(path);
        return null;
      });
    crossReferenceCountRequests.set(path, request);
  }
  return crossReferenceCountRequests.get(path);
}

async function loadChapter(path) {
  const response = await fetch('/api/chapters/' + path, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Could not load this chapter from the Bible database. Try again.');
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error('This chapter has no text in the Bible database.');
  const verses = new Map(rows.map((verse) => [verse.number, verse]));
  return { verses, lastVerse: Math.max(...verses.keys()) };
}

async function loadPassage({ bookId, spans }, chapters) {
  const verses = new Map();
  for (const { startChapter, start, endChapter, end } of spans) {
    for (let chapter = startChapter; chapter <= endChapter; chapter++) {
      const key = bookId + '/' + chapter;
      if (!chapters.has(key)) {
        if (chapters.size === 4) chapters.delete(chapters.keys().next().value);
        chapters.set(key, await loadChapter(key));
      }
      const { verses: content, lastVerse } = chapters.get(key);
      const first = chapter === startChapter ? start : 1;
      const last = chapter === endChapter && end !== null ? end : lastVerse;
      if (first > lastVerse || last > lastVerse) throw new Error('A verse number exceeds the length of its chapter.');
      for (let number = first; number <= last; number++) {
        verses.set(chapter + ':' + number, content.get(number) ?? { chapter, number });
      }
    }
  }
  return [...verses.values()].sort((a, b) => a.chapter - b.chapter || a.number - b.number);
}

const form = document.querySelector('#lookup');
const input = document.querySelector('#references');
const pastSearches = document.querySelector('#past-searches');
const entryModeSelect = document.querySelector('#entry-mode');
const entryLabel = document.querySelector('#entry-label');
const clearReferencesBtn = document.querySelector('#clear-references');
const submit = form.querySelector('button[type="submit"]');
const openPickerBtn = document.querySelector('#open-picker');
const searchBook = document.querySelector('#search-book');
const toggleSearchHelpBtn = document.querySelector('#toggle-search-help');
const searchHelpPopover = document.querySelector('#search-help-popover');
const closeSearchHelpBtn = document.querySelector('#close-search-help');
const searchHelp = document.querySelector('#search-help');
const searchPages = document.querySelector('#search-pages');
const searchPrevious = document.querySelector('#search-previous');
const searchNext = document.querySelector('#search-next');
const backToSearch = document.querySelector('#back-to-search');
const backToCrossReferences = document.querySelector('#back-to-cross-references');
const passagePicker = document.querySelector('#passage-picker');
const pickerPreview = document.querySelector('#picker-preview');
const pickerHint = document.querySelector('#picker-hint');
const pickerRangeModeBtn = document.querySelector('#picker-range-mode');
const pickerWholeChapterBtn = document.querySelector('#picker-whole-chapter');
const pickerCommitBtn = document.querySelector('#picker-commit');
const pickerCloseBtn = document.querySelector('#picker-close');
const pickerStepButtons = passagePicker.querySelectorAll('button[data-picker-step]');
const pickerBooksGrid = document.querySelector('#picker-books-grid');
const pickerChaptersGrid = document.querySelector('#picker-chapters-grid');
const pickerVersesGrid = document.querySelector('#picker-verses-grid');
const pickerBooksCol = passagePicker.querySelector('.picker-books');
const pickerChaptersCol = passagePicker.querySelector('.picker-chapters');
const pickerVersesCol = passagePicker.querySelector('.picker-verses');
const chapterWheel = document.querySelector('#chapter-wheel');
const status = document.querySelector('#status');
const results = document.querySelector('#results');
const passagesHeading = document.querySelector('#passages-heading');
const crossReferencePanel = document.querySelector('#cross-reference-panel');
const viewModeButtons = document.querySelectorAll('[data-view-mode]');
const interlinearEnglish = document.querySelector('#interlinear-english');
const interlinearStatus = document.querySelector('#interlinear-status');
const alignmentRelease = document.documentElement.dataset.nas95Alignment;
// Meaning search is on only when the server has a verse-vector index that matches its text.
const meaningConfig = readMeaningConfig(document.documentElement.dataset.meaningSearch);
const queryEmbedder = meaningConfig ? createQueryEmbedder(meaningConfig) : null;
const similarPassagesBtn = document.querySelector('#similar-passages');
const relatedLimit = 10;
const editReferences = document.querySelector('#edit-references');
const sermonMode = document.querySelector('#sermon-mode');
const clearPassages = document.querySelector('#clear-passages');
const historyList = document.querySelector('#history-list');
const historyStatus = document.querySelector('#history-status');
const clearSelected = document.querySelector('#clear-selected');
const clearAll = document.querySelector('#clear-all');
const historyPages = document.querySelectorAll('.history-pages');
const historyDialog = document.querySelector('#history-dialog');
const settingsDialog = document.querySelector('#settings-dialog');
const wordDialog = document.querySelector('#word-dialog');
const wordForm = document.querySelector('#word-form');
const wordContext = document.querySelector('#word-context');
const wordStatus = document.querySelector('#word-status');
const wordDetails = document.querySelector('#word-details');
const wordOccurrences = document.querySelector('#word-occurrences');
const wordOccurrencesContext = document.querySelector('#word-occurrences-context');
const wordOccurrencesStatus = document.querySelector('#word-occurrences-status');
const wordOccurrencesTable = document.querySelector('#word-occurrences-table');
const occurrenceResults = document.querySelector('#occurrence-results');
const occurrenceResultsContext = document.querySelector('#occurrence-results-context');
const occurrenceResultsStatus = document.querySelector('#occurrence-results-status');
const occurrenceResultsList = document.querySelector('#occurrence-results-list');
const occurrenceResultsPages = occurrenceResults.querySelector('.occurrence-pages');
const manageList = document.querySelector('#manage-list');
const manageStatus = document.querySelector('#manage-status');
const undoDelete = document.querySelector('#undo-delete');
const clearHistory = document.querySelector('#clear-history');
const lookupBar = document.querySelector('.lookup-bar');
const lookupMini = document.querySelector('#lookup-mini');
const miniExpandBtn = document.querySelector('#mini-expand');
const miniModeBadge = document.querySelector('#mini-mode-badge');
const miniQuery = document.querySelector('#mini-query');
const preferences = document.querySelector('#preferences');
const preferenceControls = preferences.querySelectorAll('select, input[type="range"], input[type="checkbox"]');
const themeOptions = preferences.querySelectorAll('input[name="theme"]');
const selectionModeOptions = preferences.querySelectorAll('input[name="selectionMode"]');
const preferenceKey = 'scripture-reader-preferences';
const datasetKey = 'scripture-reader-dataset';
const root = document.documentElement;

const pageSize = 25;
let page = 0;
let db;
let busy = false;
// Modules can't assign `busy` directly.
const setBusy = (value) => { busy = value; };
// The book and chapter that shorthand such as `:18` refers to.
let lastReference;
const passageReferences = new WeakMap();
let deletedEntry;
let historyEntries = new Map();
let showOriginal = true;
let showInterlinear = false;
let interlinearMode = 'gloss';
let selectionMode = 'prepend';
let pickerBubbleScale = 1;
let entryMode = 'reference';
let activeSearch;
let crossSearchRequest;
const originalLines = new WeakMap();
// Each verse row keeps its English texts and search highlights so it can re-render when translations change.
const englishRows = new WeakMap();
const interlinearChapters = new Map();
const alignmentTriggers = new WeakMap();
let toolbarCollapsed = false;
let scrollLockUntil = 0;
let lastScrollY = window.scrollY;
let scrollDelta = 0;

function selectionModeVerb() {
  if (entryMode !== 'reference') return 'Go';
  if (selectionMode === 'append') return 'Append';
  if (selectionMode === 'replace') return 'Replace';
  return 'Prepend';
}

function autoSizeReferences() {
  input.style.height = 'auto';
  if (input.value) input.style.height = input.scrollHeight + 'px';
}

function syncMiniBar(overrideQuery) {
  const modeLabel = entryMode === 'cross' ? 'Cross' : entryMode === 'search' ? 'Text' : 'Ref';
  miniModeBadge.textContent = modeLabel;
  const text = (overrideQuery ?? input.value).replace(/\s+/g, ' ').trim();
  miniQuery.textContent = text || input.placeholder;
}

function syncClearReferences() {
  clearReferencesBtn.hidden = input.value.length === 0;
  autoSizeReferences();
  syncMiniBar();
}

function setSearchHelpOpen(open) {
  searchHelpPopover.hidden = !open;
  toggleSearchHelpBtn.setAttribute('aria-expanded', String(open));
}

function setEntryMode(mode) {
  entryMode = mode;
  const searching = mode !== 'reference';
  const cross = mode === 'cross';
  entryModeSelect.value = mode;
  entryLabel.textContent = cross ? 'Cross-language query' : searching ? primaryTranslation() + ' text' : 'Bible references';
  input.placeholder = cross ? 'WLC:@H7225 AND NAS95:beginning' : searching ? 'e.g. "light shines"' : 'John 3; Gen 1:1–3';
  input.enterKeyHint = searching ? 'search' : 'go';
  if (searching) {
    input.setAttribute('aria-describedby', searchHelp.id);
  } else {
    input.removeAttribute('aria-describedby');
    setSearchHelpOpen(false);
  }
  clearReferencesBtn.setAttribute('aria-label', searching ? 'Clear search text' : 'Clear references');
  clearReferencesBtn.title = clearReferencesBtn.getAttribute('aria-label');
  submit.textContent = searching ? 'Search' : 'Go';
  searchBook.hidden = !searching;
  toggleSearchHelpBtn.hidden = !searching;
  searchHelp.textContent = cross
    ? 'Same verse. Try GNT:(@πιστεύω >2 @εἰς) AND NAS95:"believe in".'
    : 'Use double quotes for a phrase.';
  editReferences.textContent = searching ? 'Edit search' : 'Edit';
  syncMiniBar();
  // The query model loads quietly once the reader turns to text search, unless they asked the
  // browser to save data, in which case it loads with the first search.
  if (mode === 'search' && !navigator.connection?.saveData) queryEmbedder?.preload();
}

function applyPreferences() {
  const values = Object.fromEntries([...preferenceControls].map((control) => [
    control.name, control.type === 'checkbox' ? control.checked : control.value,
  ]));
  clearPassages.hidden = !values.sermonMode;
  const theme = preferences.querySelector('input[name="theme"]:checked').value;
  selectionMode = preferences.querySelector('input[name="selectionMode"]:checked')?.value || 'prepend';
  pickerBubbleScale = Number(values.pickerBubbleSize) / 100;
  root.dataset.theme = theme;
  root.style.setProperty('--verse-size', values.verseSize + 'px');
  root.style.setProperty('--verse-spacing', values.verseSpacing + 'px');
  root.style.setProperty('--english-font', values.englishFont);
  root.style.setProperty('--hebrew-font', values.hebrewFont);
  root.style.setProperty('--greek-font', values.greekFont);
  root.style.setProperty('--picker-bubble-scale', pickerBubbleScale);
  document.querySelector('#size-value').value = values.verseSize + ' px';
  document.querySelector('#spacing-value').value = values.verseSpacing + ' px';
  document.querySelector('#picker-bubble-value').value = values.pickerBubbleSize + '%';
  results.toggleAttribute('data-hide-original', !showOriginal);
  const viewMode = !showOriginal ? 'en' : showInterlinear ? 'int' : 'orig';
  for (const button of viewModeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.viewMode === viewMode));
  }
  interlinearEnglish.value = interlinearMode;
  const differences = values.highlightDifferences === true;
  if (differences !== highlightDifferences) {
    highlightDifferences = differences;
    refreshEnglish();
  }
  refreshInterlinear();
  return {
    ...values, theme, selectionMode, showOriginal, showInterlinear, interlinearMode,
    translationOrder: translationChoice.order, translations: translationChoice.selected,
  };
}

function restorePreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey)) ?? {};
    showOriginal = saved.showOriginal !== false;
    showInterlinear = saved.showInterlinear === true;
    interlinearMode = alignmentRelease && saved.interlinearMode === 'nas95' ? 'nas95' : 'gloss';
    translationChoice = normalizeTranslationChoice({ order: saved.translationOrder, selected: saved.translations }, translationIds);
    for (const option of themeOptions) {
      if (option.value === saved.theme) option.checked = true;
    }
    for (const option of selectionModeOptions) {
      if (option.value === saved.selectionMode) option.checked = true;
    }
    for (const control of preferenceControls) {
      const value = saved[control.name];
      if (control.type === 'checkbox') {
        control.checked = value === true;
      } else if (control.type === 'range') {
        const size = Number(value);
        if (size >= Number(control.min) && size <= Number(control.max)) control.value = value;
      } else if ([...control.options].some((option) => option.value === value)) {
        control.value = value;
      }
    }
  } catch {
    // Default values remain available when storage is blocked.
  }
  renderTranslationControls();
  applyPreferences();
}

function savePreferences() {
  const values = applyPreferences();
  try {
    localStorage.setItem(preferenceKey, JSON.stringify(values));
  } catch {
    document.querySelector('#settings-status').textContent = 'Preferences could not be saved in this browser.';
  }
  if (typeof pickerState !== 'undefined') {
    updatePickerUI();
    if (pickerState.wheel?.mode === 'verse') syncVerseWheelVisuals(pickerState.wheel);
  }
}

syncClearReferences();
preferences.addEventListener('input', savePreferences);
for (const button of viewModeButtons) {
  button.addEventListener('click', () => {
    const mode = button.dataset.viewMode;
    showOriginal = mode !== 'en';
    showInterlinear = mode === 'int';
    savePreferences();
  });
}
interlinearEnglish.addEventListener('change', () => {
  interlinearMode = interlinearEnglish.value;
  savePreferences();
});
for (const container of document.querySelectorAll('[data-translation-list]')) {
  container.addEventListener('change', changeTranslations);
  container.addEventListener('click', (event) => {
    if (event.target.closest('[data-translation-move]')) changeTranslations(event);
  });
}
document.querySelector('#translation-credits').replaceChildren(...translationList.map(({ id, name, url, credit }) => {
  const item = element('li', (credit ?? name ?? id) + ' ');
  if (url) {
    const link = element('a', 'About the ' + id);
    link.href = url;
    item.append(link);
  }
  return item;
}));
const translationPopover = document.querySelector('#translation-popover');
translationPopover.addEventListener('toggle', (event) => {
  if (event.newState !== 'open') return;
  const anchor = document.querySelector('#open-translations').getBoundingClientRect();
  const left = Math.min(anchor.left, window.innerWidth - translationPopover.offsetWidth - 8);
  translationPopover.style.top = anchor.bottom + 4 + 'px';
  translationPopover.style.left = Math.max(8, left) + 'px';
});
new MutationObserver(refreshInterlinear).observe(results, { childList: true });

function updateLookupHeight() {
  root.style.setProperty('--lookup-height', lookupBar.offsetHeight + 'px');
}

function setToolbarCollapsed(collapsed) {
  if (toolbarCollapsed === collapsed) return;
  toolbarCollapsed = collapsed;
  lookupBar.toggleAttribute('data-collapsed', collapsed);
  lookupMini.hidden = !collapsed;
  if (collapsed) setSearchHelpOpen(false);
  scrollLockUntil = performance.now() + 260;
  scrollDelta = 0;
  updateLookupHeight();
}

function canCollapseToolbar() {
  if (typeof pickerState !== 'undefined' && pickerState.open) return false;
  if (lookupBar.contains(document.activeElement)) return false;
  if (historyDialog.open || settingsDialog.open || wordDialog.open || wordOccurrences.open) return false;
  return document.documentElement.scrollHeight - window.innerHeight >= 140;
}

window.addEventListener('scroll', () => {
  const y = window.scrollY;
  const dy = y - lastScrollY;
  lastScrollY = y;
  if (performance.now() < scrollLockUntil) return;
  if (y <= 16) {
    scrollDelta = 0;
    setToolbarCollapsed(false);
    return;
  }
  if ((dy > 0 && scrollDelta < 0) || (dy < 0 && scrollDelta > 0)) scrollDelta = 0;
  scrollDelta += dy;
  if (scrollDelta > 40 && y > 80 && canCollapseToolbar()) {
    setToolbarCollapsed(true);
  } else if (scrollDelta < -24) {
    setToolbarCollapsed(false);
  }
}, { passive: true });

miniExpandBtn.addEventListener('click', () => {
  setToolbarCollapsed(false);
  input.focus();
});

new ResizeObserver(updateLookupHeight).observe(lookupBar);

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('scripture-reader', 5);
    let blocked = false;
    request.onupgradeneeded = ({ oldVersion }) => {
      const database = request.result;
      if (oldVersion === 0) {
        const history = database.createObjectStore('history', { keyPath: 'label' });
        history.createIndex('requested', 'requested');
        database.createObjectStore('passages');
      } else if (oldVersion < 4) {
        // Older caches hold only NASB text (or BSB, or lack the Septuagint). Keep the references in history.
        request.transaction.objectStore('passages').clear();
      }
      // Highlights and bookmarks, keyed by `book:chapter:verse`. Clearing history or the cache leaves them.
      if (oldVersion < 5) database.createObjectStore('annotations', { keyPath: 'ref' });
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Close other Scripture Reader tabs and reload to update the cache.'));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function write(storeName, update) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    update(tx.objectStore(storeName));
  });
}


async function rememberSearch(mode, query, book) {
  if (!db) return;
  const normalized = normalizeQuery(query);
  try {
    await write('history', (store) => store.put({
      label: [mode, book || '', normalized].join('|'), mode, query: normalized, book: book || '', requested: Date.now(),
    }));
    page = 0;
    historyStatus.textContent = '';
    if (!deletedEntry) manageStatus.textContent = '';
    await refreshHistory();
  } catch {
    // Search still works when history storage is unavailable.
  }
}

function historyPage() {
  const tx = db.transaction(['history', 'passages']);
  const cache = tx.objectStore('passages');
  const request = tx.objectStore('history').index('requested').openCursor(null, 'prev');
  const entries = [];
  let skip = page * pageSize;
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error);
    tx.onabort = () => reject(tx.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || entries.length > pageSize) {
        resolve(entries);
        return;
      }
      if (skip) {
        cursor.advance(skip);
        skip = 0;
        return;
      }
      const entry = cursor.value;
      if (entry.mode) {
        entries.push({ ...entry, cached: false });
        cursor.continue();
        return;
      }
      const key = cache.getKey(entry.label);
      key.onsuccess = () => {
        entries.push({ ...entry, cached: key.result !== undefined });
        cursor.continue();
      };
    };
  });
}

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function setControls() {
  if (!busy && urlPending) {
    queueMicrotask(() => {
      if (urlPending && !busy) applyUrl();
    });
  }
  submit.disabled = busy;
  clearReferencesBtn.disabled = busy;
  entryModeSelect.disabled = busy;
  searchBook.disabled = busy;
  backToSearch.disabled = busy;
  backToCrossReferences.disabled = busy;
  searchPrevious.disabled = busy || !activeSearch || activeSearch.page === 1;
  searchNext.disabled = busy || !activeSearch || activeSearch.page * activeSearch.pageSize >= activeSearch.total;
  for (const button of results.querySelectorAll('button[data-search-match], button[data-related-match], button[data-expand-kind]')) {
    button.disabled = busy;
  }
  openPickerBtn.disabled = busy;
  pickerRangeModeBtn.disabled = busy;
  pickerWholeChapterBtn.disabled = busy;
  pickerCommitBtn.disabled = busy;
  for (const control of historyList.querySelectorAll('button, input')) control.disabled = busy;
  for (const control of historyList.querySelectorAll('input[data-uncached]')) control.disabled = true;
  clearSelected.disabled = busy || !historyList.querySelector('input:checked');
  clearAll.disabled = busy || clearAll.dataset.empty === 'true' || !db;
  undoDelete.hidden = !deletedEntry;
  undoDelete.disabled = busy;
  clearHistory.disabled = busy || clearHistory.dataset.empty !== 'false' || !db;
  for (const button of manageList.querySelectorAll('button')) button.disabled = busy;
  for (const pages of historyPages) {
    pages.firstElementChild.disabled = busy || page === 0;
    pages.lastElementChild.disabled = busy || pages.hidden || pages.dataset.more !== 'true';
  }
}

async function refreshHistory() {
  let entries = await historyPage();
  if (page && !entries.length) {
    page = 0;
    entries = await historyPage();
  }
  const total = await requestResult(db.transaction('passages').objectStore('passages').count());
  for (const pages of historyPages) {
    pages.dataset.more = String(entries.length > pageSize);
    pages.hidden = page === 0 && entries.length <= pageSize;
  }
  clearAll.dataset.empty = String(total === 0);
  clearHistory.dataset.empty = String(!entries.length);
  const rows = [];
  const manageRows = [];
  historyEntries = new Map();
  for (const entry of entries.slice(0, pageSize)) {
    const { label, cached, mode } = entry;
    const text = historyText(entry);
    historyEntries.set(label, entry);
    const row = element('li');
    const button = element('button', text);
    button.type = 'button';
    button.dataset.history = label;
    if (mode) {
      row.append(element('span'), button, element('small', mode === 'cross' ? 'Cross search' : 'Text search'));
    } else {
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.value = label;
      checkbox.setAttribute('aria-label', 'Select ' + label);
      if (!cached) checkbox.dataset.uncached = '';
      row.append(checkbox, button, element('small', cached ? 'Cached' : 'Uncached'));
    }
    rows.push(row);
    const manageRow = element('li');
    const remove = element('button', 'Delete');
    remove.type = 'button';
    remove.dataset.remove = label;
    remove.setAttribute('aria-label', 'Delete ' + text + ' from history');
    manageRow.append(element('span', text), remove);
    manageRows.push(manageRow);
  }
  historyList.replaceChildren(...rows);
  manageList.replaceChildren(...manageRows);
  if (!rows.length) {
    if (!historyStatus.textContent) historyStatus.textContent = 'No references yet.';
    if (!manageStatus.textContent) manageStatus.textContent = 'No references yet.';
  }
  setControls();
}

initInterlinear();

function renderOriginalLine(bookId, verse, offsets = {}) {
  const line = element('div', undefined, 'original-line');
  if (bookId <= oldTestamentBookCount) {
    line.classList.add('original-pair');
    const lxx = element('abbr', 'LXX', 'edition-label');
    lxx.title = 'Septuagint';
    line.append(
      element('span', 'Hebrew', 'edition-label'),
      originalText(verse.original, 'WLC', bookId, verse, offsets.WLC),
      lxx, originalText(verse.lxx, 'LXX', bookId, verse, offsets.LXX),
    );
  } else {
    line.append(originalText(verse.original, 'GNT', bookId, verse, offsets.GNT));
  }
  return line;
}

function appendHighlightedText(node, text, highlights, className = 'word-match') {
  let previous = 0;
  for (const [start, end] of highlights) {
    node.append(text.slice(previous, start), element('mark', text.slice(start, end), className));
    previous = end;
  }
  node.append(text.slice(previous));
}

// Search matches and translation differences can overlap, so each run of text gets the marks
// that cover it, with a search match nested inside a difference.
function appendMarkedText(node, text, searchRanges, differenceRanges) {
  const covers = (ranges, start) => ranges.some(([from, to]) => from <= start && start < to);
  const bounds = [...new Set([0, text.length, ...searchRanges.flat(), ...differenceRanges.flat()])]
    .filter((bound) => bound >= 0 && bound <= text.length).sort((a, b) => a - b);
  for (let index = 0; index < bounds.length - 1; index++) {
    const [start, end] = [bounds[index], bounds[index + 1]];
    let part = text.slice(start, end);
    if (covers(searchRanges, start)) part = element('mark', part, 'word-match');
    if (covers(differenceRanges, start)) {
      const previous = node.lastChild;
      // Keep one difference mark when a search match splits it.
      const difference = previous?.matches?.('mark.translation-diff') && start > 0 && covers(differenceRanges, start - 1)
        ? previous : node.appendChild(element('mark', undefined, 'translation-diff'));
      difference.append(part);
      continue;
    }
    node.append(part);
  }
}

function verseLabel(bookId, chapter, start, end = start) {
  return books[bookId - 1][1] + ' ' + chapter + ':' + start + (end > start ? '–' + end : '');
}

function searchWordOffsets(match, display) {
  const offsets = {};
  for (const corpus of ['WLC', 'LXX', 'GNT']) {
    const field = corpus === 'LXX' ? 'lxx' : 'original';
    if (match.editions?.[corpus] && match[field] === display[field]) {
      offsets[corpus] = new Set(match.editions[corpus].offsets);
    }
  }
  return offsets;
}

// The NAS95 interlinear needs a NASB line. Tagged passages decide for themselves, so the
// option follows the passages on screen, or the selection when none are shown.
function nasbOnScreen() {
  const passages = [...results.querySelectorAll('.passage')];
  if (!passages.length) return translationChoice.selected.includes('NASB');
  return passages.some((passage) => passageTranslations(passage).includes('NASB'));
}

// Tagged passages keep their own translations. Others follow the current selection.
function passageTranslations(passage) {
  return passage?.dataset.translations?.split(' ') ?? translationChoice.selected;
}

// Chapter responses map translation IDs to text. Older single-string values are NASB.
function englishTexts(verse) {
  if (typeof verse.english === 'string') return { NASB: verse.english };
  return verse.english ?? {};
}

function searchMatchRanges(match, english) {
  if (match.editions) {
    return match.editions.NAS95 && english.NASB === match.text ? { NASB: match.editions.NAS95.ranges } : undefined;
  }
  const edition = match.edition ?? 'NASB';
  return english[edition] && english[edition] === match.text ? { [edition]: match.highlights ?? [] } : undefined;
}

function translationLabel(id) {
  const label = element('abbr', id, 'translation-label');
  label.title = translationInfo.get(id)?.name ?? id;
  return label;
}

// One line per shown translation. With "Highlight differences" on, words that differ from the
// primary (first) line are marked in the other lines.
function renderEnglish(row) {
  const { english, searchRanges, translations } = englishRows.get(row);
  const shown = translations ?? translationChoice.selected;
  const showLabels = Boolean(translations) || shown.length > 1;
  const primaryText = english[shown[0]];
  const group = element('div', undefined, 'english-group');
  for (const id of shown) {
    const line = element('div', undefined, 'english-line');
    const text = english[id];
    const paragraph = element('p', undefined, 'english');
    paragraph.dataset.translation = id;
    if (!text) {
      paragraph.append(element('span', 'Not in the ' + id + ' text.', 'missing'));
    } else {
      const differences = highlightDifferences && id !== shown[0] && primaryText
        ? differingRanges(primaryText, text) : [];
      appendMarkedText(paragraph, text, searchRanges?.[id] ?? [], differences);
    }
    if (showLabels) line.append(translationLabel(id));
    line.append(paragraph);
    group.append(line);
  }
  return group;
}

function renderReaderTranslations() {
  const heading = document.querySelector('#reader-translations');
  const { selected } = translationChoice;
  heading.replaceChildren();
  selected.forEach((id, index) => {
    const { name, url } = translationInfo.get(id) ?? {};
    const link = element('a', undefined, 'translation');
    if (url) link.href = url;
    link.title = name ?? id;
    if (selected.length === 1 && name) {
      link.append(element('span', name, 'lbl-wide'), element('span', id, 'lbl-compact'));
    } else {
      link.textContent = id;
    }
    if (index) heading.append(' · ');
    heading.append(link);
  });
  const button = document.querySelector('#open-translations');
  button.textContent = selected[0] + (selected.length > 1 ? ' +' + (selected.length - 1) : '');
  button.setAttribute('aria-label', 'English translations: ' + selected.join(', '));
  button.title = button.getAttribute('aria-label');
}

function refreshEnglish() {
  for (const row of results.querySelectorAll('.verse')) {
    if (englishRows.has(row)) row.querySelector(':scope > .english-group')?.replaceWith(renderEnglish(row));
  }
  renderReaderTranslations();
  syncCrossReferenceTranslation();
}

// The Settings list (with reordering) and the toolbar popover share one selection.
function renderTranslationControls() {
  const focused = document.activeElement;
  const focusKey = focused?.dataset?.translationToggle ? '[data-translation-toggle="' + focused.dataset.translationToggle + '"]'
    : focused?.dataset?.translationMove ? '[data-translation-move="' + focused.dataset.translationMove + '"][data-step="' + focused.dataset.step + '"]'
      : null;
  const focusList = focused?.closest?.('[data-translation-list]');
  const { order, selected } = translationChoice;
  for (const list of document.querySelectorAll('[data-translation-list]')) {
    const withOrder = list.dataset.translationList === 'settings';
    list.replaceChildren(...order.map((id, index) => {
      const item = element('li');
      const label = element('label');
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.translationToggle = id;
      checkbox.checked = selected.includes(id);
      if (checkbox.checked && selected.length === 1) {
        checkbox.disabled = true;
        checkbox.title = 'At least one translation stays selected.';
      }
      const name = translationInfo.get(id)?.name ?? id;
      label.append(checkbox, element('span', id, 'translation-id'), element('span', name, 'translation-name'));
      item.append(label);
      if (withOrder) {
        for (const [step, symbol, direction] of [[-1, '↑', 'up'], [1, '↓', 'down']]) {
          const move = element('button', symbol, 'translation-move');
          move.type = 'button';
          move.dataset.translationMove = id;
          move.dataset.step = step;
          move.disabled = step < 0 ? index === 0 : index === order.length - 1;
          move.setAttribute('aria-label', 'Move ' + id + ' ' + direction);
          move.title = move.getAttribute('aria-label');
          item.append(move);
        }
      }
      return item;
    }));
  }
  if (focusKey && focusList) {
    const target = focusList.querySelector(focusKey);
    if (target && !target.disabled) target.focus();
    else focusList.querySelector('input:not(:disabled)')?.focus();
  }
  renderReaderTranslations();
}

function changeTranslations(event) {
  const toggle = event.target.closest('[data-translation-toggle]');
  const move = event.target.closest('[data-translation-move]');
  if (!toggle && !move) return;
  const order = [...translationChoice.order];
  const chosen = new Set(translationChoice.selected);
  if (toggle) {
    const id = toggle.dataset.translationToggle;
    if (toggle.checked) chosen.add(id);
    else if (chosen.size > 1) chosen.delete(id);
  } else {
    const index = order.indexOf(move.dataset.translationMove);
    const target = index + Number(move.dataset.step);
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
  }
  translationChoice = { order, selected: order.filter((id) => chosen.has(id)) };
  renderTranslationControls();
  if (entryMode === 'search') entryLabel.textContent = primaryTranslation() + ' text';
  savePreferences();
  refreshEnglish();
  document.querySelector('#translation-status').textContent =
    'Showing ' + translationChoice.selected.join(', ') + '. ' + primaryTranslation() + ' is primary.';
}

function toolButton(text, label, data) {
  const button = element('button', text);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  Object.assign(button.dataset, data);
  return button;
}

// The chapter before the passage's first chapter or after its last one, across books.
function neighborChapter({ bookId, spans }, step) {
  const chapter = step < 0 ? spans[0].startChapter - 1 : spans.at(-1).endChapter + 1;
  if (chapter >= 1 && chapter <= books[bookId - 1][2]) return { bookId, chapter };
  const book = books[bookId - 1 + step];
  return book && { bookId: bookId + step, chapter: step < 0 ? book[2] : 1 };
}

const chapterLabel = ({ bookId, chapter }) => books[bookId - 1][1] + ' ' + chapter;
// A stacked passage that already shows this range gives way to the one being read.
function removeStackedCopies(passage, label) {
  for (const other of results.querySelectorAll(':scope > .passage[data-lookup]')) {
    if (other === passage || other.dataset.lookup !== label) continue;
    if (activeCrossReferences && other.contains(activeCrossReferences.panel)) resetCrossReferenceView();
    other.remove();
  }
}

const lookupLabels = () => [...results.querySelectorAll(':scope > .passage[data-lookup]')].map((passage) => passage.dataset.lookup);

// Replace the passage with the neighboring chapter, keeping its translation tags.
async function showNeighborChapter(passage, step) {
  const current = passageReferences.get(passage);
  const target = current && neighborChapter(current, step);
  if (busy || !target) return;
  const reference = {
    bookId: target.bookId, label: chapterLabel(target), translations: current.translations,
    spans: [{ startChapter: target.chapter, start: 1, endChapter: target.chapter, end: null }],
  };
  busy = true;
  setControls();
  status.textContent = 'Loading ' + chapterLabel(target) + '…';
  try {
    const replacement = renderPassage(reference, await loadPassage(reference, new Map()));
    if (passage.hasAttribute('data-lookup')) {
      replacement.dataset.lookup = taggedLabel(reference);
      removeStackedCopies(passage, replacement.dataset.lookup);
    }
    if (activeCrossReferences && passage.contains(activeCrossReferences.panel)) resetCrossReferenceView();
    passage.replaceWith(replacement);
    lastReference = target;
    const labels = [...results.querySelectorAll(':scope > .passage [data-copy-link]')].map((button) => button.dataset.copyLink);
    recordUrl({ ref: labels.join('; ') });
    status.textContent = 'Showing ' + taggedLabel(reference) + '.';
    const button = replacement.querySelector('[data-chapter-step="' + step + '"]');
    (button.disabled ? replacement.querySelector(':scope > summary') : button).focus();
  } catch {
    status.textContent = 'Could not load ' + chapterLabel(target) + '. Try again.';
  } finally {
    busy = false;
    setControls();
  }
}

// Plain text for the clipboard: one block per translation, then each translation's credit.
function passageText(passage) {
  const reference = passageReferences.get(passage);
  const showChapter = passage.hasAttribute('data-cross-chapter');
  const numbers = !document.querySelector('#copy-without-numbers').checked;
  const rows = [...passage.querySelectorAll(':scope > .verse')].map((row) => {
    const [, chapter, verse] = row.dataset.interlinearRef.split(':');
    const originals = [...row.querySelectorAll('.original-line > .original')].map((line) => originalLines.get(line)?.text);
    return { number: showChapter ? chapter + ':' + verse : verse, english: englishRows.get(row).english, originals };
  });
  const block = (title, lines) => [reference.label + ' (' + title + ')', ...lines.filter(([, text]) => text)
    .map(([number, text]) => numbers ? number + ' ' + text : text)].join('\n');
  const ids = passageTranslations(passage);
  const blocks = ids.map((id) => block(id, rows.map(({ number, english }) => [number, english[id]])));
  if (document.querySelector('#copy-original').checked) {
    const editions = reference.bookId <= oldTestamentBookCount ? ['Hebrew', 'LXX'] : ['Greek'];
    blocks.push(...editions.map((edition, index) =>
      block(edition, rows.map(({ number, originals }) => [number, originals[index]]))));
  }
  const credits = ids.map((id) => translationInfo.get(id)?.credit).filter(Boolean);
  return [...blocks, credits.join('\n')].filter(Boolean).join('\n\n');
}

// The passage that arrow keys move: the one with focus, or else the last one in view.
function arrowKeyPassage() {
  const passages = [...results.querySelectorAll(':scope > .passage[open]')].filter((passage) => passageReferences.has(passage));
  const focused = passages.find((passage) => passage.contains(document.activeElement));
  if (focused) return focused;
  const top = lookupBar.getBoundingClientRect().bottom;
  const visible = passages.filter((passage) => {
    const { top: start, bottom } = passage.getBoundingClientRect();
    return bottom > top && start < window.innerHeight;
  });
  return visible.at(-1) ?? passages.at(-1);
}

function renderPassage(reference, verses, {
  occurrenceHighlights, searchMatch, targetRange, showChapter = verses[0].chapter !== verses.at(-1).chapter,
} = {}) {
  const { label, bookId, translations } = reference;
  const passage = element('details', undefined, 'passage');
  const summary = element('summary');
  summary.append(element('h3', taggedLabel(reference)));
  passage.open = true;
  passage.append(summary);
  passage.toggleAttribute('data-cross-chapter', showChapter);
  if (translations) passage.dataset.translations = translations.join(' ');
  if (reference.spans) {
    passageReferences.set(passage, reference);
    const tools = element('div', undefined, 'passage-tools');
    const target = (step) => neighborChapter(reference, step);
    const previous = toolButton('‹', 'Previous chapter', { chapterStep: '-1' });
    const next = toolButton('›', 'Next chapter', { chapterStep: '1' });
    previous.disabled = !target(-1);
    next.disabled = !target(1);
    if (target(-1)) previous.setAttribute('aria-label', 'Previous chapter: ' + chapterLabel(target(-1)));
    if (target(1)) next.setAttribute('aria-label', 'Next chapter: ' + chapterLabel(target(1)));
    const copy = toolButton('Copy', 'Copy the text of ' + taggedLabel(reference), { copyPassage: '' });
    const copyLink = toolButton('Link', 'Copy link to ' + taggedLabel(reference), { copyLink: taggedLabel(reference) });
    tools.append(previous, next, copy, copyLink);
    passage.append(tools);
  }
  passage.append(captureButton(label));

  for (const verse of verses) {
    const highlights = occurrenceHighlights?.byVerse.get(verse.chapter + ':' + verse.number);
    let offsets = highlights ? { [occurrenceHighlights.corpus]: highlights } : undefined;
    const row = element('div', undefined, 'verse');
    row.dataset.interlinearRef = [bookId, verse.chapter, verse.number].join(':');
    const english = englishTexts(verse);
    let searchRanges;
    const number = showChapter ? verse.chapter + ':' + verse.number : verse.number;
    const isSearchMatch = searchMatch?.chapter === verse.chapter && searchMatch.verse === verse.number;
    if (isSearchMatch || (targetRange?.chapter === verse.chapter &&
        verse.number >= targetRange.startVerse && verse.number <= targetRange.endVerse)) {
      row.classList.add('verse-target');
      row.tabIndex = -1;
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', verseLabel(bookId, verse.chapter, verse.number));
      if (isSearchMatch) {
        searchRanges = searchMatchRanges(searchMatch, english);
        if (searchMatch.editions) offsets = searchWordOffsets(searchMatch, verse);
      }
    }
    englishRows.set(row, { english, searchRanges, translations: translations ?? null });
    const marker = element('div', undefined, 'verse-marker');
    const crossReference = element('button', String(number), 'cross-reference-toggle');
    crossReference.type = 'button';
    crossReference.dataset.crossReference = [bookId, verse.chapter, verse.number].join('/');
    crossReference.title = 'Cross-references for ' + verseLabel(bookId, verse.chapter, verse.number);
    crossReference.setAttribute('aria-label', crossReference.title);
    crossReference.setAttribute('aria-expanded', 'false');
    if (verse.crossReferenceCounts) {
      setCrossReferenceTooltip(crossReference, verse.crossReferenceCounts);
    } else if (verse.crossReferenceCounts === undefined) {
      loadChapterCrossReferenceCounts(bookId + '/' + verse.chapter).then((counts) => {
        if (counts && !crossReference.hasAttribute('aria-description')) {
          setCrossReferenceTooltip(crossReference, counts[verse.number] ?? noCrossReferences);
        }
      });
    }
    marker.append(crossReference,
      captureButton(verseLabel(bookId, verse.chapter, verse.number), true));
    const mark = element('button', undefined, 'verse-mark');
    mark.type = 'button';
    mark.dataset.verseMark = verseLabel(bookId, verse.chapter, verse.number);
    mark.setAttribute('aria-haspopup', 'true');
    row.append(marker, renderEnglish(row),
      renderOriginalLine(bookId, verse, offsets), mark);
    showAnnotation(row);
    passage.append(row);
  }
  return passage;
}

const passageExpansions = new WeakMap();
const verseRef = (bookId, chapter, number) => [bookId, chapter, number].join(':');
const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');

async function attachPassageExpansion(passage, reference) {
  if (reference.spans.some((span) => span.end === null)) return;
  passageExpansions.set(passage, { reference, marked: false });
  try {
    await loadVerseCounts();
  } catch {
    return; // Without chapter lengths, the passage stays as requested.
  }
  if (passage.isConnected) renderExpansionControls(passage);
}

function renderExpansionControls(passage) {
  const { bookId, spans } = passageExpansions.get(passage).reference;
  for (const node of passage.querySelectorAll(':scope > .passage-expand')) node.remove();
  const rows = new Map([...passage.querySelectorAll(':scope > .verse')].map((row) => [row.dataset.interlinearRef, row]));
  const controls = expansionControls(spans, (chapter) => verseCounts[bookId - 1]?.[chapter - 1] ?? 0);
  for (const control of controls) {
    const { kind, chapter, from, to } = control;
    const anchor = rows.get(verseRef(bookId, chapter, kind === 'earlier' ? to + 1 : from - 1));
    if (!anchor) continue;
    const group = element('div', undefined, 'passage-expand');
    passage.insertBefore(group, kind === 'earlier' ? anchor : anchor.nextElementSibling);
    const count = to - from + 1;
    const range = verseLabel(bookId, chapter, from, to);
    const button = element('button', kind === 'earlier' ? '↑ ' + plural(count, 'earlier verse')
      : kind === 'later' ? '↓ ' + plural(count, 'more verse')
        : '↕ Fill in ' + (count === 1 ? 'verse ' + from : 'verses ' + from + '–' + to));
    button.type = 'button';
    button.dataset.expandKind = kind;
    button.title = (kind === 'fill' ? 'Fill in ' : 'Add ') + range;
    button.setAttribute('aria-label', button.title);
    button.disabled = busy;
    button.addEventListener('click', () => expandPassage(passage, control));
    group.append(button);
  }
}

async function expandPassage(passage, control) {
  const state = passageExpansions.get(passage);
  if (busy || !state) return;
  const { bookId, translations } = state.reference;
  const previousLabel = taggedLabel(state.reference);
  const next = { bookId, label: referenceLabel(bookId, control.spans), spans: control.spans, translations };
  const nextLabel = taggedLabel(next);
  const range = verseLabel(bookId, control.chapter, control.from, control.to);
  busy = true;
  setControls();
  status.textContent = 'Loading ' + range + '…';
  let verses;
  try {
    verses = await loadPassage(next, new Map());
  } catch {
    status.textContent = 'Could not load ' + range + '. Try again.';
    busy = false;
    setControls();
    return;
  }

  const rows = [...passage.querySelectorAll(':scope > .verse')];
  const shown = new Set(rows.map((row) => row.dataset.interlinearRef));
  const added = verses.filter((verse) => !shown.has(verseRef(bookId, verse.chapter, verse.number)));
  if (!state.marked) {
    for (const row of rows) row.classList.add('verse-requested');
    state.marked = true;
  }
  const anchorRef = verseRef(bookId, control.chapter, control.kind === 'earlier' ? control.to + 1 : control.from - 1);
  const anchor = rows.find((row) => row.dataset.interlinearRef === anchorRef);
  const anchorTop = anchor?.getBoundingClientRect().top;
  const position = (row) => row.dataset.interlinearRef.split(':').slice(1).map(Number);
  const newRows = added.length
    ? [...renderPassage(next, added, { showChapter: passage.hasAttribute('data-cross-chapter') })
      .querySelectorAll(':scope > .verse')]
    : [];
  for (const row of newRows) {
    const [chapter, number] = position(row);
    const following = rows.find((existing) => {
      const [existingChapter, existingNumber] = position(existing);
      return existingChapter > chapter || (existingChapter === chapter && existingNumber > number);
    });
    passage.insertBefore(row, following ?? null);
  }

  state.reference = next;
  passage.querySelector(':scope > summary h3').textContent = nextLabel;
  const capture = passage.querySelector(':scope > .notes-capture-passage');
  if (capture) {
    capture.dataset.notesCapture = next.label;
    capture.title = 'Add ' + next.label + ' to session';
    capture.setAttribute('aria-label', capture.title);
  }
  if (passage.hasAttribute('data-lookup')) {
    passage.dataset.lookup = nextLabel;
    removeStackedCopies(passage, nextLabel);
    // Expanding refines the same view, so it updates the URL without a new history entry.
    if (!activeSearch) history.replaceState(null, '', readerUrl({ ref: lookupLabels().join('; ') }));
  }
  const copyLink = passage.querySelector(':scope > .passage-tools [data-copy-link]');
  if (copyLink) {
    passageReferences.set(passage, next);
    copyLink.dataset.copyLink = nextLabel;
    copyLink.setAttribute('aria-label', 'Copy link to ' + nextLabel);
    copyLink.title = copyLink.getAttribute('aria-label');
    const copy = passage.querySelector(':scope > .passage-tools [data-copy-passage]');
    copy.setAttribute('aria-label', 'Copy the text of ' + nextLabel);
    copy.title = copy.getAttribute('aria-label');
  }
  renderExpansionControls(passage);
  if (anchor) {
    const shift = anchor.getBoundingClientRect().top - anchorTop;
    if (shift) window.scrollBy(0, shift);
  }
  const edge = control.kind === 'earlier' ? newRows[0]?.previousElementSibling : newRows.at(-1)?.nextElementSibling;
  const nextButton = edge?.classList.contains('passage-expand')
    ? edge.querySelector('[data-expand-kind="' + control.kind + '"]') : null;
  const focusTarget = nextButton ?? passage.querySelector(':scope > summary');
  refreshInterlinear();

  let storageError = !db;
  if (db) {
    try {
      const previous = await requestResult(db.transaction('history').objectStore('history').get(previousLabel));
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['history', 'passages'], 'readwrite');
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        const history = tx.objectStore('history');
        const cache = tx.objectStore('passages');
        // Keep the old entry while another passage on screen still shows that range.
        const stillShown = [...results.querySelectorAll(':scope > .passage')]
          .some((other) => {
            const reference = passageExpansions.get(other)?.reference;
            return reference && taggedLabel(reference) === previousLabel;
          });
        if (!stillShown) {
          history.delete(previousLabel);
          cache.delete(previousLabel);
        }
        history.put({ label: nextLabel, requested: previous?.requested ?? Date.now() });
        cache.put(verses, nextLabel);
      });
      await refreshHistory();
    } catch {
      storageError = true;
    }
  }
  status.textContent = 'Added ' + range + '.' + (storageError ? ' History or cache unavailable in this browser.' : '');
  busy = false;
  setControls();
  if (focusTarget.isConnected) focusTarget.focus({ preventScroll: true });
}

initWordDialogs();

async function showOccurrences(path, page = 1) {
  const target = parseOccurrencePath(path);
  if (!target) {
    status.textContent = 'Invalid occurrence link.';
    return;
  }
  if (busy) return;
  recordUrl({ occurrences: path, page });
  revealReader();
  resetCrossReferenceView();
  activeSearch = undefined;
  busy = true;
  setControls();
  passagesHeading.textContent = 'Passages';
  searchPages.hidden = true;
  backToSearch.hidden = true;
  results.replaceChildren();
  results.setAttribute('aria-busy', 'true');
  status.textContent = 'Loading matching verses…';
  passagesHeading.focus();
  try {
    const occurrences = await loadOccurrences(path, page);
    const { form, corpus, passages } = occurrences;
    if (!passages.length) {
      status.textContent = 'No matching verses in ' + (target.bookId ? books[target.bookId - 1][1] : 'this edition') + '.';
      return;
    }
    for (const { bookId, verses, byVerse } of passages) {
      const chapter = verses[0].chapter === verses.at(-1).chapter ? ' ' + verses[0].chapter : '';
      const label = books[bookId - 1][1] + chapter + ' · ' + form + ' · ' + target.scope;
      results.append(renderPassage({ bookId, label }, verses, { occurrenceHighlights: { corpus, byVerse } }));
    }
    syncMiniBar(target.bookId ? results.querySelector('h3').textContent : 'All books · ' + form + ' · ' + target.scope);
    status.textContent = occurrenceSummary(occurrences);
    if (occurrences.total > occurrences.pageSize) {
      const nav = occurrenceResultsPages.cloneNode(true);
      syncOccurrencePages(nav, occurrences);
      nav.addEventListener('click', (event) => {
        const pageStep = Number(event.target.closest('[data-occurrence-page]')?.dataset.occurrencePage);
        if (pageStep) showOccurrences(path, page + pageStep);
      });
      results.append(nav);
    }
  } catch {
    status.textContent = 'Could not load matching verses.';
    const retry = element('button', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => showOccurrences(path, page));
    results.append(retry);
  } finally {
    results.removeAttribute('aria-busy');
    busy = false;
    setControls();
  }
}

// The address bar holds the current lookup, search or occurrence list, so it can be shared,
// bookmarked, and stepped through with Back and Forward.
let restoringUrl = false;
let urlPending = false;

function readerUrl(params) {
  const url = new URL('/', location.href);
  for (const [name, value] of Object.entries(params)) {
    if (value && !(name === 'page' && value === 1)) url.searchParams.set(name, value);
  }
  return url;
}

function recordUrl(params) {
  if (restoringUrl) return;
  const url = readerUrl(params);
  if (url.href !== location.href) history.pushState(null, '', url);
}

function showStart() {
  lastReference = undefined;
  resetCrossReferenceView();
  activeSearch = undefined;
  passagesHeading.textContent = 'Passages';
  searchPages.hidden = true;
  backToSearch.hidden = true;
  editReferences.hidden = true;
  status.textContent = '';
  const prompt = element('p', 'Look up a reference to start reading.', 'empty');
  prompt.dataset.startScreen = '';
  results.replaceChildren(prompt, ...readingPlanCard());
  setEntryMode('reference');
  input.value = '';
  syncClearReferences();
}

function applyUrl() {
  if (busy) {
    urlPending = true;
    return;
  }
  urlPending = false;
  const params = new URLSearchParams(location.search);
  const page = /^\d{1,6}$/.test(params.get('page')) ? Math.max(1, Number(params.get('page'))) : 1;
  restoringUrl = true;
  try {
    closePicker();
    closePastSearches();
    if (params.has('occurrences')) {
      showOccurrences(params.get('occurrences'), page);
    } else if (params.has('similar') && queryEmbedder && /^\d{1,2}:\d{1,3}:\d{1,3}$/.test(params.get('similar'))) {
      const [bookId, chapter, verse] = params.get('similar').split(':').map(Number);
      if (books[bookId - 1]) showSimilarPassages(params.get('similar'), verseLabel(bookId, chapter, verse));
      else showStart();
    } else if (params.has('ref')) {
      setEntryMode('reference');
      input.value = params.get('ref');
      syncClearReferences();
      syncMiniBar(input.value);
      runLookup(input.value);
    } else if (params.has('q')) {
      const mode = params.get('mode') === 'cross' ? 'cross' : 'search';
      const book = books[Number(params.get('book')) - 1] ? params.get('book') : '';
      const edition = translationIds.includes(params.get('edition')) ? params.get('edition') : undefined;
      const query = params.get('q');
      setEntryMode(mode);
      input.value = query;
      searchBook.value = book;
      syncClearReferences();
      syncMiniBar(query);
      runSearch({ query: mode === 'cross' ? query : query.trim(), book, page, mode, edition });
    } else {
      showStart();
    }
  } finally {
    restoringUrl = false;
  }
}

window.addEventListener('popstate', applyUrl);

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = message;
  } catch {
    status.textContent = 'Could not copy. This browser blocked access to the clipboard.';
  }
}

// A failed fetch that never reached the server gets a message about the connection.
function connectionMessage(error, detail) {
  if (navigator.onLine === false) return 'You’re offline. ' + detail;
  if (error instanceof TypeError) return 'Could not reach the server. ' + detail;
}

function focusReader(target = passagesHeading) {
  updateLookupHeight();
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start' });
}

initCrossReferencePanel();

function renderMatchList(matches, { matchAttribute, edition, mode }) {
  const list = element('ul', undefined, 'search-matches');
  matches.forEach((match, index) => {
    const { bookId, chapter, verse, text, highlights, original, lxx, editions } = match;
    const item = element('li', undefined, 'search-match');
    item.dataset.interlinearRef = [bookId, chapter, verse].join(':');
    const reference = element('button', books[bookId - 1][1] + ' ' + chapter + ':' + verse);
    reference.type = 'button';
    reference.setAttribute(matchAttribute, index);
    const verseText = element('p', undefined, 'english');
    if (text) appendHighlightedText(verseText, text, highlights ?? editions?.NAS95?.ranges ?? []);
    else verseText.append(element('span', 'Not in the ' + (mode === 'cross' ? 'NASB' : edition) + ' text.', 'missing'));
    item.append(reference, captureButton(reference.textContent, true));
    if (editions) item.append(element('span', 'Matches in ' + Object.keys(editions).join(', '), 'matching-editions muted'));
    item.append(verseText, renderOriginalLine(bookId, { chapter, number: verse, original, lxx }, searchWordOffsets(match, match)));
    showAnnotation(item);
    list.append(item);
  });
  return list;
}

function renderSearchResults() {
  const { edition, mode, book, page, pageSize, total, matches, selected, label } = activeSearch;
  const similar = mode === 'similar';
  passagesHeading.textContent = similar ? 'Similar passages' : 'Search results';
  backToSearch.hidden = true;
  searchPages.hidden = similar || total <= pageSize;
  results.replaceChildren();

  if (similar) {
    status.textContent = total === 0 ? 'No passages found similar to ' + label
      : plural(total, 'passage') + ' similar in meaning to ' + label;
  } else {
    const searchLabel = mode === 'cross' ? 'Cross-language' : edition;
    const scope = book ? searchLabel + ' · ' + books[Number(book) - 1][1] : searchLabel;
    const pageCount = Math.ceil(total / pageSize);
    status.textContent = (total === 0 ? 'No matching verses' : total.toLocaleString() +
      (total === 1 ? ' matching verse' : ' matching verses')) + ' · ' + scope +
      (pageCount > 1 ? ' · Page ' + page + ' of ' + pageCount : '');
  }
  const list = matches.length ? renderMatchList(matches, { matchAttribute: 'data-search-match', edition, mode }) : null;
  if (list) results.append(list);
  // Exact keyword results stay on top. Verses related in meaning follow on the first page.
  const related = queryEmbedder && mode === 'search' && page === 1 ? renderRelatedSection(activeSearch) : null;
  if (related) results.append(related);
  if (selected?.related !== undefined) {
    focusReader(related?.querySelectorAll('.search-match')[selected.related]?.firstElementChild);
  } else {
    focusReader(list?.children[selected]?.firstElementChild);
  }
}

function renderRelatedSection(search) {
  const section = element('section', undefined, 'meaning-results');
  const heading = element('h3', 'Related in meaning');
  heading.id = 'meaning-results-heading';
  section.setAttribute('aria-labelledby', heading.id);
  const note = element('p', undefined, 'muted meaning-status');
  note.setAttribute('role', 'status');
  section.append(heading, note);
  const show = (matches) => {
    note.textContent = matches.length ? '' : 'No other verses stood out.';
    note.hidden = matches.length > 0;
    if (matches.length) {
      section.append(renderMatchList(matches, { matchAttribute: 'data-related-match', edition: search.edition, mode: 'search' }));
    }
  };
  if (search.related) {
    show(search.related);
  } else {
    // Keyword results are already on screen. This waits for the model if it is still loading.
    note.textContent = queryEmbedder.loaded ? 'Finding verses related in meaning…'
      : 'Finding verses related in meaning. The first time on a device, this downloads a small model (about 23 MB).';
    loadRelated(search).then((error) => {
      if (activeSearch !== search || !section.isConnected) return;
      if (error) note.textContent = error;
      else show(search.related);
    });
  }
  return section;
}

// Resolves with an error message, or with nothing once `search.related` holds the matches.
async function loadRelated(search) {
  try {
    const vector = await queryEmbedder.embed(search.query);
    if (!vector) throw new Error('Empty query vector');
    const params = new URLSearchParams({ v: vector, limit: relatedLimit, edition: search.edition });
    if (search.book) params.set('book', search.book);
    const shown = search.matches.map(({ bookId, chapter, verse }) => [bookId, chapter, verse].join(':'));
    if (shown.length) params.set('exclude', shown.join(','));
    const response = await fetch('/api/meaning-search?' + params, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error('Meaning search failed');
    search.related = (await response.json()).matches;
  } catch (error) {
    return connectionMessage(error, 'Related verses need a connection.') ??
      'Could not find related verses. The meaning model may still be loading. Search again to try again.';
  }
}

async function showSimilarPassages(ref, label) {
  if (busy || !queryEmbedder) return;
  const [bookId, chapter, verse] = ref.split(':').map(Number);
  recordUrl({ similar: ref });
  revealReader();
  resetCrossReferenceView();
  activeSearch = undefined;
  busy = true;
  setControls();
  passagesHeading.textContent = 'Similar passages';
  backToSearch.hidden = true;
  searchPages.hidden = true;
  editReferences.hidden = false;
  results.replaceChildren();
  results.setAttribute('aria-busy', 'true');
  status.textContent = 'Finding passages similar to ' + label + '…';
  focusReader();
  try {
    const params = new URLSearchParams({ limit: 20, edition: primaryTranslation() });
    const response = await fetch('/api/similar/' + [bookId, chapter, verse].join('/') + '?' + params,
      { signal: AbortSignal.timeout(12000) });
    if (response.status === 404) {
      status.textContent = label + ' has no meaning data, so similar passages aren’t available for it.';
      return;
    }
    if (!response.ok) throw new Error('Similar passages failed');
    const data = await response.json();
    activeSearch = { ...data, mode: 'similar', label, query: '', book: '', page: 1, pageSize: data.matches.length,
      total: data.matches.length };
    renderSearchResults();
  } catch (error) {
    status.textContent = connectionMessage(error, 'Similar passages need a connection.') ??
      'Could not find similar passages. Try again.';
  } finally {
    results.removeAttribute('aria-busy');
    busy = false;
    setControls();
  }
}

async function runSearch({ query, book, page = 1, mode = 'search', edition = primaryTranslation() }, paging = false) {
  if (busy) return;
  if (query.trim()) recordUrl({ q: query, mode: mode === 'cross' ? 'cross' : 'text', book, edition: mode === 'cross' ? '' : edition, page });
  revealReader();
  resetCrossReferenceView();
  if (!paging) {
    activeSearch = undefined;
    results.replaceChildren();
    searchPages.hidden = true;
  }
  busy = true;
  setControls();
  passagesHeading.textContent = 'Search results';
  backToSearch.hidden = true;
  editReferences.hidden = false;
  results.setAttribute('aria-busy', 'true');
  const cross = mode === 'cross';
  const controller = cross ? new AbortController() : null;
  crossSearchRequest = controller;
  status.textContent = cross ? 'Searching Bible editions…' : 'Searching the ' + edition + '…';
  focusReader();
  try {
    const limit = cross ? 1000 : 300;
    if (query.length > limit) {
      status.textContent = 'Enter up to ' + limit.toLocaleString() + ' characters.';
      return;
    }
    const params = new URLSearchParams({ q: query, page });
    if (book) params.set('book', book);
    if (!cross) params.set('edition', edition);
    const timeout = AbortSignal.timeout(12000);
    const signal = controller ? AbortSignal.any([timeout, controller.signal]) : timeout;
    const response = await fetch((cross ? '/api/cross-search?' : '/api/search?') + params, { signal });
    if (response.status === 400 || (cross && response.status === 503)) {
      const { error, field, offset } = await response.json();
      status.textContent = field === 'q' ? error + ' (Character ' + (offset + 1) + ')' : error;
      return;
    }
    if (!response.ok) throw new Error('Search failed');
    const data = await response.json();
    if (controller?.signal.aborted) return;
    activeSearch = { ...data, query, book, mode };
    renderSearchResults();
    if (!paging) rememberSearch(mode, query, book);
  } catch (error) {
    status.textContent = controller?.signal.aborted
      ? 'Search cancelled. Submit the updated query.'
      : connectionMessage(error, 'Search needs a connection.') ?? 'Could not search the Bible database. Try again.';
  } finally {
    crossSearchRequest = null;
    results.removeAttribute('aria-busy');
    busy = false;
    setControls();
  }
}

async function openSearchMatch(button) {
  const related = button.hasAttribute('data-related-match');
  const index = Number(related ? button.dataset.relatedMatch : button.dataset.searchMatch);
  const match = related ? activeSearch?.related?.[index] : activeSearch?.matches[index];
  if (busy || !match) return;
  busy = true;
  setControls();
  results.setAttribute('aria-busy', 'true');
  status.textContent = 'Loading the chapter…';
  const { bookId, chapter, verse } = match;
  try {
    const passage = await loadContextChapter({ bookId, chapter, startVerse: verse, endVerse: verse },
      { ...match, edition: activeSearch.edition });
    activeSearch.selected = related ? { related: index } : index;
    backToSearch.hidden = false;
    showContextChapter(passage, verseLabel(bookId, chapter, verse));
  } catch {
    status.textContent = 'Could not load the chapter. Select the verse to try again.';
  } finally {
    results.removeAttribute('aria-busy');
    busy = false;
    setControls();
    if (button.isConnected) button.focus();
  }
}

// A cached passage is reused only if it holds every translation the reader can switch to.
function hasAllTranslations(verses) {
  const texts = verses.filter((verse) => verse.english && typeof verse.english === 'object');
  return texts.length > 0 && texts.every(({ english }) => translationIds.every((id) => id in english));
}

async function runLookup(raw) {
  if (busy) return;
  // Sermon mode adds new passages above the earlier ones. Replaying a URL shows only what it names.
  const sermon = sermonMode.checked && !restoringUrl;
  const kept = sermon ? [...results.querySelectorAll(':scope > .passage[data-lookup]')] : [];
  const inputs = splitReferences(raw);
  // Parse first, so the URL and History hold full references instead of shorthand.
  const parsed = inputs.map((value) => {
    try {
      const reference = parseTaggedReference(value, lastReference);
      lastReference = { bookId: reference.bookId, chapter: reference.spans.at(-1).endChapter };
      return { value, reference };
    } catch (error) {
      return { value, error };
    }
  });
  // Failed items stay out of the URL: shorthand among them could resolve differently on replay.
  const requestedLabels = parsed.filter(({ reference }) => reference).map(({ reference }) => taggedLabel(reference));
  if (requestedLabels.length) {
    const keptLabels = kept.map((passage) => passage.dataset.lookup).filter((label) => !requestedLabels.includes(label));
    recordUrl({ ref: [...requestedLabels, ...keptLabels].join('; ') });
  }
  revealReader();
  resetCrossReferenceView();
  activeSearch = undefined;
  busy = true;
  setControls();
  status.textContent = 'Loading passages…';
  passagesHeading.textContent = 'Passages';
  searchPages.hidden = true;
  backToSearch.hidden = true;
  results.replaceChildren();
  results.setAttribute('aria-busy', 'true');
  editReferences.hidden = false;
  if (!sermon) focusReader();

  const chapters = new Map();
  const seen = new Set();
  let found = 0;
  let failed = 0;
  let storageError = !db;
  const requested = Date.now();

  for (const { value, reference, error } of parsed) {
    if (error) {
      failed++;
      results.append(element('p', value + ' — ' + error.message, 'error'));
      continue;
    }
    const label = taggedLabel(reference);
    if (seen.has(label)) continue;
    seen.add(label);

    let verses;
    if (db) {
      try {
        await write('history', (store) => store.put({ label, requested: requested + Math.max(0, inputs.length - seen.size) }));
        verses = await requestResult(db.transaction('passages').objectStore('passages').get(label));
        if (verses && !hasAllTranslations(verses)) verses = undefined;
      } catch {
        storageError = true;
      }
    }
    if (!verses) {
      try {
        verses = await loadPassage(reference, chapters);
      } catch (error) {
        failed++;
        const message = error.name === 'TimeoutError' || error instanceof TypeError || error instanceof SyntaxError
          ? connectionMessage(error, 'This chapter isn’t saved on this device yet.') ??
            'Could not load the passage from the Bible database. Try again.'
          : error.message;
        results.append(element('p', label + ' — ' + message, 'error'));
        continue;
      }
      if (db) {
        try {
          await write('passages', (store) => store.put(verses, label));
        } catch {
          storageError = true;
        }
      }
    }
    const passage = renderPassage(reference, verses);
    passage.dataset.lookup = label;
    results.append(passage);
    await attachPassageExpansion(passage, reference);
    found++;
  }
  results.append(...kept.filter((passage) => !seen.has(passage.dataset.lookup)));

  if (db && seen.size) {
    page = 0;
    try {
      historyStatus.textContent = '';
      if (!deletedEntry) manageStatus.textContent = '';
      await refreshHistory();
    } catch {
      storageError = true;
    }
  }
  results.removeAttribute('aria-busy');
  status.textContent = inputs.length
    ? [found + (found === 1 ? ' passage loaded.' : ' passages loaded.'),
      failed ? failed + (failed === 1 ? ' reference failed.' : ' references failed.') : '',
      storageError ? 'History or cache unavailable in this browser.' : ''].filter(Boolean).join(' ')
    : 'Enter at least one Bible reference.';
  if (!inputs.length && !results.children.length) {
    results.append(element('p', 'Look up a reference to start reading.', 'empty'));
  }
  if (sermon) {
    // Ready for the next reference, with the newest passage in view.
    if (!failed) {
      input.value = '';
      syncClearReferences();
      syncMiniBar('');
    }
    updateLookupHeight();
    if (passagesHeading.getBoundingClientRect().top < lookupBar.offsetHeight) passagesHeading.scrollIntoView({ block: 'start' });
    input.focus({ preventScroll: true });
  } else if (document.activeElement === passagesHeading &&
      passagesHeading.getBoundingClientRect().top > lookupBar.offsetHeight + 16) {
    passagesHeading.scrollIntoView({ block: 'start' });
  }
  busy = false;
  setControls();
}

async function changeHistory(action, feedback = historyStatus) {
  if (busy || !db) return;
  busy = true;
  setControls();
  try {
    feedback.textContent = await action();
    await refreshHistory();
  } catch {
    feedback.textContent = 'Could not update the history or cache.';
  } finally {
    busy = false;
    setControls();
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  closePastSearches();
  const value = input.value;
  if (entryMode === 'reference' && /^["“”]/.test(value)) setEntryMode('search');
  syncMiniBar(value);
  setSearchHelpOpen(false);
  if (entryMode === 'search') runSearch({ query: value.trim(), book: searchBook.value });
  else if (entryMode === 'cross') runSearch({ query: value, book: searchBook.value, mode: 'cross' });
  else runLookup(value);
});
entryModeSelect.addEventListener('change', () => {
  closePicker();
  setEntryMode(entryModeSelect.value);
});
toggleSearchHelpBtn.addEventListener('click', () => setSearchHelpOpen(searchHelpPopover.hidden));
closeSearchHelpBtn.addEventListener('click', () => setSearchHelpOpen(false));
for (const [index, [, book]] of books.entries()) searchBook.add(new Option(book, index + 1));
searchPrevious.addEventListener('click', () => runSearch({ ...activeSearch, page: activeSearch.page - 1 }, true));
searchNext.addEventListener('click', () => runSearch({ ...activeSearch, page: activeSearch.page + 1 }, true));
results.addEventListener('click', (event) => {
  if (busy) return;
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.crossReference) {
    toggleCrossReferences(button);
    return;
  }
  const state = activeCrossReferences;
  if (state?.panel.contains(button)) {
    if (button.hasAttribute('data-cross-reference-book')) {
      filterCrossReferences(state, button.dataset.crossReferenceBook);
    } else if (button.dataset.crossReferenceTarget) {
      openCrossReferenceTarget(button, state);
    } else if (button.matches('[data-cross-reference-more], [data-cross-reference-retry]')) {
      loadCrossReferences(state);
    }
    return;
  }
  if (button.matches('[data-search-match], [data-related-match]')) openSearchMatch(button);
});
// Similar passages compare stored verse vectors on the server, so no model loads for them.
similarPassagesBtn.hidden = !queryEmbedder;
similarPassagesBtn.addEventListener('click', () => {
  const { ref, label } = similarPassagesBtn.closest('[popover]').dataset;
  if (ref) showSimilarPassages(ref, label);
});
// Copying works while other passages load.
results.addEventListener('click', (event) => {
  const button = event.target.closest('.passage-tools button');
  if (!button) return;
  const passage = button.closest('.passage');
  if (button.dataset.copyLink) {
    copyText(readerUrl({ ref: button.dataset.copyLink }).href, 'Copied a link to ' + button.dataset.copyLink + '.');
  } else if (button.hasAttribute('data-copy-passage')) {
    copyText(passageText(passage), 'Copied ' + passageReferences.get(passage).label + ' (' +
      passageTranslations(passage).join(', ') + ').');
  } else if (button.dataset.chapterStep) {
    showNeighborChapter(passage, Number(button.dataset.chapterStep));
  }
});
document.addEventListener('keydown', (event) => {
  if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.altKey || event.ctrlKey ||
      event.metaKey || event.shiftKey || event.defaultPrevented || busy || pickerState.open ||
      document.querySelector('dialog[open]')) return;
  if (event.target.closest('input, textarea, select, [contenteditable], [role="separator"], [role="slider"]')) return;
  const passage = arrowKeyPassage();
  if (!passage) return;
  event.preventDefault();
  showNeighborChapter(passage, event.key === 'ArrowLeft' ? -1 : 1);
});
clearPassages.addEventListener('click', () => {
  if (busy) return;
  recordUrl({});
  showStart();
  status.textContent = 'Passages cleared.';
  input.focus();
});
backToSearch.addEventListener('click', () => {
  if (!activeSearch || busy) return;
  resetCrossReferenceView();
  if (activeSearch.mode !== 'similar') {
    setEntryMode(activeSearch.mode);
    input.value = activeSearch.query;
    searchBook.value = activeSearch.book;
    syncClearReferences();
  }
  renderSearchResults();
  setControls();
});
input.addEventListener('input', () => {
  syncClearReferences();
  crossSearchRequest?.abort();
});
clearReferencesBtn.addEventListener('click', () => {
  if (busy) return;
  input.value = '';
  syncClearReferences();
  input.focus();
});
input.addEventListener('keydown', (event) => {
  if (!pastSearches.hidden && !event.isComposing) {
    const count = pastSearchItems.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setPastSearchActive(pastSearchActive < 0 ? (step > 0 ? 0 : count - 1) : (pastSearchActive + step + count) % count);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePastSearches();
      return;
    }
    if (event.key === 'Delete' && event.shiftKey && pastSearchActive >= 0) {
      event.preventDefault();
      removePastSearch(pastSearchActive);
      return;
    }
    if (event.key === 'Enter' && pastSearchActive >= 0 && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      choosePastSearch(pastSearchActive);
      return;
    }
  }
  if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
      event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!submit.disabled) form.requestSubmit(submit);
});
editReferences.addEventListener('click', (event) => {
  event.preventDefault();
  setToolbarCollapsed(false);
  input.focus();
});
document.querySelector('#open-settings').addEventListener('click', () => settingsDialog.showModal());
document.querySelector('#open-history').addEventListener('click', () => historyDialog.showModal());
historyList.addEventListener('change', setControls);
historyList.addEventListener('click', (event) => {
  const entry = historyEntries.get(event.target.closest('button[data-history]')?.dataset.history);
  if (!entry || busy) return;
  historyDialog.close();
  runHistoryEntry(entry);
});

function runHistoryEntry(entry) {
  if (busy) return;
  setEntryMode(entry.mode || 'reference');
  input.value = historyQuery(entry);
  if (entry.mode) searchBook.value = entry.book;
  syncClearReferences();
  form.requestSubmit(submit);
}

initPastSearches();
clearSelected.addEventListener('click', () => changeHistory(async () => {
  const selection = [...historyList.querySelectorAll('input:checked')];
  await write('passages', (store) => selection.forEach((checkbox) => store.delete(checkbox.value)));
  return 'Cleared ' + selection.length + (selection.length === 1 ? ' cached passage.' : ' cached passages.');
}));
clearAll.addEventListener('click', () => changeHistory(async () => {
  await write('passages', (store) => store.clear());
  return 'Cache cleared. History is still available.';
}));
for (const pages of historyPages) {
  const feedback = pages.closest('dialog') === settingsDialog ? manageStatus : historyStatus;
  pages.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-page-step]');
    if (!button) return;
    changeHistory(() => {
      page += Number(button.dataset.pageStep);
      return feedback === manageStatus && deletedEntry ? 'Deleted ' + historyText(deletedEntry) + ' from history.' : '';
    }, feedback);
  });
}

manageList.addEventListener('click', async (event) => {
  const label = event.target.closest('button[data-remove]')?.dataset.remove;
  if (!label) return;
  await changeHistory(async () => {
    let entry;
    await write('history', (store) => {
      const request = store.get(label);
      request.onsuccess = () => {
        entry = request.result;
        if (entry) store.delete(label);
      };
    });
    if (!entry) return 'That entry is already absent from history.';
    deletedEntry = entry;
    return 'Deleted ' + historyText(entry) + ' from history.';
  }, manageStatus);
  if (settingsDialog.open && !undoDelete.hidden) undoDelete.focus();
});

clearHistory.addEventListener('click', async () => {
  if (!confirm('Clear all history? This cannot be undone. Cached passages are kept.')) return;
  await changeHistory(async () => {
    await write('history', (store) => store.clear());
    deletedEntry = undefined;
    page = 0;
    return 'History cleared.';
  }, manageStatus);
});

undoDelete.addEventListener('click', async () => {
  if (!deletedEntry) return;
  const entry = deletedEntry;
  await changeHistory(async () => {
    await write('history', (store) => {
      const request = store.getKey(entry.label);
      request.onsuccess = () => {
        if (request.result === undefined) store.add(entry);
      };
    });
    deletedEntry = undefined;
    return 'Restored ' + historyText(entry) + ' to history.';
  }, manageStatus);
  if (settingsDialog.open && undoDelete.hidden) {
    manageList.closest('details').querySelector('summary').focus();
  }
});

initPicker();
const { revealReader } = initSessionNotes({
  results,
  parseReference,
  splitReferences,
  openPassage(reference) {
    if (busy) return;
    closePicker();
    setEntryMode('reference');
    input.value = reference;
    syncClearReferences();
    runLookup(reference);
  },
});

loadVerseCounts().catch(() => {});

// Passages cached before the Bible database changed would show the old text, so the passage
// cache is emptied when the server reports a new dataset. History stays.
async function dropPassagesFromOldDataset() {
  const dataset = document.documentElement.dataset.dataset;
  let previous;
  try {
    previous = localStorage.getItem(datasetKey);
  } catch {
    return;
  }
  if (!dataset || previous === dataset) return;
  // With no marker yet, the cache may predate this check, so it is emptied once too.
  await write('passages', (store) => store.clear());
  localStorage.setItem(datasetKey, dataset);
}

initOffline();
initAnnotations();
initReadingPlans();

busy = true;
setControls();
try {
  db = await openDatabase();
  await dropPassagesFromOldDataset();
  await loadAnnotations().then(renderBookmarks, () => {});
  await refreshHistory();
} catch (error) {
  historyStatus.textContent = error instanceof Error ? error.message : 'Browser storage is unavailable.';
  manageStatus.textContent = historyStatus.textContent;
} finally {
  busy = false;
  setControls();
}
if (['occurrences', 'ref', 'q'].some((name) => new URLSearchParams(location.search).has(name))) {
  applyUrl();
} else if (document.querySelector('#history-on-start').checked && !settingsDialog.open && !historyDialog.open) {
  historyDialog.showModal();
}

export {
  parseTaggedReference, taggedLabel, verseCounts, loadVerseCounts, loadChapter, form, input,
  clearReferencesBtn, openPickerBtn, passagePicker, pickerPreview, pickerHint, pickerRangeModeBtn,
  pickerWholeChapterBtn, pickerCommitBtn, pickerCloseBtn, pickerStepButtons, pickerBooksGrid,
  pickerChaptersGrid, pickerVersesGrid, pickerBooksCol, pickerChaptersCol, pickerVersesCol,
  chapterWheel, busy, selectionMode, pickerBubbleScale, entryMode, selectionModeVerb,
  syncClearReferences, setEntryMode, setToolbarCollapsed, element, setControls, runLookup,
  wordLanguages, wordPattern, results, viewModeButtons, interlinearEnglish, interlinearStatus,
  alignmentRelease, showOriginal, showInterlinear, interlinearMode, originalLines,
  interlinearChapters, alignmentTriggers, restorePreferences, nasbOnScreen, passageTranslations,
  primaryTranslation, dictionaryNames, loadPassage, wordDialog, wordForm, wordContext, wordStatus,
  wordDetails, wordOccurrences, wordOccurrencesContext, wordOccurrencesStatus,
  wordOccurrencesTable, occurrenceResults, occurrenceResultsContext, occurrenceResultsStatus,
  occurrenceResultsList, occurrenceResultsPages, verseLabel, englishTexts, showOccurrences,
  translationInfo, searchPages, backToSearch, backToCrossReferences, status, passagesHeading,
  crossReferencePanel, miniQuery, setBusy, syncMiniBar, refreshEnglish, renderPassage,
  focusReader, plural, submit, historyDialog, db, requestResult, write, pastSearches,
  refreshHistory, runHistoryEntry,
};
