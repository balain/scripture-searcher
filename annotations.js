import {
  form, input, submit, status, results, historyDialog, db, busy, syncClearReferences,
  setEntryMode, requestResult, write,
} from './app.js';
import { element, plural } from './page-helpers.js';

// Highlights, bookmarks and notes belong to a verse, wherever it appears. They live in their own
// IndexedDB store, keyed `book:chapter:verse`, and are kept in memory for rendering.
const annotations = new Map();
const verseMenu = document.querySelector('#verse-menu');
const verseMenuTitle = document.querySelector('#verse-menu-title');
const bookmarkToggle = document.querySelector('#bookmark-toggle');
const verseNote = document.querySelector('#verse-note');
const verseRangeEnd = document.querySelector('#verse-range-end');
const noteList = document.querySelector('#note-list');
const noteStatus = document.querySelector('#note-status');
const bookmarkList = document.querySelector('#bookmark-list');
const bookmarkStatus = document.querySelector('#bookmark-status');
const annotationStatus = document.querySelector('#annotation-status');
const clearAnnotations = document.querySelector('#clear-annotations');
const annotationSync = document.querySelector('#annotation-sync');
let verseMenuTrigger;
let verseMenuRow;

function showAnnotation(node) {
  const { highlight, bookmarked, note } = annotations.get(node.dataset.interlinearRef) ?? {};
  if (highlight) node.dataset.highlight = highlight;
  else delete node.dataset.highlight;
  // A verse with a note gets a small marker under it. The text itself shows only in the verse
  // menu, so a projected or shared screen doesn't reveal it.
  let noteLine = node.querySelector(':scope > .verse-note');
  if (note) {
    if (!noteLine) {
      noteLine = element('button', '✎ Note', 'verse-note');
      noteLine.type = 'button';
      node.append(noteLine);
    }
    const label = node.querySelector(':scope > .verse-mark')?.dataset.verseMark ?? node.querySelector('button')?.textContent;
    noteLine.setAttribute('aria-label', 'Open the note on ' + label);
  } else {
    noteLine?.remove();
  }
  const mark = node.querySelector(':scope > .verse-mark');
  if (!mark) return;
  mark.textContent = bookmarked ? '★' : '☆';
  mark.toggleAttribute('data-marked', Boolean(highlight || bookmarked || note));
  const label = mark.dataset.verseMark;
  mark.setAttribute('aria-label', 'Highlight, bookmark or add a note to ' + label +
    (bookmarked ? ', bookmarked' : '') + (highlight ? ', highlighted ' + highlight : '') + (note ? ', has a note' : ''));
  mark.title = mark.getAttribute('aria-label');
}

function showAnnotations(ref) {
  for (const node of results.querySelectorAll('[data-interlinear-ref="' + ref + '"]')) showAnnotation(node);
}

// A cross-reference excerpt takes the color of the first highlighted verse in its range.
function showExcerptHighlight(item) {
  const [bookId, chapter, start, end] = item.dataset.excerptRange.split('/');
  let highlight;
  for (let verse = Number(start); verse <= Number(end || start) && !highlight; verse++) {
    highlight = annotations.get([bookId, chapter, verse].join(':'))?.highlight;
  }
  if (highlight) item.dataset.highlight = highlight;
  else delete item.dataset.highlight;
}

function showExcerptHighlights() {
  for (const item of results.querySelectorAll('[data-excerpt-range]')) showExcerptHighlight(item);
}

// With the Session Notes key entered in this tab, records sync through the server. Each change
// is stamped `updated` and queued in localStorage, one key per verse holding the record or a
// tombstone, until the server has it. Tabs write only their own keys, and a key is cleared
// only if it still holds what was sent. The newest version of a verse wins on both sides.
const queuePrefix = 'scripture-reader-annotation-sync:';
const seededName = 'scripture-reader-annotation-sync-seeded';
const syncPath = '/api/session-notes/annotations';
const memoryQueue = new Map();
let syncTimer;
let syncing = false;
let syncAgain = false;

function queueChanges(records) {
  for (const record of records) {
    const json = JSON.stringify(record);
    try {
      localStorage.setItem(queuePrefix + record.ref, json);
      memoryQueue.delete(record.ref);
    } catch {
      // Without storage, changes in this page still sync while it stays open.
      memoryQueue.set(record.ref, json);
    }
  }
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncAnnotations, 1500);
}

