const http = require('node:http');
const { createHash } = require('node:crypto');
const { readFileSync, realpathSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createWordLookup } = require('./word-details');
const { createCrossReferenceLookup } = require('./cross-references');
const { createTextSearch, createIndexedVerseSearch } = require('./text-search');
const { attachCrossIndex, defaultIndexPath } = require('./cross-index');
const { createCrossSearch, parseCrossRequest, SearchTimeout } = require('./cross-search');
const { createAlignmentIndex } = require('./nas95-alignments');
const { createSessionNotes } = require('./session-notes-store');
const { createMeaningSearch, defaultMeaningPath, loadMeaningIndex } = require('./meaning-index');
const { matchesTag, precompress, sendBody, weakTag } = require('./http-cache');
const { findBrowserModules } = require('./browser-modules');

const port = process.env.PORT || 3000;
const dbPath = process.env.BIBLE_DB_PATH || join(__dirname, 'data', 'bcv.db');
const sourcePath = realpathSync(dbPath);
const sourceStat = statSync(sourcePath);
const db = new DatabaseSync(sourcePath, { readOnly: true });
// Nothing writes the Bible database while the server runs, so keep the shared lock between
// reads. Otherwise every query re-acquires a file lock, which costs about 40 ms on network
// filesystems such as SMB. Attached databases (the cross-search index) inherit this mode.
db.exec('PRAGMA cache_size = -2048; PRAGMA busy_timeout = 1000; PRAGMA locking_mode = EXCLUSIVE');
const books = new Map(db.prepare('SELECT id, name, chapters, testament FROM book_meta').all().map((book) => [book.id, book]));
const { lookUpWord, lookUpUsage, lookUpOccurrences, findWordOffsets, lookUpInterlinearChapter } = createWordLookup(db, books);
// English translations come from translations.json, limited to those stored in the database.
const storedTranslations = new Set(db.prepare('SELECT DISTINCT translation FROM verses').all().map(({ translation }) => translation));
const builtins = JSON.parse(readFileSync(join(__dirname, 'translations.json'), 'utf8'))
  .filter(({ id }) => storedTranslations.has(id));
const translationIds = builtins.map(({ id }) => id);
if (!translationIds.includes('NASB')) throw new Error('The Bible database has no NASB text.');
const englishSearches = new Map();
const getEnglishSearch = (edition = 'NASB') => {
  if (!englishSearches.has(edition)) englishSearches.set(edition, createIndexedVerseSearch(imported.has(edition) ? store.db : db, edition));
  return englishSearches.get(edition);
};
let searchText;
const indexPath = process.env.CROSS_SEARCH_DB_PATH || defaultIndexPath(dbPath);
let crossSearchIndex;
let nas95Alignments;
try {
  nas95Alignments = createAlignmentIndex(process.env.NAS95_ALIGNMENT_PATH, db);
} catch (error) {
  console.error('NAS95 interlinear unavailable:', error.message);
}
const baseQuery = db.prepare(`
  SELECT verse, text
  FROM verses
  WHERE translation = ? AND book_id = ? AND chapter = ? AND verse BETWEEN ? AND ?
  ORDER BY verse
`);
const septuagintQuery = db.prepare(`
  SELECT verse, surface
  FROM tokens
  WHERE corpus = 'LXX' AND book_id = ? AND chapter = ? AND verse BETWEEN ? AND ? AND surface <> ''
  ORDER BY verse, word_num
`);
const verseCountsQuery = db.prepare(`
  SELECT book_id, chapter, MAX(verse) AS last_verse
  FROM verses
  GROUP BY book_id, chapter
`);
const verseCounts = [...books.values()]
  .sort((a, b) => a.id - b.id)
  .map((book) => new Array(book.chapters).fill(0));
