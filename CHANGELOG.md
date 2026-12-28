# Scripture Reader changelog

## [Unreleased]

### Added

- Look up references the way people write them, on the web and iOS: `Jude 3`, `John`, `John 3.16`, `John 3 16`, `John 3v16`, `John 3:16a`, `John 3:16f`, `John 3:16ff`, `Rom 8:1 and 28`, and `Acts 2:38 & 41`.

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
