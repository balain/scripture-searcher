# Scripture Reader changelog

## [Unreleased]

### Security

- Gitleaks scans for secrets in a pre-commit hook and in GitHub Actions on every pull request and push to `main`, and Git ignores SQLite files anywhere in the repository. See [Secret scanning](CONTRIBUTING.md#secret-scanning).

## [1.2.0] - 2026-12-29

### Added

- Meaning search: under Text search results, a **Related in meaning** section lists verses on the same theme even when the words differ, and each verse's ☆ menu has **Similar passages**. It turns on once you build the optional index with `node build-meaning-index.js`. See [Meaning search](docs/meaning-search.md). ([#20](https://github.com/balain/scripture-searcher/pull/20), [`62a231d`](https://github.com/balain/scripture-searcher/commit/62a231d))

## [1.1.0] - 2026-12-28

### Added

- Text search finds related word forms. End a word with `*` to match its start, as in `believ*`, or turn on **Forms** to also match endings such as -s, -ed, -ing and -eth, so `love` finds loves, loved and loving. Exact matching stays the default, and quoted phrases stay exact. ([#10](https://github.com/balain/scripture-searcher/issues/10), [`9f2d300`](https://github.com/balain/scripture-searcher/commit/9f2d30036451eb3d186ac28e5bf10a76f785c85f))
- GitHub Actions runs the tests on every push to `main` and every pull request, on Node.js 22.16 and 24. ([#18](https://github.com/balain/scripture-searcher/issues/18), [`f85a82c`](https://github.com/balain/scripture-searcher/commit/f85a82c0c719d338a13ca7a5dc0c0531c7e732d1))

### Changed

- Shared page helpers moved from `app.js` to `page-helpers.js`, the first step toward view modules that don't import `app.js`. A new test checks that every name a browser module imports exists. ([#15](https://github.com/balain/scripture-searcher/issues/15), [`6f40d74`](https://github.com/balain/scripture-searcher/commit/6f40d74774cb6327d0d11e5406e843db60051dbb))
- Settings groups its options under Reading, Lookup and Data headings, with Reading plan and Credits at the end, and the text preview sits beside the size and font controls on wider screens. Saved preferences are unchanged. ([#17](https://github.com/balain/scripture-searcher/issues/17), [`41c9f56`](https://github.com/balain/scripture-searcher/commit/41c9f56d54890e1ab9ddc6157cffcf63eddce95b))
- New Testament verses that the Greek edition leaves out, such as John 7:53–8:11, now say "Not in this Greek edition." instead of "Text unavailable.", on the web and iOS. Acts 19:41 says it is part of verse 40 in that edition. ([#5](https://github.com/balain/scripture-searcher/issues/5), [`2025511`](https://github.com/balain/scripture-searcher/commit/2025511bc16b371cc5ff1492f3b8cb96b375f342))
- Text search keeps verse positions in typed arrays instead of one object per verse, so the server uses far less memory as translations are searched: on a database of the same size, 61 MB instead of 123 MB after searching four translations. The cross-language `AND NOT` check no longer loads the whole NASB text at once. ([#12](https://github.com/balain/scripture-searcher/issues/12), [`7e3002a`](https://github.com/balain/scripture-searcher/commit/7e3002a0cbde65e47b22e258ed2cc3dc9805f0fb))
- The server checks the cross-language index against the Bible database in the background at startup, so the first Cross search no longer waits for the whole database to be hashed. The hash reads smaller chunks, so other requests pause for about 2 ms at a time instead of about 8 ms. ([#13](https://github.com/balain/scripture-searcher/issues/13), [`1d50449`](https://github.com/balain/scripture-searcher/commit/1d50449bed97f7f2411071889c9d1ae204fd49d8))
- The server finds the browser modules to serve by following imports from `app.js`, so a new module no longer has to be listed in `server.js`. Startup refuses to serve a test or server file that the page imports. ([#16](https://github.com/balain/scripture-searcher/issues/16), [`ba2a2a9`](https://github.com/balain/scripture-searcher/commit/ba2a2a947356c97d49bc2f36a2557d70b0e68336))
- Passage text now defaults to 18 px instead of 12 px. Readers who kept the old 12 px default get the new size, and any other size they chose stays. The iOS app still defaults to 12 points. ([#11](https://github.com/balain/scripture-searcher/issues/11), [`baf59d5`](https://github.com/balain/scripture-searcher/commit/baf59d53820bd6716cacc8ee8bf4f44597972209))
- The minimum Node.js version is now 22.16. Earlier versions of `node:sqlite` have no FTS5, so Text and Cross search fail on them. ([#18](https://github.com/balain/scripture-searcher/issues/18), [`f85a82c`](https://github.com/balain/scripture-searcher/commit/f85a82c0c719d338a13ca7a5dc0c0531c7e732d1))

### Removed

- The second copy of passage text in browser storage, with History's **Clear selected cache** and **Clear all cache** and its Cached and Uncached labels. Saved chapters, cleared under **Settings → Offline reading**, are now the one copy. The upgrade keeps history, highlights, bookmarks and notes. Browsers without service workers, such as plain HTTP on a non-local address, no longer keep passages for offline use. ([#14](https://github.com/balain/scripture-searcher/issues/14), [`c6d753a`](https://github.com/balain/scripture-searcher/commit/c6d753adc4d480524e2bfea9c1b2d126c1e78d17))

### Fixed

- Cross-references leave out links that OpenBible.info users voted down (negative votes), in the list, the book chart and the verse counts. Links with zero votes stay. Chapters saved for offline reading are refreshed once so their counts match. ([#7](https://github.com/balain/scripture-searcher/issues/7), [`26a7624`](https://github.com/balain/scripture-searcher/commit/26a76240fdaa511378276c491e32ac27cc5e1405))
- Searching for a word with an apostrophe, such as `God's` or `God’s`, now finds only that word, in Text search and in NAS95 clauses of Cross search. It used to match any verse with both "God" and a separate "s". ([#6](https://github.com/balain/scripture-searcher/issues/6), [`e555cca`](https://github.com/balain/scripture-searcher/commit/e555ccaf01dc0b4abd9e06ee5fbb977b0789e0c6))

## [1.0.1] - 2026-12-28

### Added

- `scripts/check-database.js` finds text and tagging problems in the Bible database, and `scripts/repair-database.js` writes a corrected copy. The repair gives look-alike Greek words the right definition, restores the vowel points of each Hebrew verse's first word, and lines up the Greek of 2 Corinthians 13:12–14 and Revelation 12:18–13:1 with English.
- Look up references the way people write them, on the web and iOS: `Jude 3`, `John`, `John 3.16`, `John 3 16`, `John 3v16`, `John 3:16a`, `John 3:16f`, `John 3:16ff`, `Rom 8:1 and 28`, and `Acts 2:38 & 41`.

### Changed

- John 1:1 no longer has a built-in gloss correction. Repair the Bible database before updating, or its three uses of ἦν show "to come".

### Fixed

- Chapters saved for offline reading now stay on the device when the app is updated. They are cleared only when the Scripture data or chapter format changes. The first update to this version still clears them once.

## [1.0.0] - 2026-12-26

### Added

- The reader and Settings now show the installed web version.
- Stable version tags trigger tests, GitHub release publication, and automatic web deployment.
- Administrators can access translation management remotely through Tailscale Serve. ([`6dcc441`](https://github.com/balain/scripture-searcher/commit/6dcc4415f54b00aa3f170952170beed68310d790))
- Administrators can manage English translations in the app and validate translation files before importing them. See the [translation guide](docs/translation-guide.html). ([`b8a9558`](https://github.com/balain/scripture-searcher/commit/b8a9558fe1b6a3e360135e8777b92250434818d7))
- Added the README, MIT license, and contributor guide. ([`ea224e9`](https://github.com/balain/scripture-searcher/commit/ea224e90b91d052370e07a4cee17241f7231fbd7))
- Initial Scripture Reader features ([`60996ea`](https://github.com/balain/scripture-searcher/commit/60996eaa6271ff6b571975662ffb08e897969a82))
  - **Passage lookup** — Enter multiple references or verse ranges, or select a passage by book, chapter, and verse.
  - **Translation comparison** — Display multiple English translations, highlight wording differences, and choose a translation for a single passage with a suffix such as `@KJV`.
  - **Original languages** — Read Hebrew and Greek alongside English, or switch to an interlinear view with glosses or NAS95 wording.
  - **Word study** — Inspect word details, see occurrence counts by book, and open matching verses.
  - **Search** — Search text across the Bible or within one book, run cross-language searches, and revisit past queries.
  - **Cross-references** — Preview related verses in the primary translation and open the linked passages.
  - **Personal study** — Bookmark passages, highlight verses in four colors, add notes, and revisit reading history.
  - **Session Notes** — Organize notes by sermon or Bible class and filter sessions by type.
  - **Reading plans** — Choose a start date, track progress, and review missed readings before today’s passages.
  - **Offline web reading** — Download individual books or the whole Bible and clear saved chapters from settings.
  - **Display settings** — Choose separate fonts for English, Hebrew, and Greek.
  - **Native iOS app** — Access passages, search, cross-references, word details, interlinear text, and Session Notes through the same server as the web reader.

### Changed

- Git now ignores the local deployment script `sync.sh`. ([`459c515`](https://github.com/balain/scripture-searcher/commit/459c5156feff70f77eeb939941975dda28fb8770))
