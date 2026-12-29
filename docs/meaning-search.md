# Meaning search

Meaning search finds verses on the same theme as a search even when they share no words. It adds two things to the reader:

- **Related in meaning.** Below the exact keyword results of a Text search, on the first page, a section lists up to 10 more verses whose meaning is closest to the query. Verses already on the keyword page are left out.
- **Similar passages.** The verse menu (☆) has a **Similar passages** button that lists the 20 verses closest in meaning to that verse. Verses within two verses of it in the same chapter are left out, because they are similar only because they continue it.

The feature is optional. Without a matching index the page hides both parts, and nothing else changes.

## How it works

1. **Offline, once.** `build-meaning-index.js` runs a small sentence model, [all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2), over every NASB verse and writes one 384-number vector per verse to a sidecar file next to the Bible database, `<bible-db-path>.meaning`. Vectors are stored as int8 values with a scale each, about 12 MB for 31,000 verses.
2. **On the server.** At startup the server reads the sidecar into memory and checks it against the NASB text in the database. A query is a dot product with every stored vector in plain JavaScript, a few milliseconds of work. The server never runs a model and has no npm dependencies.
3. **In the browser.** When the reader turns to Text search, the page quietly loads [Transformers.js](https://huggingface.co/docs/transformers.js) from jsDelivr and the quantized model (about 23 MB) from Hugging Face. The browser keeps both in its cache. Keyword results appear at once. The browser then turns the query into a vector and sends it to the server, and the related verses fill in below. If the browser asks to save data, the model loads only when a search needs it.

Similar passages use the stored vectors only, so they work without the model in the browser.

## Building the meaning index

Build the index on your own computer, not on the small VPS. The model runtime takes about 750 MB of disk and several hundred MB of memory, which is too much for a 1 GB server. The result is one file that you copy to the server.

### 1. One-time setup

1. Install Node.js 22.13 or later, the same version the server needs.
2. Clone the repository and put a copy of the same Bible database the server uses at `data/bcv.db`. The index is checked against the database's NASB text, so it must be the same text.
3. In the repository folder, install the model runtime without adding it to `package.json`:

   ```sh
   npm install --no-save @huggingface/transformers@4.3.2
   ```

   Git ignores the `node_modules/` folder it creates. Keep this version in step with `transformersVersion` in `meaning-search.js`, which the browser uses.

### 2. Build

```sh
node build-meaning-index.js
```

The first run downloads the model, about 90 MB, from Hugging Face and caches it inside `node_modules`. Later runs reuse it. The builder prints its progress every few seconds with an estimate of the time left, so you know early how long it will take. On a recent laptop it should be minutes, not hours. It ends with a summary like this:

```
Meaning index written to /path/to/data/bcv.db.meaning
31,102 verses, 384 dimensions, 11.6 MB, <seconds> s
```

Options:

| Setting | Default | Purpose |
| --- | --- | --- |
| First argument or `BIBLE_DB_PATH` | `data/bcv.db` | Bible database to read. It is opened read-only. |
| Second argument or `MEANING_INDEX_PATH` | `<bible-db-path>.meaning` | Where to write the index |
| `MEANING_TRANSLATION` | `NASB` | Translation whose text is embedded |
| `MEANING_MODEL` | `Xenova/all-MiniLM-L6-v2` | Model to embed with. The browser loads the same model for queries. |
| `MEANING_DTYPE` | `fp32` | Model precision for the build. The browser uses `q8`. |

The builder writes to a temporary file and renames it when it is done, so a stopped build never leaves a half-written index.

### 3. Install on the server

1. Copy `data/bcv.db.meaning` to the server, next to its `bcv.db`. If the server uses `BIBLE_DB_PATH`, put it at that path plus `.meaning`, or set `MEANING_INDEX_PATH` for the server.
2. Restart the server.

### 4. Check that it worked

- The server log has no line starting `Meaning search unavailable`. That line says what is wrong, for example an index built from different text.
- `curl -s http://127.0.0.1:3000/api/similar/43/3/16?limit=3` returns JSON with three `matches`. Without an index it returns 503.
- In the browser, the verse menu (☆) shows **Similar passages**, and a Text search shows a **Related in meaning** section under the keyword results. The first search on a device takes longer while the model downloads.

### Rebuilding

Rebuild only when the embedded text changes. After you swap in a new database:

1. Stop the server and replace `bcv.db` as usual.
2. Start the server. If the log says `Meaning search unavailable: The meaning index does not match the NASB text`, the text changed. Meaning search stays off and everything else works.
3. Copy the new database to your computer, run `node build-meaning-index.js` again, copy the new `bcv.db.meaning` to the server and restart it.

If the NASB text is unchanged, the old index keeps working with the new database.

## Server checks

The index header records the model, the embedded translation, the number of verses and a SHA-256 fingerprint of each verse's coordinates and text. At startup the server reads that translation's verses from the database and recomputes the fingerprint. A missing index turns the feature off quietly. An index that doesn't match, or a damaged file, turns it off with a line in the log.

## HTTP contract

| Request | Response |
| --- | --- |
| `GET /api/meaning-search?v={vector}` | `{ edition, matches }`. `v` is the query vector as base64url int8 values, one byte per dimension. Optional parameters are `limit` (1–50, default 10), `book={bookId}`, `edition` (a translation ID for the returned text, default `NASB`) and `exclude`, a comma-separated list of up to 100 `book:chapter:verse` references to leave out. |
| `GET /api/similar/{bookId}/{chapter}/{verse}` | `{ source, edition, matches }` for verses closest to the stored vector of that verse, leaving out the verse and its neighbors within two verses. Takes `limit`, `book` and `edition` as above. A verse without a vector returns 404. |

Matches carry `bookId`, `chapter`, `verse`, `score` (cosine similarity, rounded to three places), `text`, and the same optional `original`, `language` and `lxx` fields as text search. Invalid input returns 400 with `error`. Both routes return 503 when there is no index. Responses use `Cache-Control: no-store`, because the index can be rebuilt without the database changing.

## Sidecar format

A little-endian binary file: the 8 bytes `SSMEAN01`, a uint32 header length, the JSON header, then, each starting on a 4-byte boundary, one uint32 verse key per verse (`book << 16 | chapter << 8 | verse`, in canonical order), one float32 scale per verse, and the int8 vectors, `dimensions` bytes per verse. The header holds `version`, `model`, `dtype`, `dimensions`, `count`, `translation`, `pooling`, `fingerprint` and `built`.

## Privacy and content security

The query is embedded in the browser. Only its vector reaches the server, and no query text goes to Hugging Face or jsDelivr, which serve only the library and model files. When the index is present, the reader page's Content-Security-Policy also allows scripts from `cdn.jsdelivr.net` and `blob:` URLs, WebAssembly, and connections to jsDelivr and Hugging Face. Without an index the policy stays `default-src 'self'`. The library URL pins an exact version.

The iOS client doesn't offer meaning search yet.