// ref → queued JSON, from every tab. A change that only this page holds, because storage
// refused it, wins over an older stored one.
function readQueue() {
  const queue = new Map();
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const name = localStorage.key(index);
      if (name?.startsWith(queuePrefix)) queue.set(name.slice(queuePrefix.length), localStorage.getItem(name));
    }
  } catch {
    // As above.
  }
  for (const [ref, json] of memoryQueue) {
    if (!queue.has(ref) || JSON.parse(json).updated > JSON.parse(queue.get(ref)).updated) queue.set(ref, json);
  }
  return queue;
}

function notesKey() {
  try {
    return sessionStorage.getItem('scripture-reader-notes-key') ?? '';
  } catch {
    return '';
  }
}

async function syncAnnotations() {
  const key = notesKey();
  if (!key) return;
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  try {
    // Batches stay well under the server's limits (10,000 records, 2 MB), and each one is
    // acknowledged as it lands, so a large offline backlog can't stall sync.
    const queued = [...readQueue()];
    let data;
    for (let index = 0; index === 0 || index < queued.length; index += 500) {
      const sent = queued.slice(index, index + 500);
      const response = await fetch(syncPath, {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: '{"records":[' + sent.map(([, json]) => json).join(',') + ']}',
        signal: AbortSignal.timeout(15000),
      });
      data = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(data.records)) throw Object.assign(new Error(data.error ?? ''), { status: response.status });
      for (const [ref, json] of sent) {
        if (memoryQueue.get(ref) === json) memoryQueue.delete(ref);
        try {
          if (localStorage.getItem(queuePrefix + ref) === json) localStorage.removeItem(queuePrefix + ref);
        } catch {
          // As above.
        }
      }
    }
    applyRemote(data.records);
    annotationSync.textContent = 'Synced with this server at ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.';
  } catch (error) {
    // Nothing local is removed on a failed sync; changes not yet confirmed stay queued.
    annotationSync.textContent = error.status === 401 ? 'Not synced: the server did not accept the Session Notes access key. Your marks are kept on this device.'
      : error.status === 429 && error.message ? error.message
      : navigator.onLine === false ? 'You’re offline. Changes will sync when the connection returns.'
      : 'Could not sync with the server. Your marks are kept on this device, and sync will try again after the next change.';
  } finally {
    syncing = false;
    if (syncAgain) {
      syncAgain = false;
      syncAnnotations();
    }
  }
}

// Takes each verse from the server whose version is newer than this device's.
function applyRemote(records) {
  const queued = readQueue();
  const puts = [];
  const deletes = [];
  for (const remote of records) {
    if (queued.has(remote.ref)) continue;
    const local = annotations.get(remote.ref);
    if (!local || remote.updated <= (local.updated ?? 0)) {
      if (!local && !remote.deleted) puts.push(remote);
      continue;
    }
    if (remote.deleted) deletes.push(remote.ref);
    else puts.push(remote);
  }
  for (const record of puts) annotations.set(record.ref, record);
  for (const ref of deletes) annotations.delete(ref);
  if (!puts.length && !deletes.length) return;
  for (const ref of [...puts.map(({ ref }) => ref), ...deletes]) showAnnotations(ref);
  showExcerptHighlights();
  renderBookmarks();
  if (db) {
    write('annotations', (store) => {
      for (const record of puts) store.put(record);
      for (const ref of deletes) store.delete(ref);
    }).catch(() => {});
  }
}

async function saveAnnotation(ref, label, change) {
  const previous = annotations.get(ref);
  const next = { ref, label, ...previous, ...change, updated: Date.now() };
  if (!next.highlight) delete next.highlight;
  if (!next.bookmarked) delete next.bookmarked;
  if (!next.note) delete next.note;
  const keep = next.highlight || next.bookmarked || next.note;
  if (keep) annotations.set(ref, next);
  else annotations.delete(ref);
  showAnnotations(ref);
  showExcerptHighlights();
  syncVerseMenu(ref);
  renderBookmarks();
  queueChanges([keep ? next : { ref, updated: next.updated, deleted: true }]);
  try {
    if (!db) throw new Error();
    await write('annotations', (store) => (keep ? store.put(next) : store.delete(ref)));
  } catch {
    status.textContent = 'Could not save highlights, bookmarks and notes in this browser. They last until the page reloads.';
  }
}

