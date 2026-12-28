import { normalizeQuery, historyQuery, historyBookName } from './history.js';
import {
  input, pastSearches, db, busy, entryMode, write, refreshHistory, runHistoryEntry,
} from './app.js';
import { element } from './page-helpers.js';

// The past-entries dropdown under the reference field.
let pastSearchItems = [];
let pastSearchActive = -1;
let pastSearchRequest = 0;
const pastSearchLimit = 10;

function readPastEntries(mode, filter) {
  return new Promise((resolve, reject) => {
    const found = [];
    const request = db.transaction('history').objectStore('history').index('requested').openCursor(null, 'prev');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || found.length === pastSearchLimit) {
        resolve(found);
        return;
      }
      const entry = cursor.value;
      if ((entry.mode || 'reference') === mode && historyQuery(entry).toLowerCase().includes(filter)) found.push(entry);
      cursor.continue();
    };
  });
}

function closePastSearches() {
  pastSearchRequest++;
  pastSearches.hidden = true;
  pastSearchItems = [];
  pastSearchActive = -1;
  input.removeAttribute('aria-activedescendant');
}

function setPastSearchActive(index) {
  pastSearchActive = index;
  for (const [position, option] of [...pastSearches.children].entries()) {
    option.setAttribute('aria-selected', String(position === index));
  }
  const option = pastSearches.children[index];
  if (option) {
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  } else {
    input.removeAttribute('aria-activedescendant');
  }
}

async function showPastSearches() {
  const request = ++pastSearchRequest;
  setPastSearchActive(-1);
  if (!db || busy || document.activeElement !== input) {
    closePastSearches();
    return;
  }
  let entries;
  try {
    entries = await readPastEntries(entryMode, normalizeQuery(input.value).toLowerCase());
  } catch {
    entries = [];
  }
  if (request !== pastSearchRequest) return;
  if (!entries.length || document.activeElement !== input) {
    closePastSearches();
    return;
  }
  pastSearchItems = entries;
  pastSearches.replaceChildren(...entries.map((entry, index) => {
    const option = element('li', undefined, 'past-search');
    option.id = 'past-search-' + index;
    option.setAttribute('role', 'option');
    option.dataset.index = index;
    option.append(element('span', historyQuery(entry), 'past-search-text'));
    const book = historyBookName(entry);
    if (book) option.append(element('small', book));
    const remove = element('button', '×', 'past-search-remove');
    remove.type = 'button';
    remove.tabIndex = -1;
    remove.setAttribute('aria-hidden', 'true');
    remove.title = 'Remove from history (Shift+Delete)';
    option.append(remove);
    return option;
  }));
  pastSearches.style.inlineSize = input.closest('.lookup-combo').offsetWidth + 'px';
  pastSearches.hidden = false;
  setPastSearchActive(-1);
}

function choosePastSearch(index) {
  const entry = pastSearchItems[index];
  closePastSearches();
  if (entry) runHistoryEntry(entry);
}

async function removePastSearch(index) {
  const entry = pastSearchItems[index];
  if (!entry || busy) return;
  const request = pastSearchRequest;
  try {
    await write('history', (store) => store.delete(entry.label));
    await refreshHistory();
  } catch {
    // Leave the list as it was if storage fails.
  }
  // Don't reopen a list the reader closed or replaced while this was saving.
  if (request === pastSearchRequest) showPastSearches();
}

function initPastSearches() {
  input.addEventListener('focus', showPastSearches);
  input.addEventListener('input', showPastSearches);
  input.addEventListener('click', () => {
    if (pastSearches.hidden) showPastSearches();
  });
  input.addEventListener('blur', closePastSearches);
  pastSearches.addEventListener('mousedown', (event) => event.preventDefault());
  pastSearches.addEventListener('click', async (event) => {
    const option = event.target.closest('.past-search');
    if (!option || busy) return;
    const index = Number(option.dataset.index);
    if (event.target.closest('.past-search-remove')) removePastSearch(index);
    else choosePastSearch(index);
  });
}

export {
  pastSearchItems, pastSearchActive, closePastSearches, setPastSearchActive, choosePastSearch,
  removePastSearch, initPastSearches,
};
