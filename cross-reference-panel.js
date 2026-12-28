// The cross-reference panel under a verse, and opening a reference in context.
import { books, oldTestamentBookCount } from './reference-parser.js';
import {
  translationInfo, loadChapter, searchPages, backToSearch, backToCrossReferences, status, results,
  passagesHeading, crossReferencePanel, miniQuery, busy, setBusy, syncMiniBar, setControls,
  passageTranslations, refreshEnglish, renderPassage, focusReader,
} from './app.js';
import { element, verseLabel } from './page-helpers.js';
import { showAnnotation, showExcerptHighlight } from './annotations.js';

let activeCrossReferences;
const crossReferenceTrail = [];

function closeCrossReferences() {
  if (!activeCrossReferences) return;
  const { trigger, panel, request } = activeCrossReferences;
  request?.abort();
  activeCrossReferences.request = undefined;
  trigger.setAttribute('aria-expanded', 'false');
  trigger.removeAttribute('aria-controls');
  panel.remove();
  activeCrossReferences = undefined;
}

function resetCrossReferenceView() {
  closeCrossReferences();
  for (const { crossReferences } of crossReferenceTrail) {
    crossReferences.request?.abort();
    crossReferences.request = undefined;
  }
  crossReferenceTrail.length = 0;
  backToCrossReferences.hidden = true;
}

function crossReferenceCount(count) {
  return count.toLocaleString() + (count === 1 ? ' reference' : ' references');
}

function crossReferenceSummary(total, bookCount) {
  return crossReferenceCount(total) + ' across ' + bookCount.toLocaleString() +
    (bookCount === 1 ? ' book' : ' books');
}

function setCrossReferenceTooltip(trigger, { total, bookCount }) {
  const summary = crossReferenceSummary(total, bookCount);
  trigger.title = trigger.getAttribute('aria-label') + '\n' + summary;
  trigger.setAttribute('aria-description', summary);
  trigger.toggleAttribute('data-no-cross-refs', total === 0);
}

function renderCrossReferenceChart(panel, total, counts) {
  const summary = panel.querySelector('[data-cross-reference-summary]');
  summary.textContent = crossReferenceSummary(total, counts.length);
  summary.hidden = false;
  if (!counts.length) return;
  const chart = panel.querySelector('.cross-reference-chart');
  const oldTestament = chart.querySelector('[data-cross-reference-ot]');
  const newTestament = chart.querySelector('[data-cross-reference-nt]');
  const largest = Math.max(...counts.map(({ count }) => count));
  for (const { bookId, count } of counts) {
    const name = books[bookId - 1][1];
    const button = element('button', undefined, 'cross-reference-book');
    button.type = 'button';
    button.dataset.crossReferenceBook = bookId;
    button.setAttribute('aria-label', name + ', ' + crossReferenceCount(count));
    button.setAttribute('aria-pressed', 'false');
    const track = element('span', undefined, 'cross-reference-track');
    track.setAttribute('aria-hidden', 'true');
    const bar = element('span');
    bar.style.inlineSize = 100 * count / largest + '%';
    track.append(bar);
    button.append(element('span', name), track, element('span', String(count), 'cross-reference-book-count'));
    const group = bookId <= oldTestamentBookCount ? oldTestament : newTestament;
    group.append(button);
    group.hidden = false;
  }
  chart.hidden = false;
}

