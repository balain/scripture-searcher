# Cross language search specification

Add an explicit **Cross-language** search mode to Scripture Reader. It finds verses where independent conditions match in NAS95, the Hebrew Bible, the Septuagint, or the Greek New Testament. It runs on the existing SQLite database and uses the reader’s canonical verse coordinates. For word-level translation links, see the [interlinear and NAS95 alignment specification](interlinear-spec.md).

## User experience

- Add **Cross-language** to the existing entry mode control. Use the shared field, book filter, and submit behavior. Show a short syntax example such as `GNT:(@πιστεύω >2 @εἰς) AND NAS95:"believe in"`. Reference remains the startup mode. In Reference mode a leading double quote still selects regular Text search.
- Results are individual verses, deduplicated and ordered by book, chapter, and verse. Show the total, 25 results per page, and a highlight on each matching edition line. The original-language visibility preference controls which original lines are displayed. A small result label identifies matching editions when their lines are hidden.
- Selecting a result opens its chapter at the matched verse. **Back to results** restores the query, book, current page, and focus. Use the existing passage reader and word-details interactions. The result status distinguishes matches, empty results, invalid syntax, and a search failure.
- A cross-language hit means the conditions hold at the same canonical verse. For instance, Greek and English matches can refer to different phrases within that verse. Label the mode **Same verse** in its help text so users can interpret the results.

## Query language

Edition names are case-insensitive. `NAS95` selects the database’s `NASB` translation. Accept `NASB` as an alias. `WLC`, `LXX`, and `GNT` select the corresponding token corpora. Require an edition for each clause and at least two distinct editions in a query.

| Example | Meaning |
| --- | --- |
| `WLC:@H7225 AND NAS95:beginning` | A Hebrew Strong’s match and an English whole word occur in the same verse |
| `GNT:(@πιστεύω >2 @εἰς) AND NAS95:"believe in"` | The second Greek lemma follows within two token positions, and the NAS95 phrase occurs in the verse |
| `WLC:(@H1254 @H430) AND LXX:θεός` | The Hebrew verse contains both identifiers and the aligned LXX verse contains the normalized form |
| `LXX:(=λόγου ~3 @θεός) AND NAS95:word` | The exact Greek form and the lemma occur within three token positions, in either order |
| `GNT:@λόγος AND NOT NAS95:word` | The Greek lemma occurs in a verse with searchable NAS95 text that lacks the word |
| `(WLC:@H1254 OR LXX:@G4160) AND NAS95:created` | Either original-language clause can satisfy the first part of the verse filter |

