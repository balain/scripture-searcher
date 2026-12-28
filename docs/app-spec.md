# Scripture Reader app specification

## Purpose and scope

Scripture Reader is a browser-based Bible lookup tool for quick reference during sermons, Bible study, and personal reading. A user enters one or more references and reads the verses in English with the corresponding Hebrew or Greek immediately below. Saved lookups can reopen from the browser cache when the chapter endpoint is unreachable.

This specification describes the implementation in this checkout, including the Septuagint support. The app covers the 66 books in the supplied SQLite database, comprising 1,189 chapters.

| Testament | English | Text displayed beneath each English verse |
| --- | --- | --- |
| Old Testament | New American Standard Bible (NASB) | Hebrew Bible text, then Greek Septuagint (LXX) text |
| New Testament | New American Standard Bible (NASB) | Greek New Testament text |

The supplied database stores the NASB 1995 edition under `NASB`, plus the KJV, ASV, and LEB. `translations.json` registers each English translation with its name, link, and credit. The server offers the registered translations that have rows in `verses`. The web app also registers editions in a companion database through [Manage English translations](../README.md#manage-english-translations).

### Translation management

With TRANSLATION_ADMIN_KEY configured, Settings links to /translations. POST /api/translations accepts same-origin local HTTP requests authenticated with the dedicated bearer key. Actions are list, preview, import, edit, remove and validate. The editor accepts CSV, TSV and verse-per-line input, normalizes Unicode to NFC and collapses horizontal whitespace. It rejects unknown or duplicate references, damaged or empty text and verse numbers outside the base chapter limits. Gaps are measured against verses 1 through each chapter maximum. Incomplete editions require acknowledgment.

[VPN administration](translation-guide.html#vpn) runs on a separate loopback port behind Tailscale Serve. The listener exposes the manager, guide, examples, styles and translation API only. It requires an allowed Tailscale-User-Login on every request and the exact configured HTTPS Origin and separate VPN bearer key for API calls. Ten failed keys block that login for the remainder of a ten-minute window. Local access has its own counter. The ordinary reader listener never accepts VPN authentication.

The companion SQLite database holds editions (metadata and revision), verses and an external-content verses_fts index. Import revalidates the source, verifies all stored rows against prepared text, rebuilds the index and checks database and index integrity before commit. Failed transactions roll back. Updates require the current revision. Changes refresh the reader registry, text search, cross-reference excerpts and cache versions. Reload open readers after publication. Cross-language search and interlinear alignments retain their existing edition limits.

**Future enhancement for iOS** — Decode and cache all English editions, expose the registry and credits, support ordered selection, passage tags and primary-edition searches and excerpts. Preserve existing NASB-only cached passages during migration. Administration stays in the web app.

## English translations

Readers choose one or more English translations in Settings, or with the toolbar button that shows the current set (for example `NASB +2`). Both change the same saved selection. Settings also sets the order. The first checked translation is **primary**. At least one translation stays checked.

- Each verse shows one labeled line per selected translation, in order, above the original-language lines. With one translation selected and no tags, lines have no label.
- One or more `@` tags after a reference choose translations for that passage only: `John 3:16 @KJV @LEB` or `John 3:16 @KJV, @LEB`. Tags are case-insensitive. The first tag is that passage's primary. An unknown tag such as `@XYZ` is a reference error. History keeps the tags. In Cross-language mode `@` still marks a lemma.
- Text search, cross-reference excerpts, and the search field label use the primary translation. The cross-reference panel names its excerpt translation and reloads the excerpts when that passage's primary translation changes. Cross-language search keeps `NAS95`, and its highlights appear on the NASB line. The NAS95 interlinear option is available only while a passage on screen shows the NASB, including a passage tagged `@NASB`. With no passage shown, it follows the selection.
- Changing the selection re-renders visible passages without refetching. Chapter responses carry every translation, so the offline cache serves any selection.
- **Highlight differences** (Settings, off by default) marks the words in each non-primary line that are not part of the longest common word sequence with the primary line. Case and punctuation are ignored. On a verse opened from a search result, search highlights and difference marks both show.
- Session Notes capture records only the reference, without `@` tags or verse text. Translations are a reading choice, not part of the note.

## Reference lookup

The sticky toolbar contains a compact multiline field, **Look up**, **Show original / Hide original**, **History**, and **Settings**. The field starts one line tall and accepts up to 2,000 characters. **Enter** submits, **Shift+Enter** inserts a line, and **Look up** submits by mouse or touch. The phone keyboard is prompted to show a **Go** action. The Enter handler respects in-progress input method composition.

Every reference starts with a book. A book name alone opens its first chapter. Book names and supported abbreviations are case-insensitive. The parser recognizes exact names and aliases, plus unambiguous prefixes of at least two characters. Spacing and periods in book names are ignored. Numbered books accept Arabic, Roman, and spelled-out ordinal prefixes.

| Input | Result |
| --- | --- |
| `John 3` or `Jn. 3` | The full third chapter of John |
| `John 3:` | The full third chapter of John |
| `John` | The first chapter of John |
| `John 3:16`, `John 3.16`, `John 3 16` or `John 3v16` | One verse |
| `John 3:16a` | The whole verse. Letters `a` to `e` after a verse number are ignored |
| `John 3:16f` | That verse and the next, shown as `John 3:16-17` |
| `John 3:16ff` | That verse to the end of the chapter |
| `Jude 3` | Verse 3, because Jude has one chapter. `Jude 1` is the whole chapter |
| `John 3:16–18` | An inclusive verse range |
| `Rom 8:1, 28`, `Rom 8:1 and 28` or `Rom 8:1 & 28` | Two nonconsecutive verses in the same chapter |
| `John 3:35–4:2` | An inclusive range that crosses chapters within one book |
| `II Tim. 3:16` | 2 Timothy 3:16 |
| `John 3; Gen 1:1–3` | Two results in input order |
| `Jn 3:16, Gen 1:1` | Two results, split at the comma before the next book |
| `:18–21`, `:18`, `v20` or `vv 20–22` | Verses in the book and chapter of the last reference looked up, so `:18–21` after `John 3:16` is `John 3:18–21` |
| `ch 4` or `4:1` | A chapter or verse in the book of the last reference looked up |

Semicolons and line breaks separate references. A comma followed by another book separates references, while commas within a verse list separate verse selections. A subsequent item in a verse list may specify another chapter of the same book. Shorthand uses the last reference before it, in the same submission or an earlier one, or the last chapter opened with ‹ or ›. With no earlier reference, it fails with "Enter a book and chapter first." and the other references still load. History and the URL store the full reference, not the shorthand. **Clear passages** and the empty reader (`/`) forget the last reference. Ranges that cross books can be entered as separate references. In the five one-chapter books (Obadiah, Philemon, 2 John, 3 John and Jude), numbers are verses, apart from `1` alone, which is the chapter. `Jude 1:3` works too.

The app normalizes each reference to a full book name and numeric chapter and verse labels. It skips duplicate normalized references within a submission. Verses in a result appear in chapter and verse order, with overlapping ranges displayed once. Each result or error appears in submission order.

A lookup replaces the current results and moves focus to **Passages** beneath the sticky toolbar. In **Sermon mode** (Settings), a lookup instead adds its passages above the passages from earlier lookups, in input order, and keeps focus in the field. When every reference loads, the field is cleared for the next one; otherwise the text stays for correction. A reference already on screen moves to the top instead of appearing twice. Search results and other views still replace the screen. **Clear passages** in the reader heading empties the reader. Sermon mode keeps every passage, with no limit. Its URL lists every passage on screen, newest first, so Back returns to the previous set; replaying a URL shows only what it names. References that fail to parse stay out of the URL. Expanding a passage updates the URL in place. When expanding a passage or moving it to another chapter makes it match another stacked passage, the other copy is removed. **Edit references** brings focus back to the field without changing what was entered. The status area announces loading and reports the number of successes and failures. A malformed reference or a failed fetch produces an error beside the other results. The remaining references continue to load.

## Text search

The shared entry field starts in **Reference** mode. Select **Text search** to search verses in the primary English translation. The field keeps its text when switching modes. Enter and the submit button use the selected mode, switching to Text search first if the field starts with a straight or curly double quote. The book filter defaults to **All books** and applies when submitting.

Search matches whole words within one verse, ignoring capitalization. Unquoted words can appear in any order. Words inside straight or curly double quotes must appear together in the given order. Punctuation and whitespace separate words, except that a word with an inner straight or curly apostrophe, such as `God's` or `God’s`, is searched as that one word, as if it were quoted. A trailing apostrophe, as in `Jesus'`, is ignored. For example, `faith works` requires both words, while `"light shines" darkness` requires the phrase and the word `darkness`. Queries support up to 300 characters and 32 words.

End an unquoted word with `*` to match every word that starts with it: `believ*` finds believe, believed, believer and believing. Enter at least three letters before the `*`. **Forms**, beside the book filter, also matches each unquoted word's related forms: common endings such as -s, -es, -ed, -ing and the KJV's -eth and -est, with the usual spelling changes, so `love` also finds loves, loved, loving and loveth. Short words get fewer endings, so `the` doesn't find thing. Forms is off by default, quoted phrases always match exactly, and highlights mark the words that matched. Forms uses no extra index: forms that no translation uses simply match nothing. Irregular forms, such as saw for see, aren't included.

Results show the total number of matching verses and up to 25 verses per page in Bible order. Matching words are highlighted. Select a verse to open its chapter at that verse, or use **Back to results** to restore the query, book, page, and focused result. Search results are held in the current page session. The NASB search uses the existing SQLite full-text index. See the [text search plan](text-search-plan.md) for the design of future edition support.

**Show original / Hide original** also applies to search results. Old Testament matches show Hebrew and Septuagint text when available. New Testament matches show Greek. Selecting a word opens its details.

## Cross language search

Select **Cross-language** and qualify each clause with `NAS95`, `WLC`, `LXX`, or `GNT`. The `NASB` alias selects NAS95. The book filter and result navigation work as in Text search. Highlights identify the words found in each edition. If original lines are hidden, a result label still lists the matching editions.

| Input | Meaning |
| --- | --- |
| `WLC:@H7225 AND NAS95:beginning` | The Strong’s ID and the English word occur in the same canonical verse |
| `GNT:(@πιστεύω >2 @εἰς) AND NAS95:"believe in"` | The second Greek lemma follows within two words, and the NAS95 phrase occurs in that verse |
| `LXX:(=λόγου ~3 @θεός) OR NAS95:word` | Either edition’s condition holds, with exact Greek spelling for the term after `=` |
| `GNT:@λόγος AND NOT NAS95:word` | The lemma occurs and the verse has searchable NAS95 text without the word |

Qualify at least two different editions. Plain terms match whole words. Hebrew search folds pointing, cantillation, and final letter forms. Greek search folds case, accents, and final sigma. In original-language clauses, `=` matches an exact NFC form and `@` selects a lemma or Strong’s ID. Quoted phrases require consecutive positions. `>n` is ordered distance and `~n` allows either direction. Positional matches stay within the same native verse fragment. In an edition group, space means all patterns must occur. Between editions, `AND` and `AND NOT` bind before `OR`. Parentheses can change that order. Exclusions require coverage for the fields they test.

Cross-language search combines matches by canonical verse. Highlights show each matching clause independently. Query limits are 1,000 characters, eight edition clauses, 32 terms, and distances of 1–20. Requests report invalid input with its position or a retryable service error. Results have exact totals and 25 verses per page.

## Reading and navigation

- Each passage heading ends with ‹ and ›, **Copy** and **Link**. ‹ and › replace that passage with the previous or next whole chapter, crossing books (Malachi 4 › Matthew 1), keeping its `@` translation tags, and updating the URL. They are disabled at Genesis 1 and Revelation 22. When focus is not in a field and no dialog is open, ← and → do the same for the passage with focus, or else the last passage in view. On narrow screens the buttons get their own row under the heading.
- **Copy** puts the passage's plain text on the clipboard: a block per translation shown in it (respecting `@` tags), each headed `John 3:16-18 (NASB)` with one verse per line and its verse number (`chapter:verse` when the passage spans chapters), then each translation's credit line. Settings can leave verse numbers out or add Hebrew, LXX or Greek blocks. The status area confirms the copy.
- A ☆ at the end of each verse opens a small menu to highlight the verse in yellow, green, blue or pink, bookmark it, or write a private **Note** of up to 500 characters. The ☆ shows on hover or focus, always on touch screens, and becomes ★ once the verse is bookmarked. A highlight tints the verse's English text wherever it appears, including search results and cross-reference excerpts; an excerpt of several verses takes the color of its first highlighted verse. In a passage, **Highlight through** picks a later verse so one color choice highlights the whole run (or None clears it); each verse keeps its own highlight, so it can be changed on its own afterwards. A verse with a note shows a small **✎ Note** marker under it, in passages and search results; selecting it opens the menu with the note ready to edit. The note's text shows only in the menu and in History, so a projected screen doesn't reveal it. The note is saved when the menu closes, and clearing its text deletes it. Copied passages leave notes out. **Done** or Escape closes the menu and returns focus to what opened it. Highlights, bookmarks and notes are kept in this browser. While the Session Notes access key is entered in the tab, they also sync through the server with every device that uses the key: on startup, about 1.5 seconds after each change, when the key is entered, and when the browser comes back online. The newest change to a verse wins, and removing a mark removes it on the other devices. A failed sync, an offline browser or a rejected key shows a message under **Settings → Highlights, bookmarks and notes** and never removes local marks; the changes wait and go with the next sync.
- Each successful reference is a separate native disclosure that opens expanded. Click or tap its heading, or activate the heading with the keyboard, to collapse or expand that result independently.
- The reader heading links each selected translation. The layout uses the available window width with small side gutters and no horizontal rules between verses.
- Verse numbers occupy a separate column. Wrapped English text aligns with the first line of the verse. A passage spanning multiple chapters shows `chapter:verse` in the number column.
- A chain-link icon beside each verse number opens the [cross-reference panel](cross-references.md). It lists related passages, charts their distribution by book, and opens a selected reference in context.
- Hebrew and Greek are indented beneath the English. Old Testament rows label **Hebrew** and **LXX** separately. Hebrew text has right-to-left direction and Greek has left-to-right direction. Both Greek editions use the Greek font setting.
- **Show original / Hide original** applies to all visible and subsequent results in one click. The button stays in the sticky toolbar and its state persists in the browser.
- **Interlinear** shows the original form, lemma, available grammar, and an English gloss beneath the passage or search result. The word still opens its details. An installed reviewed NAS95 alignment adds an English line option for exact translation spans. [Interlinear specification](interlinear-spec.md)
- Every Hebrew, Septuagint, and Greek New Testament word opens a word-details dialog. The dialog shows the selected form and reference, plus the tagged form if it differs, lemma, transliteration, gloss, morphology, Strong’s number, and available dictionary definitions. If the displayed word has no matching token, the dialog shows the form and reports the missing lexical data.
- Word details are fetched on demand. The **Occurrences by book** link opens a second dialog and loads usage counts for the current edition, grouped by Strong’s number when available or by the stored lemma otherwise. The **All forms** and **Exact form** counts link to matching verses in the selected book, and the **All books** row links to matches in every book. Exact matches include the stored accents and case. Selecting a count opens the matching verses in a **Matching verses** dialog above the counts, without leaving the page. It shows each verse in the primary translation with its original text and the matching words marked. All-books results come 50 verses to a page. **Close** or Escape returns to the counts with focus on the selected link. **Open in main window** closes the dialogs and shows the same page of results as passages in the reader, one per book, with paging below when needed. Modified clicks and `/?occurrences=…[&page=n]` links still open the results in the reader directly.
- A requested verse with missing English or original-language text displays an explicit availability message. New Testament verses that the Greek edition leaves out, such as John 7:53–8:11, Matthew 17:21 and Romans 16:25–27, say "Not in this Greek edition." so they don't look like a loading failure. Acts 19:41, which the edition prints inside verse 40, says "In this Greek edition, this verse is part of verse 40." The list is in `greek-omissions.js`, shared with `scripts/check-database.js` and mirrored in the iOS app. Any other missing Greek line says "Text unavailable." A verse number beyond the stored chapter length produces a reference error.
- Settings and History are native modal dialogs with a Close button and Escape dismissal. Results and dialog feedback use live status regions. The layout keeps the field's accessible name when its visual label is hidden on narrow screens.
- Settings includes a **Credits** section with each translation's credit and the cross-reference dataset attribution and license.

### Links and Back/Forward

Each lookup, search, search page and reader list of word occurrences adds a browser history entry with a URL that reproduces it. Back and Forward replay those entries in the app without adding new ones. If the reader is still loading when you press Back or Forward, the entry runs once loading ends. Opening a URL in a new browser shows the same results, and the browser's history and cache are not needed. **Link** at the end of each passage heading copies a link to that passage alone. The format is stable, so other clients such as the iOS app can open the same links:

| URL | Shows |
| --- | --- |
| `/?ref=John+3:16-18+@KJV` | The `ref` value as typed in the field, including `;`-separated references and `@` translation tags |
| `/?q=%22living+water%22&mode=text&book=43&edition=NASB` | A Text search. `book` (1–66) limits it to one book. `edition` is the searched translation and defaults to the primary translation. `forms=related` turns on **Forms**. |
| `/?q=WLC:@H7225+AND+NAS95:beginning&mode=cross` | A Cross search, optionally limited by `book` |
| `/?occurrences=GNT/43/3/16/10/occurrences/all/all` | Word occurrences in the reader, as linked from **Occurrences by book** |

Add `&page=n` for a later page of search or occurrence results. The app ignores a `book`, `edition` or `page` value it doesn't recognize, and treats any `mode` other than `cross` as a Text search. An invalid reference or query shows the usual error. The URL holds only the request: collapsed passages, interlinear mode, open cross-reference panels and an opened search match are not part of it. `/` with none of these parameters shows the empty reader.

## Settings

Settings groups its options under headings, in this order:

| Group | Contents |
| --- | --- |
| Reading | English translations, Highlight differences, Theme, Passage font size, Space between verses, the three fonts, and the text preview beside them |
| Lookup | Sermon mode, Picker selection, Navigator bubble size, the two copy options, Open History on startup |
| Data | History (delete entries, undo, clear history), Offline reading, Highlights, bookmarks and notes |
| Reading plan | The reading plan, as its own section |
| Credits | Translation credits and the cross-reference attribution |

The group headings are level-3 headings that label their sections, so screen readers can list and jump to them. Each option appears in one group and keeps its saved name, so regrouping changed no saved preference. On a window at least 48rem wide, the dialog widens and the text preview sits beside the size and font controls; on a phone it follows them.

Changes apply immediately and persist per browser and origin. The Settings preview shows how font, size, and spacing changes affect the text before the dialog closes. Typefaces come from the device and fall back to the configured generic font family when a named face is unavailable.

| Preference | Values | Default |
| --- | --- | --- |
| Theme | System, Light, Dark radio buttons. System follows the device color scheme. | System |
| Passage font size | 10–48 px in 1 px steps for the English text. Original-language text uses 115% of this size. | 18 px |
| Space between verses | 0–32 px in 1 px steps. Spacing between English and original text within a verse is independent. | 16 px |
| Navigator bubble size | 80–150% in 10% steps. Changes the book, chapter, and verse tiles and the options on the selection wheels. The picker uses the grid when a wheel cannot fit. | 100% |
| English font | System sans-serif, Georgia, Arial, Times New Roman | System sans-serif |
| Hebrew font | System serif, SBL Hebrew, Ezra SIL, Arial | System serif |
| Greek font | System serif, SBL Greek, Gentium Plus, Georgia | System serif |
| English translations | Any non-empty set of the registered translations, in a chosen order. The first is primary. | NASB |
| Highlight differences | On or off | Off |
| Open History on startup | On or off | Off |
| Sermon mode | On or off | Off |
| Leave verse numbers out of copied passages | On or off | Off |
| Include Hebrew and Greek in copied passages | On or off | Off |
| Original-language visibility | Show or hide from the toolbar | Show |

**Settings → Reading plan** offers **The Bible in a year** (365 days) and **The New Testament in 90 days**, with a start date that defaults to today. Each plan spreads its chapters evenly across its days in canonical order; a day's reading is an ordinary lookup such as `Genesis 50; Exodus 1-2`. The plans ship with the app in [`reading-plans.js`](../reading-plans.js), so they work offline. With a plan chosen, the empty reader shows a card under the prompt:

- The heading says **Today’s reading**, **Catch up** when an earlier day is still open, **Today’s reading is done** (offering the next day to read ahead), or when the plan starts. The card always shows the earliest day not yet marked done, so missed days come back instead of being skipped.
- **Read …** looks the day's passages up. **Mark day N done** records it and moves on to the next day.
- A progress line shows days done and, when earlier days are open, how many days behind the reader is.

Changing or stopping a plan asks for confirmation and clears its progress. Progress stays in this browser.

## History

History shows the most recently requested references first, with 25 entries per page and **Newer** and **Older** controls. Looking up a known reference updates its place in history. References that parse successfully enter history before the passage fetch completes, so a failed fetch leaves the entry available for retry. History records what was looked up; it doesn't store passage text or show whether a passage is saved. Selecting a history entry closes the dialog, fills the field, and runs that reference.

Below the history list, **Bookmarks** lists bookmarked verses, newest first. Selecting one looks it up; **×** removes the bookmark and keeps any highlight or note. **Notes** lists verses with notes and their text; selecting one looks it up. **Settings → Highlights, bookmarks and notes** shows how many verses have any of them and has **Clear highlights, bookmarks and notes**, which asks for confirmation. Clearing history or saved chapters leaves them alone.

Text and Cross searches that return results also enter history, shown as `Text: <query>` or `Cross: <query>` with the book filter when one was set. Selecting one switches to its mode, restores the query and book filter, and runs it again. A search is the same entry when its mode, book filter and query match after trimming, collapsing spaces and straightening curly quotes, so repeating it moves it to the top instead of adding a duplicate. History has no size limit; use **Delete** or **Clear history** in Settings.

### Past entries dropdown

Focusing or clicking the search box opens a list of up to 10 past entries for the current mode (references in Ref, searches in Text or Cross), newest first. Typing narrows it to entries containing the typed text. ↑ and ↓ move through the list, Enter or a click runs the entry, and Escape or leaving the box closes it. Each row's **×**, or Shift+Delete on the highlighted row, removes that entry from history without running it. Typing clears the highlight, so Enter then runs the typed text. The list stays hidden when there are no matching entries or browser storage is unavailable.

| Action | Effect |
| --- | --- |
| Settings → Data → History → Delete | Removes one history entry. Saved chapters remain. |
| Settings → Data → History → Undo | Restores the most recent deletion and its original position. Undo is available until the page reloads, another entry is deleted, or history is cleared. |
| Settings → Data → History → Clear history | After confirmation, removes every history entry and discards any pending undo. Saved chapters, highlights, bookmarks and notes remain. Disabled when history is empty. |

Passage text has one cache: the service worker's saved chapters, described under offline reading. A lookup requests its chapters, and the worker answers from a saved chapter when there is one, so any reference within a saved chapter opens offline. **Settings → Offline reading → Clear saved chapters** is the one place to clear passage text. Where service workers are unavailable, such as plain HTTP on an address other than `localhost`, nothing is saved for offline use; the browser's HTTP cache still revalidates chapters with their ETags.

### Offline reading

The reader can be installed from the browser as a standalone app, using `manifest.webmanifest` and the icons in `icons/`. A service worker (`sw.js`) keeps it usable without a connection:

- On install it saves the app files (the page, scripts, stylesheet, manifest, icons and verse counts). Every page URL, such as `/?ref=John+3`, opens from that saved page.
- Chapter and interlinear responses are served from a saved copy when there is one. Otherwise they come from the network and are saved. Chapters hold every translation, so one saved chapter serves any translation choice.
- Search, word details, cross-references and Session Notes always use the network. When the network can't be reached, they say so: for example "You’re offline. Search needs a connection." or "Could not reach the server. This chapter isn’t saved on this device yet."
- The server writes a version into `sw.js`, built from every app file's ETag and the Scripture data validator. A new release or dataset therefore changes `sw.js`. The browser installs the new worker on the next online visit, and it replaces the saved app files. That visit still runs the files it opened with; the visit after it uses the new ones. A chapter that can't be saved, for example because storage is full, is still shown. A download counts only chapters that were actually saved.
- Saved chapters have a separate version, built from the database file, the NAS95 alignment release, the registered translations, and `chapterFormat` in `server.js`. They stay on the device when only app or server code changes, and the new worker deletes them when that version changes.

**Settings → Offline reading** shows how many chapters are saved and how much storage the app uses. It can save one book or the whole Bible (1,189 chapters, about 35 MB) in the background, showing progress, with **Cancel**. **Clear saved chapters** removes the saved chapters but keeps the app files. Saving starts once the worker controls the page, which is after the first reload in a new browser.

Saved chapters are the only copy of passage text in the browser. Version 6 of the IndexedDB schema removed the separate `passages` store and its **Clear all cache** and **Clear selected cache** controls; the upgrade keeps history, highlights, bookmarks and notes. Saved chapters already follow the Scripture data through their own version, so the old `scripture-reader-dataset` marker in `localStorage` is removed.

### Browser storage

| Storage | Name | Contents |
| --- | --- | --- |
| localStorage | `readingPlan` | `{id, start, done}`: the reading plan, its start date (`YYYY-MM-DD`) and the zero-based days marked done |
| localStorage | `scripture-reader-preferences` | Theme, font size, verse spacing, three font choices, navigator bubble size, picker selection, startup History setting, original-text visibility, interlinear preferences, and a `preferenceVersion`. `preference-migration.js` upgrades older records: a saved 12 px passage size from before version 2 was the old default, so it gives way to 18 px. |
| IndexedDB | `scripture-reader`, schema version 6 (`reader-database.js`) | `history` and `annotations` stores |
| `history` store | Key path `label` | `{label, requested}` records, indexed by request timestamp |
| `annotations` store | Key path `ref` (`book:chapter:verse`) | `{ref, label, highlight?, bookmarked?, note?, updated?}`; a verse with none of them is deleted. `updated` is the time of the last change, for sync |
| localStorage | `scripture-reader-annotation-sync:{ref}` and `scripture-reader-annotation-sync-seeded` | One key per verse changed since the last successful sync, holding the record or `{ref, updated, deleted: true}` to send; and a flag that marks made before sync existed have been queued once |
| Cache storage | `app-<version>` and `chapters-<version>` | The service worker's app files, and saved chapter and interlinear responses |

Upgrading from cache version 1 drops legacy Berean Standard Bible passage content while keeping reference history. Upgrading from version 2 invalidates Old Testament cache entries so they acquire the LXX on the next lookup. It preserves New Testament passages and all reference history. Upgrading to version 5 adds the empty `annotations` store and keeps everything else. A conflicting open tab can block the upgrade, in which case the app reports that the other tab needs to close before reloading.

## Architecture and data

| File | Responsibility |
| --- | --- |
| [`index.html`](../index.html) | Page structure, toolbar, reader, dialogs, and setting controls |
| [`app.js`](../app.js) | Chapter retrieval, rendering, lookups and searches, preferences, URL state, and browser history/cache. It loads the browser modules below. |
| [`page-helpers.js`](../page-helpers.js) | Small page helpers (`element`, `plural`, `verseLabel`) shared by `app.js` and the view modules without importing `app.js`. `module-imports.test.js` checks that every browser module's imports exist |
| [`reference-parser.js`](../reference-parser.js) and [`reference-cases.json`](../reference-cases.json) | Book list, reference parsing and shorthand; shared parser examples for the tests |
| [`history.js`](../history.js) and [`past-searches.js`](../past-searches.js) | History entry helpers and the past-entries dropdown |
| [`picker.js`](../picker.js) and [`picker-geometry.js`](../picker-geometry.js) | The passage picker and its wheel layout math |
| [`interlinear-view.js`](../interlinear-view.js), [`word-dialogs.js`](../word-dialogs.js) and [`cross-reference-panel.js`](../cross-reference-panel.js) | Original-language and interlinear lines, word details and occurrences, and the cross-reference panel |
| [`annotations.js`](../annotations.js) and [`offline.js`](../offline.js) | Highlights, bookmarks and notes, and Settings → Offline reading |
| [`reading-plans.js`](../reading-plans.js) and [`reading-plan-view.js`](../reading-plan-view.js) | Reading plan data and progress arithmetic (pure, tested in `reading-plans.test.js`), and the start-screen card and Settings → Reading plan |
| [`styles.css`](../styles.css) | Responsive layout, sticky toolbar, themes, and reading styles |
| [`server.js`](../server.js) | Static asset delivery and read-only SQLite chapter lookup |
| [`text-search.js`](../text-search.js) | Text query parsing, edition-specific full-text search, paging, and highlights |
| [`meaning-index.js`](../meaning-index.js), [`build-meaning-index.js`](../build-meaning-index.js) and [`meaning-search.js`](../meaning-search.js) | Optional meaning search: the verse-vector sidecar, its builder and server search, and the browser's query embedder. See [Meaning search](meaning-search.md). |
| [`cross-query.js`](../cross-query.js) and [`cross-search.js`](../cross-search.js) | Cross-language parsing, original-language normalization, positional matching, coverage, and result assembly |
| [`build-cross-index.js`](../build-cross-index.js) and [`cross-index.js`](../cross-index.js) | Build and read the cross-language SQLite sidecar |
| [`scripts/check-database.js`](../scripts/check-database.js) and [`scripts/repair-database.js`](../scripts/repair-database.js) | Check the Bible database, and write a corrected copy of it |
| [`word-details.js`](../word-details.js) | Aligns displayed words with tagged tokens and retrieves definitions and edition-specific usage |
| `data/bcv.db` | Supplied Bible dataset, provisioned separately from the Git checkout |

The app uses plain HTML, CSS, and JavaScript and a single Node.js HTTP process. Scripture traffic goes to the same-origin chapter endpoint. The server opens one read-only SQLite connection and uses prepared queries. Its SQLite page cache is set to 2 MiB with a 1-second lock wait. The connection uses exclusive locking mode, so it keeps its shared lock between reads instead of taking a file lock for every query. On a network filesystem such as SMB, each lock took about 40 ms. Nothing may write the database while the server runs; replace it and restart. It reads the book metadata at startup and loads text by requested chapter. During a submission, the browser holds up to four chapter responses to reuse across nearby references.

### SQLite contract

| Table | Fields used |
| --- | --- |
| `book_meta` | `id`, `chapters`, `testament` |
| `verses` | `translation`, `book_id`, `chapter`, `verse`, `text` |
| `verses_fts` | Full-text index of `verses.text`, used for NASB search |
| `versification_map` | Source verses whose number differs from the English one, used only by `scripts/repair-database.js` |
| `cross_refs` | Source and target verse coordinates, optional end verse, dataset votes, and dataset identifier |
| `tokens` | `corpus`, `book_id`, `chapter`, `verse`, `word_num`, `surface`, `lemma`, `strong`, `translit`, `gloss`, `morph` |
| `study_entries`, `study_strongs`, `study_sources` | Dictionary definitions, Strong’s links, and source credits |
| `lex_brief` | Fallback definitions by Strong’s number |

Book IDs follow the canonical order in the client, from Genesis (1) to Revelation (66). Old Testament IDs are 1–39. `verses` supplies the `NASB`, `Heb`, and `GNT` translations. The LXX is reconstructed by joining nonempty `surface` values with spaces in `word_num` order for the `LXX` corpus. Punctuation follows what is present in those token surfaces.

The app uses the tokens' already-aligned `book_id`, `chapter`, and `verse` fields to pair the LXX with NASB. Source numbering stays in the database. For example, the LXX tokens aligned with English Psalm 51:1 come from the start of LXX Psalm 50. A replacement database must preserve the book IDs, translation and corpus names, and chapter and verse alignment. `verses` and `tokens` must agree: each displayed Hebrew and Greek word needs a tagged word in the same verse, with its vowel points and the dictionary entry that matches its lemma.

### HTTP contract

| Request | Response |
| --- | --- |
| `GET /` | Reader HTML |
| `GET /app.js` and `GET /styles.css` | Client module and stylesheet |
| `GET /manifest.webmanifest` and `GET /icons/icon-{180,192,512}.png` | Web app manifest and icons, made from the iOS app icon |
| `GET /sw.js` | Offline service worker, with its version and file list filled in by the server |
| `GET /api/verse-counts/{hash}` | Verse counts by book and chapter, cached for one year |
| `GET /api/chapters/{bookId}/{chapter}` | JSON array of verse records for that chapter. `english` maps each translation ID to its text, or `null` when that translation lacks the verse. |
| `GET /api/search?q={query}` | JSON with `edition`, `forms`, `page`, `pageSize`, `total`, and `matches`. Optional parameters are `edition` (a translation ID, default `NASB`), `book={bookId}`, `forms` (`exact`, the default, or `related`), and `page={pageNumber}`. Matches contain `bookId`, `chapter`, `verse`, `text`, and UTF-16 `[start, end)` highlight ranges, plus the same optional `original`, `language`, and `lxx` fields as chapter responses. Invalid searches return 400 with an `error` message. |
| `GET /api/cross-references/{bookId}/{chapter}/{verse}` | Book counts and a page of linked verse ranges with excerpts in `translation` (a translation ID, default `NASB`). See the [cross-reference HTTP contract](cross-references.md#http-contract). |
| `GET /api/cross-references/{bookId}/{chapter}` | Cross-reference and book counts by verse for previously cached passages. |
| `GET /api/cross-search?q={query}` | JSON with `page`, `pageSize`, `total`, and `matches`. Optional parameters are `book={bookId}` and `page={pageNumber}`. Matches contain the coordinates and available display text, plus `editions`. NAS95 evidence contains UTF-16 `ranges`. Original-language evidence contains `positions` and verified display `offsets`. Input errors return 400 with `error`, `field`, and a zero-based `offset`. An unavailable index or interrupted search returns 503. |
| `GET /api/words/{corpus}/{bookId}/{chapter}/{verse}/{offset}` | JSON object for a word in `WLC`, `LXX`, or `GNT`. The offset is the word’s starting UTF-16 position in the original-language line. |
| `GET /api/words/{corpus}/{bookId}/{chapter}/{verse}/{offset}/occurrences/{targetBookId or all}/{all or exact}` | Verses where the word's Strong's number (or lemma) occurs, as `{bookId, chapter, verse, offsets}` with the matching words' UTF-16 offsets. `all` lists every book 50 verses at a time, with `total`, `page` and `pageSize`, and takes an optional `page` parameter. |
| `GET /api/interlinear/{corpus}/{bookId}/{chapter}` | JSON with `english` and `verses`. Optional `english=nas95` includes reviewed groups when available. LXX uses glosses. |
| `GET /api/meaning-search?v={vector}` and `GET /api/similar/{bookId}/{chapter}/{verse}` | Optional meaning search. See the [meaning search HTTP contract](meaning-search.md#http-contract). Without an index they return 503. |
| `GET /favicon.ico` | 204 with an empty response |
| `HEAD` on the same paths | Route status and headers with an empty body |
| Invalid chapter, unknown book ID, or unknown path | 404 |
| Method other than GET or HEAD | 405 with `Allow: GET, HEAD` |
| Chapter database query failure | 500 with details on the server log |

### Compression and caching

Responses of 1 KiB or more are compressed with Brotli or gzip when the request's `Accept-Encoding` allows it, and carry `Vary: Accept-Encoding`. Static files are compressed once at startup.

Successful Scripture API responses (chapters, text search, cross-references, words and interlinear) use `Cache-Control: no-cache` with one weak `ETag`. The server builds it from the database file's path, size and modification time, the NAS95 alignment release, the registered translations, and the server's own source files, so it changes whenever any of them do. A request whose `If-None-Match` matches gets `304 Not Modified`. Static files have an `ETag` from their content and revalidate the same way. Cross-language and meaning search responses, a chapter response that could not read its cross-reference counts, JSON error responses, and Session Notes use `Cache-Control: no-store`, because the cross-search index can change without the database changing.

Text search keeps the sorted matches of the 32 most recent searches in memory, keyed by edition, book filter and query, so later pages reuse them. Each page is highlighted with a single full-text query over its rowid range. Each searched translation keeps its verses' rowids and packed references (`book << 16 | chapter << 8 | verse`) in two typed arrays, 8 bytes a verse, and cached matches are typed arrays of verse positions, 4 bytes a match. On a synthetic database the size of the real one (4 × 31,102 verses), resident memory after searching all four translations fell from 123 MB to 61 MB and the JavaScript heap from 49 MB to 4 MB, and uncached searches for common words got slightly faster (about 34 ms to 28 ms). The `AND NOT` coverage check reads NASB text one verse at a time.

The server computes verse counts at startup and puts their SHA-256 URL in the reader HTML. Identical counts keep the same URL across restarts. Changed counts get a new URL. The unversioned `/api/verse-counts` endpoint serves the current counts with revalidation required.

A successful chapter response is a JSON array of records with the following shape. The server merges verses by number across the available editions. The client sorts and filters them into the requested result.

```typescript
type Verse = {
  chapter: number
  number: number
  english?: string
  original?: string
  language?: 'hebrew' | 'greek'
  lxx?: string
  crossReferenceCounts?: { total: number; bookCount: number } | null
}
```

`lxx` is present for Old Testament verses with mapped LXX text. `language` identifies the accompanying Hebrew or Greek New Testament text in `original`. Passage persistence is handled by IndexedDB. The server serves only its explicit routes, so the database file stays outside the HTTP asset surface. Its browser modules are `app.js` and every module reachable from it by relative `import`, found at startup by `browser-modules.js`, so a new module needs no change to `server.js`. Only plain file names in the source folder are followed, and startup fails if the page would import a test or a CommonJS server file. The same list feeds compression, ETags and the offline file list.

Word responses provide `form`, `reference`, `edition`, `language`, and `matched`. Matched responses also include available token metadata, definitions grouped by source, and usage totals with a per-book breakdown. Word lookups use the tagged corpus for the displayed edition. When the stored verse and tagged text differ, the server aligns matching spellings in order. Unknown word offsets return 404.

## Running and operating the app

The target host is an AWS Lightsail instance with 1 GB RAM, 2 vCPUs, and a 40 GB SSD. The supplied database occupies approximately 359 MiB. Use Node.js 22.16 or later for the built-in SQLite module. Earlier versions lack the FTS5 full-text search that Text and Cross search need. No npm installation or build step is required.

```sh
node server.js
```

The server defaults to `http://127.0.0.1:3000` and reads `data/bcv.db` relative to the source directory. Set `PORT` to change the port and `BIBLE_DB_PATH` to point to a different readable copy of the database. For remote access, route requests through the host's reverse proxy to the loopback listener. Provision the database separately on the instance's local SSD. Git ignores `data/bcv.db*`.

Check a database before you use it:

```sh
node scripts/check-database.js data/bcv.db
```

The check only reads. It takes a few seconds on a local disk and exits with status 1 if it finds a problem. It looks for missing tables, books, translations, and tagged texts, Greek words tagged with a look-alike dictionary entry (such as νομός, "abode", for νόμος, "law"), Hebrew words without vowel points, displayed words with no word details, and unexpected missing or empty verses. Verses the editions leave out on purpose, such as John 5:4 in Greek, are listed in the script, and the Greek ones come from `greek-omissions.js`, which the reader also uses.

`scripts/repair-database.js` writes a corrected copy when the check finds wrong Greek entries, unpointed Hebrew, or Greek verses under their own numbering (2 Corinthians 13:12–14 and Revelation 12:18). It never changes its source, and writes nothing if problems remain. To replace the database, stop the server, then run:

```sh
node scripts/repair-database.js data/bcv.db data/bcv.db.new
mv data/bcv.db data/bcv.db.old && mv data/bcv.db.new data/bcv.db
node build-cross-index.js
```

Start the server again afterwards. The cross-language index has to match the database, so rebuild it each time. The repair moves tagged words in 2 Corinthians 13, so rebuild a NAS95 alignment index too if you use one.

Build the cross-language sidecar after provisioning or replacing the database.

```sh
node build-cross-index.js
```

The builder reads the same `BIBLE_DB_PATH` as the server and writes `<bible-db-path>.cross-search` and its JSON manifest. `CROSS_SEARCH_DB_PATH` overrides the sidecar path for both commands. The builder accepts the source and output paths as its first two arguments. It leaves the source database read-only and publishes the finished SQLite index by rename. Deploy the database and its matching index together. The server checks the build version and database hash in the background as soon as it starts listening, so the first Cross-language search doesn't wait for it in normal use. A search that arrives while the check runs waits for it to finish. If the check fails, the error is logged, Cross-language search returns the usual 503 message, and the next Cross-language search checks again. The hash reads the file in 512 KiB chunks, so each pause in request handling is about 2 ms; Reference and Text search remain available while the check runs and when the index is unavailable.

Meaning search is optional. Build its sidecar on another computer with `node build-meaning-index.js`, copy `<bible-db-path>.meaning` next to the database, and restart. The server checks it against the NASB text at startup and hides the feature when it is missing or out of date. See [Building the meaning index](meaning-search.md#building-the-meaning-index).

On the local development SSD, the generated index was 140 MiB. The first request including the database hash took 227 ms; with the check at startup, the first request no longer includes it. Hashing a 359 MiB file on a 4-CPU cloud container took about 300 ms with 512 KiB chunks, with the longest event-loop pause near 2 ms, against about 7.5 ms with the earlier 8 MiB chunks. Over 20 warm requests per query, loopback API p95 was 3 ms for the Greek proximity example, 10 ms for `LXX:@G2316 AND NAS95:God`, and 25 ms for `GNT:καὶ OR NAS95:the`. These request timings include building the result page. VPS performance remains to be measured.

The process loads static assets at startup. Restart it after updating the app files or replacing the database. The browser retains its preferences, history, and cached results across a server restart. Ask users to clear affected cache entries if the dataset changes without a corresponding cache migration.

Run the tests with `npm test` (or `node --test`). They need no database or npm packages. GitHub Actions runs them on every push to `main` and every pull request, on Node.js 22.16 and 24 (`.github/workflows/test.yml`).

For a startup check, request `/` and `/api/chapters/1/1` on the listener. If startup fails, check Node's SQLite support, the database path and file permissions, and the expected schema.

### Try Session Notes

Set `SESSION_NOTES_KEY` in the server environment to enable the single-library prototype. Generate a key with `openssl rand -hex 24` and enter the same key in **Session Notes** on each device. The server logs a warning at startup if the key is shorter than 32 characters. Serve remote access over HTTPS. Notes are stored in `data/session-notes.sqlite` by default, along with synced highlights, bookmarks and verse notes in its `annotations` table. `GET /api/session-notes/annotations` returns every verse's newest record, and `PUT` with `{records}` (up to 10,000, 2 MB) sends a device's changes first. A record keeps the server's version unless its `updated` is newer, and a removed mark is kept as `{ref, updated, deleted: true}` so the removal reaches other devices. Set `SESSION_NOTES_DB_PATH` to a persistent, writable location on the server.

After 10 wrong keys from one client address within 10 minutes, the server answers every notes request from that address with `429 Too Many Requests` and a `Retry-After` header until the 10 minutes pass. This includes requests with the right key, so the answers can't confirm a guess. Requests with the right key never count toward the limit. The count is kept in memory and resets when the server restarts. Behind a reverse proxy, every request comes from the proxy's address, so one client's wrong keys would lock out everyone. Set `TRUST_PROXY=1` when the proxy appends the client's address to `X-Forwarded-For`, and the server uses the last address in that header instead. Leave it unset when clients reach the server directly, because a client could then send any `X-Forwarded-For` it likes.

To back up the notes while the server runs, run `node scripts/backup-session-notes.js /path/to/backup.sqlite`. It reads `SESSION_NOTES_DB_PATH` like the server, copies one consistent snapshot with `VACUUM INTO`, and refuses to overwrite an existing file. The copy is readable only by its owner. For a nightly copy, create the `backups` directory, set `SESSION_NOTES_DB_PATH` in the cron environment if the server uses it, and add a cron entry such as `0 3 * * * cd /path/to/app && node scripts/backup-session-notes.js backups/notes-$(date +\%F).sqlite`. The `sqlite3` command-line tool does the same with `sqlite3 session-notes.sqlite ".backup backup.sqlite"`. Don't copy the file with `cp` while the server runs, because a save in progress can leave the copy inconsistent. To restore, stop the server and replace the database file with the backup.

Start a session, then use **Add passage to session** or the **+** by a verse. Entries save as you type when the server is reachable. **Done** clears the editor for the next entry. Use the up and down arrows to change the saved order, or **Delete** to remove an entry. **End capture** returns to ordinary reading and keeps the session in the archive.

On wider screens, drag the divider to resize the panes. Use the chevrons to collapse or restore either pane. With the divider focused, the left and right arrow keys resize it and Home or End collapses a pane.

## Acceptance checks

1. Submit `John 3; Gen 1:1–3; Rom 8:1, 28` with Enter. Confirm the chapter, range, and verse list render in input order.
2. Look up `Ps 51:1` and `John 3:16` together. Confirm the Psalm contains aligned Hebrew and LXX and John contains Greek New Testament text. Toggle original text while scrolled down.
3. Collapse a single-verse result and a whole chapter independently. Check that wrapped text keeps the same left margin within the verse and that the toolbar stays visible on a phone.
4. Test System, Light, and Dark. Change font size, font family, and spacing, then reload to confirm that preferences restore.
5. Save a book under **Settings → Offline reading**, go offline, and open a reference inside it. Use **Clear saved chapters** and confirm history, highlights and notes remain.
6. Delete a history entry in Settings and undo it. Verify its original ordering. Then delete another entry so Undo is pending and use **Clear history**. Cancel and check that history and Undo remain; confirm and check that history is empty, Undo is hidden, and saved chapters still load offline.
7. Upgrade a version 2 browser cache with both an Old and a New Testament entry. Confirm that both references remain in history, the Old Testament passage refetches with LXX, and the New Testament remains cached.
8. Submit an invalid chapter alongside a valid reference. Confirm the valid result appears with the specific error for the invalid reference.
9. Open a Hebrew word, a Septuagint word, and a Greek New Testament word. Confirm the selected form, edition, dictionary credits, and usage breakdown. Close the dialog with Escape and verify that focus returns to the selected word.
10. Run `John 3:16`, a Text search for `living water`, the same search as `  living   water `, a Text search for `light shines` in John, and a Cross search. Confirm History lists each search once, newest first, and that selecting the Cross row reruns it in Cross mode. In Text mode, focus the empty search box and confirm only the two Text searches appear, with John beside `light shines`. Type `lig`, press ↓ and Enter, and confirm the John-filtered search runs. Reopen the list, remove `living water` with **×**, and confirm it disappears from History too. In Ref mode, confirm only `John 3:16` appears.
11. Highlight John 3:16 yellow and bookmark John 3:17. In John 3, highlight 3:1 through 3:3 green in one step, change 3:2 to blue, and open the cross-references of a verse that cites John 3:3 to confirm its excerpt is green. Reload and confirm both remain. Open John 3:17 from **History → Bookmarks**, run a Text search that finds John 3:16 and confirm it is highlighted, then clear history and saved chapters and confirm both marks remain. Add a note to John 3:16, reload, and confirm the **✎ Note** marker shows under the verse and the text in **History → Notes**; edit it from the marker, then clear its text and confirm it is gone. **Clear highlights, bookmarks and notes** removes the rest.
12. In **Settings → Reading plan**, choose **The Bible in a year** starting three days ago. Confirm the empty reader shows **Catch up** for Day 1 and 3 days behind. Mark three days done, confirm **Today’s reading** shows Day 4, then reload and confirm the progress remains. Select **Read** and confirm the day's chapters open. Change to the New Testament plan, cancel the confirmation, and confirm the progress is kept; change again and accept, then stop the plan.

## Candidate enhancements

- Session-based reference lists in the order the passages were mentioned, with a copy action for notes.
