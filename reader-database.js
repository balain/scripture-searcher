// The browser's IndexedDB schema. Pure, so `node --test` can check each upgrade path.
// Chapters for offline reading live in the service worker's cache, which serves any reference
// in a saved chapter, so passage text has no store of its own here.
const databaseName = 'scripture-reader';
const databaseVersion = 6;

function upgradeDatabase(database, oldVersion) {
  if (oldVersion === 0) {
    const history = database.createObjectStore('history', { keyPath: 'label' });
    history.createIndex('requested', 'requested');
  }
  // Highlights and bookmarks, keyed by `book:chapter:verse`. Clearing history leaves them.
  if (oldVersion < 5) database.createObjectStore('annotations', { keyPath: 'ref' });
  // Version 6 dropped the second copy of passage text. History and annotations stay.
  if (database.objectStoreNames.contains('passages')) database.deleteObjectStore('passages');
}

export { databaseName, databaseVersion, upgradeDatabase };