async function loadCrossReferences(state) {
  if (state.request) return;
  const { panel, path, book } = state;
  const feedback = panel.querySelector('[data-cross-reference-status]');
  const list = panel.querySelector('.cross-reference-list');
  const more = panel.querySelector('[data-cross-reference-more]');
  const retry = panel.querySelector('[data-cross-reference-retry]');
  const request = new AbortController();
  state.request = request;
  const page = state.page + 1;
  const params = new URLSearchParams({ page, translation: state.translation });
  if (book) params.set('book', book);
  feedback.textContent = 'Loading cross-references…';
  feedback.classList.remove('cross-reference-error');
  for (const button of [more, retry]) button.setAttribute('aria-disabled', 'true');
  try {
    const response = await fetch('/api/cross-references/' + path + '?' + params, {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
    });
    if (!response.ok) {
      throw new Error(response.status === 503
        ? 'Cross-reference data is unavailable.' : 'Could not load cross-references.');
    }
    const { total, filteredTotal, books: counts, targets, pageSize } = await response.json();
    if (state.request !== request) return;
    if (panel.querySelector('[data-cross-reference-summary]').hidden) {
      renderCrossReferenceChart(panel, total, counts);
      setCrossReferenceTooltip(state.trigger, { total, bookCount: counts.length });
    }
    const firstNewResult = list.children.length;
    for (const { bookId, chapter, startVerse, endVerse, excerpt } of targets) {
      const item = element('li');
      const reference = element('button', verseLabel(bookId, chapter, startVerse, endVerse));
      reference.type = 'button';
      reference.dataset.crossReferenceTarget = [bookId, chapter, startVerse, endVerse].join('/');
      item.append(reference, excerpt
        ? element('p', excerpt, 'english') : element('p', state.translation + ' excerpt unavailable.', 'missing'));
      item.dataset.excerptRange = reference.dataset.crossReferenceTarget;
      showExcerptHighlight(item);
      list.append(item);
    }
    state.page = page;
    const scope = book ? books[Number(book) - 1][1] : 'All books';
    feedback.textContent = total === 0 ? 'This verse has no cross-references.'
      : scope + ' · ' + crossReferenceCount(filteredTotal);
    if (document.activeElement === more || document.activeElement === retry) {
      (list.children[firstNewResult]?.firstElementChild ?? panel.querySelector('h5')).focus();
    }
    const remaining = filteredTotal - list.children.length;
    more.hidden = remaining <= 0;
    more.textContent = 'Show ' + Math.min(remaining, pageSize) + ' more';
    retry.hidden = true;
  } catch (error) {
    if (state.request !== request) return;
    feedback.classList.add('cross-reference-error');
    feedback.textContent = error.message === 'Cross-reference data is unavailable.'
      ? error.message : 'Could not load cross-references.';
    retry.hidden = false;
    if (document.activeElement === more) retry.focus();
    more.hidden = true;
  } finally {
    if (state.request === request) {
      state.request = undefined;
      for (const button of [more, retry]) button.removeAttribute('aria-disabled');
    }
  }
}

function toggleCrossReferences(trigger) {
  const wasOpen = activeCrossReferences?.trigger === trigger;
  closeCrossReferences();
  if (wasOpen) return;
  const path = trigger.dataset.crossReference;
  const panel = crossReferencePanel.content.firstElementChild.cloneNode(true);
  panel.querySelector('h4').textContent = 'Cross-references for ' + verseLabel(...path.split('/').map(Number));
  const state = { trigger, panel, path, book: '', page: 0 };
  setCrossReferenceTranslation(state);
  activeCrossReferences = state;
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', panel.id);
  trigger.closest('.verse').append(panel);
  loadCrossReferences(state);
}

// Excerpts use the primary translation of the verse's passage, and the panel names it.
function setCrossReferenceTranslation(state) {
  state.translation = passageTranslations(state.trigger.closest('.passage'))[0];
  const name = translationInfo.get(state.translation)?.name;
  state.panel.querySelector('[data-cross-reference-translation]').textContent =
    'Excerpts from the ' + (name ? name + ' (' + state.translation + ')' : state.translation) + '.';
}

function clearCrossReferenceList(state) {
  const { panel } = state;
  state.request?.abort();
  state.request = undefined;
  state.page = 0;
  panel.querySelector('.cross-reference-list').replaceChildren();
  panel.querySelector('[data-cross-reference-more]').hidden = true;
  panel.querySelector('[data-cross-reference-retry]').hidden = true;
}

// Reloads an open panel's excerpts after its passage's primary translation changes.
function syncCrossReferenceTranslation() {
  const state = activeCrossReferences;
  if (!state || passageTranslations(state.trigger.closest('.passage'))[0] === state.translation) return;
  clearCrossReferenceList(state);
  setCrossReferenceTranslation(state);
  loadCrossReferences(state);
}