- A bare term matches a normalized whole word. In original corpora, `=form` matches the NFC surface with its case and marks, `@lemma` matches a normalized lemma, and `@G3056` or `@H7225` matches the token’s stored Strong’s ID. Keep the original token-to-Strong’s association, including recorded extended IDs. Resolve the initial language letter case-insensitively. An unknown, well-formed form, lemma, or ID yields no matches.
- In NAS95, use the existing English tokenizer and word or phrase semantics. As in Text search, an unquoted word with an inner apostrophe, such as `God's`, is one phrase term. In original corpora a quoted phrase is a sequence of bare, `=`, or `@` terms at consecutive word positions. Accept straight and curly double quotes. Use Unicode NFC throughout. Normalize Greek form and lemma keys by folding case, sigma, and diacritics. Normalize Hebrew keys by stripping pointing and cantillation and folding final letter forms consistently with the [TCF normalization rules](Token%20Corpus%20Format%20%E2%80%94%20Specification.md#5-string-tables-and-normalization). Reuse that same key function in the index builder and parser.
- In a parenthesized edition clause, whitespace between patterns means all patterns must occur in the verse in any order. `>n` and `~n` bind two individual original-language terms. `>1` means immediately following. A proximity pair uses two distinct tokens, one underlying source verse, and a word-position difference of 1 through `n`. Treat a missing native coordinate as the canonical coordinate. A split canonical verse can satisfy an unordered same-verse condition through multiple native fragments. Adjacency and proximity stay within a single fragment’s native verse.
- Outside edition clauses, `AND` intersects verse sets, `OR` takes their union, and `AND NOT` subtracts matches using only verses with searchable data for the right-hand edition. Give `AND` and `AND NOT` equal precedence, both higher than `OR`, and evaluate operators of equal precedence left to right. Parentheses change that order. The right operand of `AND NOT` is an edition-qualified clause. A missing or unmapped edition never counts as verified absence.
- The first release supports words, exact original forms, lemmas, Strong’s IDs, phrases, and proximity. Add morphology predicates such as `GNT:@πιστεύω[tense=A]` after the source-backed morphology mapping is built. A bracketed predicate in that later phase applies to the same token as the attached atom, using edition-specific field values. The original `morph` strings remain available in word details.

```ebnf
query       = conjunction, { "OR", conjunction } ;
conjunction = operand, { "AND", operand | "AND NOT", clause } ;
operand     = clause | "(", query, ")" ;
clause      = edition, ":", (pattern | "(", pattern, { space, pattern }, ")") ;
pattern     = term, [(">" | "~"), distance, term] | phrase ;
term        = word | "=", word | "@", word ;
```

`phrase` is a double-quoted sequence of terms. A word is a nonempty term with no whitespace, structural delimiters, or prefix characters `@` and `=`. Edition and Boolean operator tokens are case-insensitive. Reject proximity and prefixed terms in English clauses. A quoted English term sequence is passed through the existing phrase parser.

## Data and generation

| Resource | Use and generation |
| --- | --- |
| Existing `verses` and `verses_fts` | Search NAS95 through the `NASB` translation. Reuse the English lexer, FTS5 phrase handling, and UTF-16 highlight ranges from [text-search.js](../text-search.js). Bind the generated FTS5 expression with user terms escaped as literals. |
| Existing `tokens` and its canonical, lemma, and Strong’s indexes | Use `corpus`, `book_id`, `chapter`, `verse`, `word_num`, `surface`, `lemma`, `strong`, and native coordinates where populated. The current database has ordered tokens for WLC, LXX, and GNT. Read their canonical coordinates directly and retain the source reference for display or audit. [SQLite contract](app-spec.md#sqlite-contract) |
| New `token_search_keys` SQLite sidecar | Build from the exact deployed `bcv.db` in a read-only pass. Write one row per token with its ID, corpus, canonical coordinates, position, native reference, nullable `surface_key` and `lemma_key`, and Strong’s ID. Add indexes starting with `(corpus, surface_key)`, `(corpus, lemma_key)`, and `(corpus, strong)`, followed by the fields needed for verse joins. Reuse the existing position index for distance checks, or benchmark a covering index before adding one. |
| New edition coverage and build manifest | Generate the searchable canonical verse set for each edition from nonempty NAS95 text and valid original token rows. A verse containing original words but lacking data for a particular field remains ineligible to establish absence for a negated clause that uses that field. Record source and sidecar hashes, schema and normalization versions, corpus and per-field token counts, and unresolved references. |
| Future morphology mapping and fixtures | Inventory actual tag formats by corpus. The installed WLC already contains human-readable tags such as `Verb - Qal`, and GNT includes compact parsing codes. Generate validated typed fields keyed by token ID and report unknown or missing values. For fields the installed tags cannot supply reliably, import them from a pinned original-tag source and use the [interlinear source crosswalk](interlinear-spec.md#source-ids-and-text-identity) to check edition and token equivalence. Keep source strings for auditing. |

Generate artifacts out of the request path and deploy the database and sidecar together. Attach the sidecar read-only after checking its runtime database fingerprint. A missing or incompatible sidecar disables Cross-language mode with a specific status message. Regular Reference and Text search continue to use their existing database queries.

## API and execution

Use `GET /api/cross-search?q={query}&book={bookId}&page={page}`. Omit `book` for all 66 books and omit `page` for page 1. Reuse the same-origin API and existing chapter and word endpoints. Accept up to 1,000 query characters, eight edition clauses, 32 atoms and proximity distances of 1–20. Return a field-level message and a zero-based query offset for syntax errors. Use `400` for invalid input and `503` when the sidecar or search service is unavailable. For interrupted work return an explicit retryable error. Successful responses always have exact totals.

Return `{ page, pageSize, total, matches }`. Each match has `bookId`, `chapter`, `verse`, the existing NAS95 and original display strings where present, and an edition-keyed collection of matching token positions or English highlight ranges. Return source-language positions plus their verified UTF-16 offsets in the rendered line when available. A missing text offset still permits verse-level results. Only highlight verified spans. The existing word dialog continues to receive the verse coordinate and start position that its resolver expects.

1. Parse the query and validate edition and operator combinations. Compile values into bound parameters. Use the book filter for all clauses.
2. Run English clauses through FTS5 and original-language clauses through the most selective token index. Verify additional conditions with bounded positional lookups in the same corpus and verse. Apply native verse boundaries for ordered matches. For each positive clause, retain its matching token positions for highlighting.
3. Combine canonical verse sets, applying edition and field coverage to exclusions. Collect the count and 25 references for the requested page. Fetch verse text and highlight data only for that page. Preserve Bible order and deduplicate highlight ranges.
4. Render each result with the existing passage components. If the browser changes query, book, or page while a request is pending, cancel or discard the stale response.

## Acceptance and rollout

- On the current database, the Greek proximity and NAS95 phrase example returns 12 verses in a direct SQLite prototype with native boundary checks, including John 1:12. Compare the final results with independent SQL. Add fixtures for different casing, optional marks, Strong’s collisions, exact forms, repeated words, punctuation, ordered and unordered distance, OR deduplication, and missing data under `AND NOT`.
- Check LXX Psalm 50:1 at the app’s canonical Psalm 51:1. Verify that originals join the expected verse and that phrase and proximity matches respect source verse boundaries in merged or split passages.
- Verify that NAS95 and original-language highlights persist through pagination and passage navigation. Check keyboard submission, original-text visibility, narrow viewports, and recovery after an unavailable sidecar. Confirm that Reference and Text search retain their existing behavior.
- Benchmark rare and common original-language conditions, English phrases, and cross-edition joins on the target VPS. Record warm p50/p95, the first-query cost, and the sidecar size. Use the [TCF benchmark target](Token%20Corpus%20Format%20%E2%80%94%20Specification.md#133-implementations-performance-and-reproducibility) of 20 ms warm p95 for query execution as a comparison point. Record API latency and rendering separately so index changes can be evaluated on their own.