function syncVerseMenu(ref) {
  if (verseMenu.dataset.ref !== ref) return;
  const { highlight, bookmarked } = annotations.get(ref) ?? {};
  for (const button of verseMenu.querySelectorAll('[data-highlight-color]')) {
    button.setAttribute('aria-pressed', String((button.dataset.highlightColor || undefined) === highlight));
  }
  bookmarkToggle.textContent = bookmarked ? 'Remove bookmark' : 'Bookmark';
  bookmarkToggle.setAttribute('aria-pressed', String(Boolean(bookmarked)));
}

// Opens the verse menu for a verse row, from its ☆ or its note line.
function openVerseMenu(row, trigger, focusTarget) {
  const ref = row.dataset.interlinearRef;
  const label = row.querySelector(':scope > .verse-mark')?.dataset.verseMark ??
    row.querySelector('button')?.textContent;
  verseMenuTrigger = trigger;
  verseMenuRow = row;
  verseMenu.dataset.ref = ref;
  verseMenu.dataset.label = label;
  verseMenuTitle.textContent = label;
  syncVerseMenu(ref);
  verseNote.value = annotations.get(ref)?.note ?? '';
  // A highlight can run on through later verses of the same passage.
  const later = [];
  for (let next = row.nextElementSibling; next; next = next.nextElementSibling) {
    const mark = next.matches('.verse') && next.querySelector(':scope > .verse-mark');
    if (mark) later.push(new Option(mark.dataset.verseMark, next.dataset.interlinearRef));
  }
  verseRangeEnd.replaceChildren(new Option('This verse only', ''), ...later);
  verseRangeEnd.closest('label').hidden = later.length === 0;
  verseMenu.showPopover();
  const anchor = trigger.getBoundingClientRect();
  verseMenu.style.top = Math.min(anchor.bottom + 4, window.innerHeight - verseMenu.offsetHeight - 8) + 'px';
  verseMenu.style.left = Math.max(8, Math.min(anchor.right - verseMenu.offsetWidth, window.innerWidth - verseMenu.offsetWidth - 8)) + 'px';
  (focusTarget ?? verseMenu.querySelector('[aria-pressed="true"]') ?? verseMenu.querySelector('button')).focus();
}
// Closing the menu from inside it (Done or Escape) returns focus to its verse.
let verseMenuHadFocus = false;

function openButton(label, text = label) {
  const open = element('button', text);
  open.type = 'button';
  open.dataset.openBookmark = label;
  return open;
}

function renderBookmarks() {
  const bookmarks = [...annotations.values()].filter(({ bookmarked }) => bookmarked)
    .sort((a, b) => b.bookmarked - a.bookmarked);
  bookmarkList.replaceChildren(...bookmarks.map(({ ref, label }) => {
    const row = element('li');
    const open = openButton(label);
    const remove = element('button', '×', 'past-search-remove');
    remove.type = 'button';
    remove.dataset.removeBookmark = ref;
    remove.setAttribute('aria-label', 'Remove bookmark ' + label);
    remove.title = remove.getAttribute('aria-label');
    row.append(open, remove);
    return row;
  }));
  bookmarkStatus.textContent = bookmarks.length ? '' : 'No bookmarks yet. Use ☆ beside a verse to add one.';
  const notes = [...annotations.values()].filter(({ note }) => note);
  noteList.replaceChildren(...notes.map(({ label, note }) => {
    const row = element('li');
    const open = openButton(label, label + ' ');
    open.append(element('span', note, 'muted'));
    row.append(open);
    return row;
  }));
  noteStatus.textContent = notes.length ? '' : 'No notes yet. Use ☆ beside a verse to add one.';
  const count = annotations.size;
  annotationStatus.textContent = count
    ? plural(count, 'verse') + ' with highlights, bookmarks or notes.' : 'No highlights, bookmarks or notes.';
  clearAnnotations.disabled = !count;
}

async function loadAnnotations() {
  const saved = await requestResult(db.transaction('annotations').objectStore('annotations').getAll());
  for (const annotation of saved) annotations.set(annotation.ref, annotation);
  for (const ref of annotations.keys()) showAnnotations(ref);
  // Marks made before sync existed go up once, as the oldest version of their verse.
  try {
    if (!localStorage.getItem(seededName)) {
      const queued = readQueue();
      queueChanges([...annotations.values()].filter(({ ref, updated }) => updated === undefined && !queued.has(ref))
        .map((record) => ({ ...record, updated: 0 })));
      // Only once every one of them is stored, so a refused write is retried on the next load.
      if (!memoryQueue.size) localStorage.setItem(seededName, '1');
    }
  } catch {
    // As above.
  }
  syncAnnotations();
}