function filterCrossReferences(state, book) {
  const { panel } = state;
  const selected = book === state.book ? '' : book;
  if (selected === state.book) return;
  clearCrossReferenceList(state);
  state.book = selected;
  for (const filter of panel.querySelectorAll('[data-cross-reference-book]')) {
    filter.setAttribute('aria-pressed', String(filter.dataset.crossReferenceBook === selected));
  }
  loadCrossReferences(state);
  if (matchMedia('(width < 42rem)').matches) focusReader(panel.querySelector('h5'));
}

async function loadContextChapter({ bookId, chapter, startVerse, endVerse }, searchMatch) {
  const label = books[bookId - 1][1] + ' ' + chapter;
  const { verses, lastVerse } = await loadChapter(bookId + '/' + chapter);
  if (!searchMatch) {
    if (endVerse > lastVerse) throw new Error('Target range is outside the chapter.');
    for (let number = startVerse; number <= endVerse; number++) {
      if (!verses.has(number)) verses.set(number, { chapter, number });
    }
  }
  return renderPassage({ label, bookId }, [...verses.values()].sort((a, b) => a.number - b.number), {
    searchMatch, targetRange: { chapter, startVerse, endVerse },
  });
}

function showContextChapter(passage, reference) {
  passagesHeading.textContent = 'Passages';
  results.replaceChildren(passage);
  searchPages.hidden = true;
  status.textContent = reference;
  syncMiniBar(reference);
  focusReader(passage.querySelector('.verse-target') ?? passagesHeading);
}

async function openCrossReferenceTarget(button, crossReferences) {
  const [bookId, chapter, startVerse, endVerse] = button.dataset.crossReferenceTarget.split('/').map(Number);
  const feedback = crossReferences.panel.querySelector('[data-cross-reference-navigation]');
  const source = {
    crossReferences, button, scrollY: window.scrollY, status: status.textContent,
    miniText: miniQuery.textContent,
    searchReturnHidden: backToSearch.hidden, nodes: [...results.childNodes],
  };
  setBusy(true);
  setControls();
  feedback.textContent = 'Loading the chapter…';
  try {
    const passage = await loadContextChapter({ bookId, chapter, startVerse, endVerse });
    feedback.textContent = '';
    crossReferenceTrail.push(source);
    activeCrossReferences = undefined;
    backToSearch.hidden = true;
    backToCrossReferences.hidden = false;
    showContextChapter(passage, verseLabel(bookId, chapter, startVerse, endVerse));
  } catch {
    feedback.textContent = 'Could not load the chapter. Select the reference to try again.';
  } finally {
    setBusy(false);
    setControls();
  }
}

function initCrossReferencePanel() {
  backToCrossReferences.addEventListener('click', () => {
    if (busy || !crossReferenceTrail.length) return;
    closeCrossReferences();
    const source = crossReferenceTrail.pop();
    activeCrossReferences = source.crossReferences;
    backToCrossReferences.hidden = crossReferenceTrail.length === 0;
    backToSearch.hidden = source.searchReturnHidden;
    results.replaceChildren(...source.nodes);
    refreshEnglish();
    // Marks may have changed while the target chapter was shown.
    for (const node of results.querySelectorAll('[data-interlinear-ref]')) showAnnotation(node);
    status.textContent = source.status;
    syncMiniBar(source.miniText);
    // A primary translation change reloads the excerpts, which removes the saved button.
    const returnFocus = source.button.isConnected ? source.button : source.crossReferences.panel.querySelector('h5');
    returnFocus.focus({ preventScroll: true });
    window.scrollTo(0, source.scrollY);
  });
}

export {
  activeCrossReferences, resetCrossReferenceView, setCrossReferenceTooltip, loadCrossReferences,
  toggleCrossReferences, syncCrossReferenceTranslation, filterCrossReferences, loadContextChapter,
  showContextChapter, openCrossReferenceTarget, initCrossReferencePanel,
};
