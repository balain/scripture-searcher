import { books } from './reference-parser.js';
import { plural } from './page-helpers.js';

// Offline reading: the service worker keeps the app and every chapter read on this device.
const offlineBook = document.querySelector('#offline-book');
const offlineUsage = document.querySelector('#offline-usage');
const offlineStatus = document.querySelector('#offline-status');
const offlineDownload = document.querySelector('#offline-download');
const offlineCancel = document.querySelector('#offline-cancel');
const offlineClear = document.querySelector('#offline-clear');
let offlineRequest;

const chapterCacheNames = async () => (await caches.keys()).filter((name) => name.startsWith('chapters-'));
const megabytes = (bytes) => (bytes / 1e6).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' MB';

async function showOfflineUsage() {
  if (!('caches' in window) || !navigator.serviceWorker) {
    offlineUsage.textContent = 'This browser can’t save chapters for offline reading.';
    for (const control of [offlineBook, offlineDownload, offlineClear]) control.disabled = true;
    return;
  }
  try {
    let count = 0;
    for (const name of await chapterCacheNames()) {
      count += (await (await caches.open(name)).keys()).filter((request) => request.url.includes('/api/chapters/')).length;
    }
    const usage = (await navigator.storage?.estimate?.())?.usage;
    offlineUsage.textContent = plural(count, 'chapter') + ' saved' + (usage ? ' · ' + megabytes(usage) + ' of storage in use' : '') + '.';
  } catch {
    offlineUsage.textContent = 'Offline storage is unavailable in this browser.';
  }
}

function initOffline() {
  for (const [index, [, name, chapters]] of books.entries()) offlineBook.add(new Option(name + ' (' + plural(chapters, 'chapter') + ')', index + 1));

  offlineDownload.addEventListener('click', async () => {
    if (offlineRequest) return;
    if (!navigator.serviceWorker.controller) {
      offlineStatus.textContent = 'Offline saving starts once the page has reloaded. Reload and try again.';
      return;
    }
    const bookIds = offlineBook.value === 'all' ? books.map((_, index) => index + 1) : [Number(offlineBook.value)];
    const paths = bookIds.flatMap((bookId) => Array.from({ length: books[bookId - 1][2] }, (_, index) => bookId + '/' + (index + 1)));
    const request = new AbortController();
    offlineRequest = request;
    offlineDownload.hidden = true;
    offlineCancel.hidden = false;
    let next = 0;
    let done = 0;
    let failed = 0;
    const report = () => { offlineStatus.textContent = 'Saving ' + done + ' of ' + plural(paths.length, 'chapter') + '…'; };
    report();
    // A few requests at a time; chapters already saved come straight from the cache.
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < paths.length && !request.signal.aborted) {
        const path = paths[next++];
        try {
          const url = '/api/chapters/' + path;
          const response = await fetch(url, { signal: request.signal });
          await response.arrayBuffer();
          // Count only what the worker actually saved; a full disk lets fetches succeed unsaved.
          if (!response.ok || !(await caches.match(url))) failed++;
        } catch {
          if (request.signal.aborted) return;
          failed++;
        }
        done++;
        if (done % 10 === 0) report();
      }
    }));
    offlineRequest = undefined;
    offlineDownload.hidden = false;
    offlineCancel.hidden = true;
    offlineStatus.textContent = request.signal.aborted
      ? 'Download cancelled. ' + plural(done - failed, 'chapter') + ' saved.'
      : failed
        ? 'Saved ' + (done - failed) + ' of ' + plural(paths.length, 'chapter') + '. Reconnect and download again to finish.'
        : 'Saved ' + plural(paths.length, 'chapter') + ' for offline reading.';
    showOfflineUsage();
  });
  offlineCancel.addEventListener('click', () => offlineRequest?.abort());
  offlineClear.addEventListener('click', async () => {
    offlineRequest?.abort();
    try {
      await Promise.all((await chapterCacheNames()).map((name) => caches.delete(name)));
      offlineStatus.textContent = 'Saved chapters cleared.';
    } catch {
      offlineStatus.textContent = 'Could not clear saved chapters.';
    }
    showOfflineUsage();
  });
  document.querySelector('#offline-reading').addEventListener('toggle', (event) => {
    if (event.target.open) showOfflineUsage();
  });
  navigator.serviceWorker?.register('/sw.js').catch(() => {});
}

export { initOffline };
