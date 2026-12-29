# Scripture Reader

Scripture Reader is a fast Bible lookup tool for sermons, Bible study and personal reading. Type one or more references, such as `John 3; Gen 1:1–3; Rom 8:1, 28`, and read the English text with the Hebrew, Septuagint (LXX) or Greek New Testament text beneath each verse.

It runs as a web app (installable as a PWA, with offline reading) served by a single Node.js process, plus a native SwiftUI client for iPhone and iPad in [`ios/`](ios/README.md).

## Features

- **Reference lookup.** Flexible parsing of book names, abbreviations, ranges, verse lists, cross-chapter ranges and shorthand (`:18–21`, `v20`, `ch 4`) relative to the last reference.
- **Several English translations.** NASB 1995, KJV, ASV and LEB, each on its own line under the verse, with optional highlighting of the differences. Tag a reference with `@KJV` to choose translations for one passage.
- **Original languages.** Hebrew and LXX lines for the Old Testament, Greek for the New, plus an interlinear view.
- **Word details.** Select an original-language word for its lemma, Strong's number, morphology, definitions and occurrences across the Bible.
- **Text search.** Whole-word and phrase search in the primary translation, filterable by book.
- **Cross-language search.** Combine Hebrew, Greek and English clauses, such as `LXX:@G2316 AND NAS95:God`.
- **Cross-references.** A per-verse list and chart built from the OpenBible.info dataset.
- **Meaning search (optional).** Verses related in meaning under Text search results, and **Similar passages** for any verse, from verse vectors built offline. See [Meaning search](docs/meaning-search.md).
- **Reading aids.** Highlights, bookmarks, verse notes, reading plans, history, a passage picker, themes and font settings.
- **Sermon mode and Session Notes.** Stack passages as a sermon goes on, and capture session notes that sync across devices.
- **Offline reading.** A service worker and IndexedDB cache reopen saved passages without the server.

## Requirements