for (const { book_id: bookId, chapter, last_verse: lastVerse } of verseCountsQuery.iterate()) {
  const bookCounts = verseCounts[bookId - 1];
  if (bookCounts && chapter >= 1 && chapter <= bookCounts.length) {
    bookCounts[chapter - 1] = lastVerse;
  }
}
// Meaning search is optional. Without a matching sidecar the page hides it.
let meaningSearch;
try {
  const meaningIndex = loadMeaningIndex(db, process.env.MEANING_INDEX_PATH || defaultMeaningPath(dbPath));
  if (meaningIndex) meaningSearch = createMeaningSearch(meaningIndex);
} catch (error) {
  console.error('Meaning search unavailable:', error.message);
}
const { vpnConfig, createAccess } = require('./translation-access');
const vpn = vpnConfig(process.env);
const adminKey = process.env.TRANSLATION_ADMIN_KEY;
if (adminKey && adminKey.length < 32) throw Error('Use at least 32 characters for TRANSLATION_ADMIN_KEY.');
const authorize = createAccess(adminKey, vpn);
const storePath = process.env.TRANSLATION_DB_PATH || sourcePath + '.translations';
const store = adminKey || vpn || require('node:fs').existsSync(storePath)
  ? require('./translation-store').openStore(storePath, db, verseCounts,
    new Set([...storedTranslations, 'NAS95', 'LXX', 'WLC'].map((id) => id.toUpperCase()))) : null;
const imported = new Set();
const importedQuery = store?.db.prepare('SELECT verse,text FROM verses WHERE translation=? AND book_id=? AND chapter=? AND verse BETWEEN ? AND ? ORDER BY verse');
const queryFor = (id) => imported.has(id) ? importedQuery : baseQuery;
const verseQuery = {
  get: (id, ...args) => queryFor(id).get(id, ...args),
  iterate: (id, ...args) => queryFor(id).iterate(id, ...args),
};
const { lookUpCrossReferences, summarizeChapter } = createCrossReferenceLookup(db, verseCounts, verseQuery, translationIds);
const serveSessionNotes = createSessionNotes({
  path: process.env.SESSION_NOTES_DB_PATH || join(__dirname, 'data', 'session-notes.sqlite'),
  key: process.env.SESSION_NOTES_KEY,
  trustProxy: process.env.TRUST_PROXY === '1',
  verseCounts,
});
const noCrossReferences = { total: 0, bookCount: 0 };
const verseCountsBody = Buffer.from(JSON.stringify(verseCounts));
const verseCountsBasePath = '/api/verse-counts';
const verseCountsPath = verseCountsBasePath + '/' + createHash('sha256').update(verseCountsBody).digest('hex');
function escapeAttribute(value) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
// Scripture API responses change only when the database, the NAS95 alignment, or the server
// code changes, so one validator covers them all. Browsers revalidate and get 304 otherwise.
const serverSources = Object.keys(require.cache).filter((file) => file.startsWith(__dirname) && !file.includes('node_modules'));
let assets, dataTag;
// Raise this when chapter or interlinear responses change for the same Scripture data, in shape or
// in content. Browsers then drop the chapters they saved in the old format.
const chapterFormat = 2;
function refreshReader() {
  const editions = store?.list() ?? [];
  imported.clear();
  for (const { id } of editions) imported.add(id);
  const translations = [...builtins, ...editions];
  translationIds.splice(0, translationIds.length, ...translations.map(({ id }) => id));
  englishSearches.clear();
  searchText = createTextSearch(db, books, getEnglishSearch, translationIds);
  const scriptureData = [
    sourcePath, sourceStat.size, sourceStat.mtimeMs, nas95Alignments?.metadata.releaseId ?? null, translations,
  ];
  dataTag = weakTag(JSON.stringify([
    ...scriptureData,
    ...serverSources.sort().map((file) => createHash('sha256').update(readFileSync(file)).digest('hex')),
  ]));

  const indexHtml = readFileSync(join(__dirname, 'index.html'), 'utf8')
    .replaceAll('__APP_VERSION__', escapeAttribute(require('./package.json').version))
    .replace('data-verse-counts-url="' + verseCountsBasePath + '"', 'data-verse-counts-url="' + verseCountsPath + '"')
    .replace('data-nas95-alignment=""', 'data-nas95-alignment="' + (nas95Alignments?.metadata.releaseId ?? '') + '"')
    .replace('<!-- translation-manager -->', adminKey ? '<a href="/translations">Manage translations</a>' : '')
    .replace('data-translations="[]"', () => 'data-translations="' + escapeAttribute(JSON.stringify(translations)) + '"')
    .replace('data-dataset=""', 'data-dataset="' + escapeAttribute(dataTag) + '"')
    .replace('data-meaning-search=""', () => 'data-meaning-search="' +
      (meaningSearch ? escapeAttribute(JSON.stringify({ model: meaningSearch.model, dimensions: meaningSearch.dimensions })) : '') + '"');
  function asset(body, type) {
    return { body, type, etag: weakTag(body), variants: precompress(body) };
  }
  assets = new Map([
    ['/', [Buffer.from(indexHtml), 'text/html']],
    ...findBrowserModules(__dirname).map((file) => ['/' + file, [readFileSync(join(__dirname, file)), 'text/javascript']]),
    ['/styles.css', [readFileSync(join(__dirname, 'styles.css')), 'text/css']],
    ['/manifest.webmanifest', [readFileSync(join(__dirname, 'manifest.webmanifest')), 'application/manifest+json']],
    ['/icons/icon-180.png', [readFileSync(join(__dirname, 'icons', 'icon-180.png')), 'image/png']],
    ['/icons/icon-192.png', [readFileSync(join(__dirname, 'icons', 'icon-192.png')), 'image/png']],
    ['/icons/icon-512.png', [readFileSync(join(__dirname, 'icons', 'icon-512.png')), 'image/png']],
  ].map(([path, [body, type]]) => [path, asset(body, type)]));


  // The offline worker carries a version built from every app file and the data validator, so
  // any release or dataset change installs a new worker, which replaces the saved app files. The
  // saved chapters have their own version, so they are replaced only when they would be out of date.
  const offlineFiles = [...assets.keys(), verseCountsPath];
  const workerTemplate = readFileSync(join(__dirname, 'sw.js'), 'utf8');
  const workerVersion = weakTag(JSON.stringify([workerTemplate, ...[...assets.values()].map(({ etag }) => etag), dataTag])).slice(3, -1);
  const chaptersVersion = weakTag(JSON.stringify([chapterFormat, ...scriptureData])).slice(3, -1);
  const workerBody = Buffer.from(workerTemplate
    .replace("'__VERSION__'", JSON.stringify(workerVersion))
    .replace("'__CHAPTERS_VERSION__'", JSON.stringify(chaptersVersion))
    .replace('__APP_FILES__', JSON.stringify(offlineFiles)));
  assets.set('/sw.js', asset(workerBody, 'text/javascript'));

  if (adminKey || vpn) {
    for (const [file, type] of [['translation-guide.html', 'text/html'], ['sample.csv', 'text/csv'],
      ['sample.tsv', 'text/tab-separated-values'], ['sample.txt', 'text/plain']]) {
      assets.set('/docs/' + file, asset(readFileSync(join(__dirname, 'docs', file)), type));
    }
    assets.set('/translations', asset(readFileSync(join(__dirname, 'translation-manager.html')), 'text/html'));
    assets.set('/translation-manager.js', asset(readFileSync(join(__dirname, 'translation-manager.js')), 'text/javascript'));
  }
}
refreshReader();