function initAnnotations() {
  results.addEventListener('click', (event) => {
    const trigger = event.target.closest('.verse-mark, .verse-note');
    if (!trigger) return;
    const row = trigger.closest('[data-interlinear-ref]');
    openVerseMenu(row, trigger, trigger.matches('.verse-note') ? verseNote : undefined);
  });
  verseMenu.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const { ref, label } = verseMenu.dataset;
    if (button === bookmarkToggle) {
      saveAnnotation(ref, label, { bookmarked: annotations.get(ref)?.bookmarked ? undefined : Date.now() });
    } else if (button.hasAttribute('data-highlight-color')) {
      // Each verse in the range gets its own record, so it can be changed on its own later.
      // The confirmation goes first so a save error replaces it.
      const highlight = button.dataset.highlightColor || undefined;
      if (verseRangeEnd.value) {
        status.textContent = (highlight ? 'Highlighted ' : 'Removed the highlight from ') + label + ' through ' +
          verseRangeEnd.selectedOptions[0].text + '.';
      }
      saveAnnotation(ref, label, { highlight });
      for (const option of verseRangeEnd.value ? verseRangeEnd.options : []) {
        if (option.value) saveAnnotation(option.value, option.text, { highlight });
        if (option.value === verseRangeEnd.value) break;
      }
    } else {
      verseMenu.hidePopover();
    }
  });
  verseMenu.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'closed') return;
    verseMenuHadFocus = verseMenu.contains(document.activeElement);
    // Closing the menu saves the note; clearing the text deletes it.
    const { ref, label } = verseMenu.dataset;
    const note = verseNote.value.trim();
    if (note !== (annotations.get(ref)?.note ?? '')) saveAnnotation(ref, label, { note: note || undefined });
  });
  verseMenu.addEventListener('toggle', (event) => {
    if (event.newState !== 'closed' || !verseMenuHadFocus) return;
    // Deleting a note removes the note line that opened the menu, so fall back to its verse.
    const target = verseMenuTrigger?.isConnected ? verseMenuTrigger :
      (verseMenuRow?.querySelector(':scope > .verse-mark') ?? verseMenuRow?.querySelector('button'));
    if (target?.isConnected) target.focus();
  });

  // Bookmarks and Notes in History both open their verse; Bookmarks can also be removed.
  const openSaved = (event) => {
    const open = event.target.closest('[data-open-bookmark]');
    const remove = event.target.closest('[data-remove-bookmark]');
    if (remove) {
      const { label } = annotations.get(remove.dataset.removeBookmark);
      saveAnnotation(remove.dataset.removeBookmark, label, { bookmarked: undefined });
      bookmarkStatus.textContent = 'Removed the bookmark for ' + label + '.';
    } else if (open && !busy) {
      historyDialog.close();
      setEntryMode('reference');
      input.value = open.dataset.openBookmark;
      syncClearReferences();
      form.requestSubmit(submit);
    }
  };
  bookmarkList.addEventListener('click', openSaved);
  noteList.addEventListener('click', openSaved);

  clearAnnotations.addEventListener('click', async () => {
    if (!confirm('Clear all highlights, bookmarks and notes? This cannot be undone.')) return;
    const refs = [...annotations.keys()];
    annotations.clear();
    const updated = Date.now();
    queueChanges(refs.map((ref) => ({ ref, updated, deleted: true })));
    for (const ref of refs) showAnnotations(ref);
    showExcerptHighlights();
    renderBookmarks();
    try {
      if (db) await write('annotations', (store) => store.clear());
      annotationStatus.textContent = 'Highlights, bookmarks and notes cleared.';
    } catch {
      annotationStatus.textContent = 'Could not clear highlights, bookmarks and notes in this browser.';
    }
  });
  renderBookmarks();
  window.addEventListener('notes-key', syncAnnotations);
  window.addEventListener('online', syncAnnotations);
}

export { showAnnotation, showExcerptHighlight, renderBookmarks, loadAnnotations, initAnnotations };