- **Node.js 22.16 or later**, for the built-in `node:sqlite` module with full-text search (FTS5). There are no npm dependencies and no build step.
- **The Bible database, `data/bcv.db`** (about 359 MiB). It is not in this repository because it holds licensed texts. Provision it separately. The expected schema is in the [SQLite contract](docs/app-spec.md#sqlite-contract).

## Quick start

```sh
git clone https://github.com/balain/awsu7.git
cd awsu7
mkdir -p data && cp /path/to/bcv.db data/bcv.db
node scripts/check-database.js   # optional: looks for known text and tagging problems
node build-cross-index.js   # optional: enables Cross-language search
node server.js
```

Open <http://127.0.0.1:3000> and look up `John 3:16`.

The server listens on the loopback interface only. For remote access, put it behind a reverse proxy that terminates HTTPS.

## Configuration

All settings are environment variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Listening port |
| `BIBLE_DB_PATH` | `data/bcv.db` | Read-only Bible database |
| `CROSS_SEARCH_DB_PATH` | `<BIBLE_DB_PATH>.cross-search` | Cross-language search index, built by `build-cross-index.js` |
| `MEANING_INDEX_PATH` | `<BIBLE_DB_PATH>.meaning` | Optional meaning-search index, built by `build-meaning-index.js` |
| `NAS95_ALIGNMENT_PATH` | unset | Optional reviewed NAS95 interlinear alignments |
| `SESSION_NOTES_KEY` | unset | Enables Session Notes and annotation sync. Use at least 32 characters, for example `openssl rand -hex 24`. |
| `SESSION_NOTES_DB_PATH` | `data/session-notes.sqlite` | Writable Session Notes database |
| `TRUST_PROXY` | unset | Set to `1` behind a reverse proxy that appends the client address to `X-Forwarded-For` |

Nothing may write the Bible database while the server runs. To replace it, stop the server, swap the file, rebuild the cross-language index and restart. Restart the server after changing app files too, because it loads static assets at startup.

## Building the meaning-search index

Meaning search is optional. It needs one file of verse vectors, built once on your own computer (not the small VPS) and copied next to the database. The full guide, with options and how to rebuild, is in [Meaning search](docs/meaning-search.md#building-the-meaning-index).

1. **Set up once.** Install Node.js 22.13 or later, clone this repository, and put a copy of the server's Bible database at `data/bcv.db`. Then install the model runtime, which takes about 750 MB and isn't added to `package.json`:

   ```sh
   npm install --no-save @huggingface/transformers@4.3.2
   ```

2. **Build.** Run:

   ```sh
   node build-meaning-index.js
   ```

   The first run downloads the all-MiniLM-L6-v2 model (about 90 MB). The builder shows its progress and time left, and writes `data/bcv.db.meaning`, about 12 MB. Pass other paths as the first and second arguments, or set `BIBLE_DB_PATH` and `MEANING_INDEX_PATH`.

3. **Install.** Copy `bcv.db.meaning` next to `bcv.db` on the server and restart it.

4. **Check.** The server log has no `Meaning search unavailable` line, `curl -s 'http://127.0.0.1:3000/api/similar/43/3/16?limit=3'` returns three matches, and the verse menu (☆) shows **Similar passages**.

5. **Rebuild** after replacing the database if the server logs that the index no longer matches the NASB text. Until then meaning search stays off and everything else works.

## Manage English translations

See the [Translation Management Guide](docs/translation-guide.html) for a walkthrough, book codes, troubleshooting and recovery. Open it from **Manage translations → Translation Management Guide** or open the HTML file locally. Download example files in [CSV](docs/sample.csv), [TSV](docs/sample.tsv) or [plain text](docs/sample.txt).

Set `TRANSLATION_ADMIN_KEY` to a dedicated random key of at least 32 characters (for example, generate one with `openssl rand -hex 32`) in the server environment and restart once. Keep the key private. Open the reader directly at <http://127.0.0.1:3000>, then **Settings → English translations → Manage translations**. Exclude `/api/translations` from reverse proxy routes. Removing the key disables local administration while keeping published translations available to readers.

1. Enter the key and choose **Add a translation**. Provide a unique uppercase ID, name, link, credit and optional edition. Use texts you have permission to serve and cache.
2. Load or paste UTF-8 CSV or TSV with four columns in order (`book,chapter,verse,text`, optional header), or plain text like `John 3:16 Example text`. Use one physical line per verse, with no markup. Quote CSV text containing commas and double embedded quotes. The JSON request limit is 16 MiB.
3. Choose **Check and preview**. Correct flagged lines in the editor. Review the sample and missing ranges, including any intentional omissions, then publish. Check a reference with the new tag and run Text search with the edition first in Settings.
4. Choose an imported edition to edit registration, replace its entire text or remove it. Keep source files for recovery. **Validate databases** runs SQLite integrity and foreign key checks on both databases and verifies the imported index. Run it during quiet periods because checks and imports can pause requests.

The app stores registrations, verses and full-text search in `TRANSLATION_DB_PATH` (default `<resolved Bible database path>.translations`). Use a distinct, writable local file and one server process. Include it in stopped-server backups. Built-in translations remain read-only. No cross-language rebuild is needed for imports.

### Remote administration over Tailscale Serve

The optional VPN manager uses a separate loopback listener. Keep the public proxy pointed only at the normal reader. Choose an unused HTTPS port on the Tailscale node and check existing routes with `tailscale serve status`. For example, set these service environment variables, substituting the node’s actual DNS name, your Tailscale login and a fresh secret generated with `openssl rand -hex 32`.

```ini
TRANSLATION_VPN_ORIGIN=https://reader.example.ts.net:8443
TRANSLATION_VPN_USERS=admin@example.org
TRANSLATION_VPN_KEY=<separate-random-secret>
TRANSLATION_VPN_PORT=3100
```

Restart the app. On the same host run `tailscale serve --bg --https=8443 http://127.0.0.1:3100`. Open the configured HTTPS origin from an authorized user’s untagged device and enter the VPN key. See the [guide](docs/translation-guide.html#vpn) for verification and shutdown and the [Serve CLI reference](https://tailscale.com/docs/reference/tailscale-cli/serve) for port options.

## Operations

- **Health check.** Request `/` and `/api/chapters/1/1`.
- **Back up Session Notes** while the server runs: `mkdir -p backups && node scripts/backup-session-notes.js backups/notes.sqlite`. It refuses to overwrite an existing file.
- **NAS95 interlinear alignments.** `scripts/build-nas95-alignments.js` checks fingerprints and imports reviewed groups. `scripts/project-nas95-candidates.py` drafts candidates for review. See the [interlinear specification](docs/interlinear-spec.md).

The full runbook, including deployment on a small VPS, is in [Running and operating the app](docs/app-spec.md#running-and-operating-the-app).

## Tests

```sh
npm test
```

The tests use Node's built-in test runner and need neither the database nor any npm packages. For the iOS tests, see [`ios/README.md`](ios/README.md).

## Project layout

| Path | Contents |
| --- | --- |
| `index.html`, `app.js`, `styles.css` | Web client shell, main module and styles |
| `*.js` beside them | Browser modules (parser, picker, history, interlinear, annotations and more) and server modules (search, cross-references, word details, HTTP caching) |
| `*.test.js` | Tests, one per module |
| `server.js` | HTTP server and API |
| `build-cross-index.js` | Builds the cross-language search index |
| `build-meaning-index.js` | Builds the optional meaning-search index |
| `scripts/check-database.js`, `scripts/repair-database.js` | Check the Bible database, and write a corrected copy |
| `scripts/` | Maintenance scripts |
| `docs/` | Specifications and design notes |
| `ios/` | SwiftUI client |

A per-file breakdown is in [Architecture and data](docs/app-spec.md#architecture-and-data).

## Documentation

- [App specification](docs/app-spec.md): behavior, architecture, HTTP API and acceptance checks
- [Cross-references](docs/cross-references.md)
- [Cross-language search](docs/cross-language-search-spec.md)
- [Meaning search](docs/meaning-search.md)
- [Interlinear](docs/interlinear-spec.md)
- [Text search plan](docs/text-search-plan.md)
- [Token corpus format](<docs/Token Corpus Format — Specification.md>)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The code in this repository is released under the [MIT License](LICENSE).

The MIT License does not cover the Bible texts or other data that the app serves. Those keep their own terms:

- New American Standard Bible® (NASB), Copyright © 1960, 1971, 1977, 1995 by The Lockman Foundation. Used by permission.
- Lexham English Bible, Copyright 2012 Logos Bible Software.
- American Standard Version (1901) is in the public domain. The King James Version is in the public domain outside the United Kingdom; in the UK, Crown rights apply.
- Cross-references are from [OpenBible.info](https://www.openbible.info/labs/cross-references/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Credits for each translation are in [`translations.json`](translations.json), and the app shows dictionary and data credits under **Settings → Credits**. If you provision your own database, make sure you have the rights to the texts you load.