// Meaning search loads its model library from jsDelivr and the model weights from Hugging Face,
// so the reader page allows those hosts only when the feature is on. The library runs
// WebAssembly and imports its runtime from a blob URL.
const contentSecurityPolicy = "default-src 'self'; base-uri 'none'; frame-ancestors 'none'" + (meaningSearch
  ? "; script-src 'self' https://cdn.jsdelivr.net blob: 'wasm-unsafe-eval'" +
    "; connect-src 'self' https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co" +
    "; worker-src 'self' blob:"
  : '');

function sendJson(req, res, status, body, { cacheable = status === 200 } = {}) {
  if (cacheable && matchesTag(req.headers['if-none-match'], dataTag)) {
    res.writeHead(304, { ETag: dataTag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' }).end();
    return;
  }
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (cacheable) Object.assign(headers, { 'Cache-Control': 'no-cache', ETag: dataTag });
  else headers['Cache-Control'] = 'no-store';
  sendBody(req, res, status, headers, Buffer.from(JSON.stringify(body)));
}

const chapterRange = [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];

function readOriginals(book, chapter, range) {
  const translation = book.testament === 'NT' ? 'GNT' : 'Heb';
  const language = translation === 'GNT' ? 'greek' : 'hebrew';
  const verses = new Map();
  for (const { verse, text } of verseQuery.iterate(translation, book.id, chapter, ...range)) {
    verses.set(verse, text ? { original: text, language } : {});
  }
  if (book.testament === 'OT') {
    for (const { verse, surface } of septuagintQuery.iterate(book.id, chapter, ...range)) {
      const entry = verses.get(verse) ?? {};
      entry.lxx = entry.lxx ? entry.lxx + ' ' + surface : surface;
      verses.set(verse, entry);
    }
  }
  return verses;
}

function serveChapter(req, res, bookId, chapter) {
  const book = books.get(bookId);
  if (!book || chapter < 1 || chapter > book.chapters) {
    res.writeHead(404).end();
    return;
  }

  // Every stored English translation is returned so the reader can switch without refetching.
  // A translation without the verse has a null entry.
  const verses = new Map();
  const entry = (number) => {
    if (!verses.has(number)) {
      verses.set(number, { chapter, number, english: Object.fromEntries(translationIds.map((id) => [id, null])) });
    }
    return verses.get(number);
  };
  for (const id of translationIds) {
    for (const { verse, text } of verseQuery.iterate(id, bookId, chapter, ...chapterRange)) {
      entry(verse).english[id] = text || null;
    }
  }
  for (const [number, originals] of readOriginals(book, chapter, chapterRange)) {
    Object.assign(entry(number), originals);
  }
  // Don't let browsers keep a response that is missing its cross-reference counts.
  // HEAD reads them too, so its headers match GET.
  let cacheable = false;
  try {
    const counts = summarizeChapter(bookId, chapter);
    for (const verse of verses.values()) {
      verse.crossReferenceCounts = counts === null ? null : (counts[verse.number] ?? noCrossReferences);
    }
    cacheable = counts !== null;
  } catch (error) {
    console.error('Could not read chapter cross-reference counts:', error.message);
  }
  sendJson(req, res, 200, [...verses.values()].sort((a, b) => a.number - b.number), { cacheable });
}

function readSearchVerse(bookId, chapter, verse) {
  const english = verseQuery.get('NASB', bookId, chapter, verse, verse)?.text || undefined;
  return { text: english, ...readOriginals(books.get(bookId), chapter, [verse, verse]).get(verse) };
}

function loadCrossSearch() {
  crossSearchIndex ??= (async () => {
    try {
      await attachCrossIndex(db, sourcePath, sourceStat, indexPath);
      try {
        getEnglishSearch();
        return createCrossSearch(db, getEnglishSearch, readSearchVerse, findWordOffsets);
      } catch (error) {
        db.exec('DETACH DATABASE cross_search');
        throw error;
      }
    } catch (error) {
      crossSearchIndex = undefined;
      throw error;
    }
  })();
  return crossSearchIndex;
}

async function handleRequest(req, res, remote = false) {
  const path = req.url.split('?')[0];
  if (path === '/api/translations') {
    const reply = (status, body) => sendJson(req, res, status, body, { cacheable: false });
    const status = authorize(req, remote);
    if (status.retryAfter) {
      res.setHeader('Retry-After', String(status.retryAfter));
      return reply(429, { error: 'Too many failed attempts. Try again in ' + Math.ceil(status.retryAfter / 60) + ' minutes.' });
    }
    if (status !== 200) return reply(status, { error: status === 401 ?
      'Check the administrator key for this connection.' : 'Translation administration is unavailable for this connection.' });
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 16 * 1024 * 1024) return reply(413, { error: 'Request exceeds 16 MiB.' });
        chunks.push(chunk);
      }
      const result = store.run(JSON.parse(Buffer.concat(chunks).toString()));
      if (result.changed) refreshReader();
      return reply(200, { ...result, bundled: builtins.map(({ id }) => id) });
    } catch (error) {
      return reply(400, { error: error.message });
    }
  }
  const management = path === '/translations' || path === '/translation-manager.js' || path.startsWith('/docs/');
  if (remote) {
    if (!vpn.logins.has(req.headers['tailscale-user-login'])) return res.writeHead(403).end();
    if (path === '/') return res.writeHead(302, { Location: '/translations' }).end();
    if (!management && path !== '/styles.css') return res.writeHead(404).end();
  } else if (management && !adminKey) {
    return res.writeHead(404).end();
  }
  if (path === '/api/session-notes' || path.startsWith('/api/session-notes/')) {
    try {
      await serveSessionNotes(req, res, path);
    } catch (error) {
      console.error('Could not access session notes:', error.message);
      sendJson(req, res, 500, { error: 'Could not access session notes. Try again.' });
    }
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  if (path === '/favicon.ico') {
    res.writeHead(204).end();
    return;
  }
  if (path === verseCountsPath || path === verseCountsBasePath) {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': verseCountsBody.length,
      'Cache-Control': path === verseCountsPath ? 'public, max-age=31536000, immutable' : 'no-cache',
    }).end(req.method === 'HEAD' ? undefined : verseCountsBody);
    return;
  }
  if (path === '/api/search') {
    try {
      const result = searchText(new URLSearchParams(req.url.slice(path.length)));
      if (req.method === 'GET' && result.matches) {
        for (const match of result.matches) {
          const { bookId, chapter, verse } = match;
          Object.assign(match, readOriginals(books.get(bookId), chapter, [verse, verse]).get(verse));
        }
      }
      sendJson(req, res, result.error ? 400 : 200, result);
    } catch (error) {
      console.error('Could not search Bible text:', error.message);
      res.writeHead(500).end();
    }
    return;
  }
  const similarPath = path.match(/^\/api\/similar\/(\d{1,2})\/(\d{1,3})\/(\d{1,3})$/);
  if (path === '/api/meaning-search' || similarPath) {
    if (!meaningSearch) {
      sendJson(req, res, 503, { error: 'Meaning search is unavailable. Build the meaning index first.' });
      return;
    }
    try {
      const params = new URLSearchParams(req.url.slice(path.length));
      const result = similarPath
        ? meaningSearch.similarTo(...similarPath.slice(1).map(Number), params)
        : meaningSearch.byQuery(params);
      if (req.method === 'GET' && result.status === 200) {
        const edition = translationIds.includes(params.get('edition')) ? params.get('edition') : 'NASB';
        for (const match of result.body.matches) {
          const { bookId, chapter, verse } = match;
          match.text = verseQuery.get(edition, bookId, chapter, verse, verse)?.text || undefined;
          Object.assign(match, readOriginals(books.get(bookId), chapter, [verse, verse]).get(verse));
        }
        result.body.edition = edition;
      }
      // The meaning index can be rebuilt without changing the data validator.
      sendJson(req, res, result.status, result.body, { cacheable: false });
    } catch (error) {
      console.error('Could not run meaning search:', error.message);
      sendJson(req, res, 500, { error: 'Could not run meaning search. Try again.' });
    }
    return;
  }
  const crossReferencePath = path.match(/^\/api\/cross-references\/(\d{1,2})\/(\d{1,3})(?:\/(\d{1,3}))?$/);
  if (crossReferencePath) {
    try {
      const [, bookParam, chapterParam, verseParam] = crossReferencePath;
      const bookId = Number(bookParam);
      const chapter = Number(chapterParam);
      let result;
      if (verseParam !== undefined) {
        result = lookUpCrossReferences(bookId, chapter, Number(verseParam), new URLSearchParams(req.url.slice(path.length)));
      } else if (chapter < 1 || chapter > (books.get(bookId)?.chapters ?? 0)) {
        result = { status: 404, body: { error: 'Choose a valid chapter.' } };
      } else {
        const counts = summarizeChapter(bookId, chapter);
        result = counts === null
          ? { status: 503, body: { error: 'Cross-reference data is unavailable.' } }
          : { status: 200, body: counts };
      }
      sendJson(req, res, result.status, result.body);
    } catch (error) {
      console.error('Could not read cross-references:', error.message);
      res.writeHead(500, { 'Cache-Control': 'no-store' }).end();
    }
    return;
  }
  if (path === '/api/cross-search') {
    const request = parseCrossRequest(new URLSearchParams(req.url.slice(path.length)), books);
    if (request.error) {
      sendJson(req, res, 400, request);
      return;
    }
    let search;
    try {
      search = await loadCrossSearch();
    } catch (error) {
      console.error('Could not load cross-language search index:', error.message);
      sendJson(req, res, 503, { error: 'Cross-language search is unavailable. The Bible index may be missing or out of date.' });
      return;
    }
    try {
      // The cross-search index can be rebuilt or removed without changing the data validator.
      sendJson(req, res, 200, search(request), { cacheable: false });
    } catch (error) {
      if (error instanceof SearchTimeout) {
        sendJson(req, res, 503, { error: error.message });
      } else {
        console.error('Could not search Bible editions:', error.message);
        sendJson(req, res, 500, { error: 'Could not search Bible editions. Try again.' });
      }
    }
    return;
  }
  const interlinearPath = path.match(/^\/api\/interlinear\/(WLC|LXX|GNT)\/(\d{1,2})\/(\d{1,3})$/);
  if (interlinearPath) {
    const [, corpus, rawBook, rawChapter] = interlinearPath;
    const requestedEnglish = new URLSearchParams(req.url.slice(path.length)).get('english') ?? 'gloss';
    if (requestedEnglish !== 'gloss' && requestedEnglish !== 'nas95') {
      res.writeHead(400).end();
      return;
    }
    try {
      const book = Number(rawBook);
      const chapter = Number(rawChapter);
      const english = corpus === 'LXX' ? 'gloss' : requestedEnglish;
      const verses = lookUpInterlinearChapter(corpus, book, chapter);
      if (!verses) {
        res.writeHead(404).end();
      } else if (english === 'nas95' && !nas95Alignments) {
        res.writeHead(503).end();
      } else {
        const payload = { english, verses };
        if (english === 'nas95') {
          const alignment = nas95Alignments.chapter(corpus, book, chapter);
          const { releaseId, fingerprints } = nas95Alignments.metadata;
          Object.assign(payload, { releaseId, fingerprint: fingerprints.NAS95, groups: alignment.groups, targetTexts: alignment.texts });
          for (const line of verses) {
            for (const word of line.words) {
              word.groupIds = alignment.byWord.get(line.verse + ':' + word.wordNum) ?? [];
              word.english = null;
            }
          }
        }
        sendJson(req, res, 200, payload);
      }
    } catch (error) {
      console.error('Could not load interlinear:', error.message);
      res.writeHead(500).end();
    }
    return;
  }
  const wordPath = path.match(/^\/api\/words\/(WLC|LXX|GNT)\/(\d{1,2})\/(\d{1,3})\/(\d{1,3})\/(\d{1,5})(?:\/(usage)|\/occurrences\/(\d{1,2}|all)\/(all|exact))?$/);
  if (wordPath) {
    try {
      const [, corpus, book, chapter, verse, offset, usage, targetBook, mode] = wordPath;
      const location = [book, chapter, verse, offset].map(Number);
      const lookup = usage ? lookUpUsage : lookUpWord;
      const pageParam = new URLSearchParams(req.url.slice(path.length)).get('page') ?? '1';
      if (targetBook === 'all' && !/^[1-9]\d{0,4}$/.test(pageParam)) {
        res.writeHead(400).end();
        return;
      }
      const target = targetBook === 'all' ? 'all' : Number(targetBook);
      const word = mode ? lookUpOccurrences(corpus, ...location, target, mode, Number(pageParam)) : lookup(corpus, ...location);
      if (!word) {
        res.writeHead(404).end();
      } else {
        sendJson(req, res, 200, word);
      }
    } catch (error) {
      console.error('Could not read Bible word:', error.message);
      res.writeHead(500).end();
    }
    return;
  }
  const chapterPath = path.match(/^\/api\/chapters\/(\d{1,2})\/(\d{1,3})$/);
  if (chapterPath) {
    try {
      serveChapter(req, res, Number(chapterPath[1]), Number(chapterPath[2]));
    } catch (error) {
      console.error('Could not read Bible chapter:', error.message);
      res.writeHead(500).end();
    }
    return;
  }
  const asset = assets.get(path);
  if (!asset) {
    res.writeHead(404).end();
    return;
  }

  const { body, type, etag, variants } = asset;
  const headers = {
    'Cache-Control': 'no-cache',
    ETag: etag,
    'Content-Security-Policy': contentSecurityPolicy,
    'Referrer-Policy': 'no-referrer',
  };
  if (matchesTag(req.headers['if-none-match'], etag)) {
    res.writeHead(304, { ...headers, Vary: 'Accept-Encoding' }).end();
    return;
  }
  sendBody(req, res, 200, { ...headers, 'Content-Type': type.startsWith('image/') ? type : type + '; charset=utf-8' }, body, variants);
}

if (vpn) {
  http.createServer((req, res) => handleRequest(req, res, true)).listen(vpn.port, '127.0.0.1', () => {
    console.log('Translation administration for Tailscale Serve on 127.0.0.1:' + vpn.port);
  });
}
http.createServer(handleRequest).listen(port, '127.0.0.1', () => {
  console.log('listening on http://127.0.0.1:' + port);
  // Check the cross-language index now, so the first Cross search doesn't wait for the
  // full-file hash. A failed check is retried on the next Cross search, which returns 503.
  loadCrossSearch().catch((error) => console.error('Cross-language search unavailable:', error.message));
});
