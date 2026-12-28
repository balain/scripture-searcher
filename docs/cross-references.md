# Scripture Reader cross-references

## Reading a verse

Every verse in a passage has a 14 px chain-link icon beside its verse number. This includes passages opened from lookup, History, word occurrences, search results, and other cross-references. The action is a native button with a larger touch target and an accessible name such as “Cross-references for Matthew 2:15”.

The icon's tooltip and accessible description show both counts before the panel is opened, for example “20 references across 7 books.” Counts use the same destinations as the unfiltered panel and include zero counts when a verse has no links. New chapter responses include the counts. Passages saved by older versions request counts once per chapter when displayed. When those counts are unavailable, the tooltip shows the verse reference.

The icon opens an inline panel below the verse and reports its expanded state. Activating the icon again closes the panel. Opening another verse's panel closes the previous one. The reader requests references on demand, so rendering a chapter makes no additional requests for its individual verses.

## List and chart

The panel identifies the source verse and shows the total number of linked passages and destination books. The list shows each destination reference and a NASB excerpt from its first verse. Ranges retain their inclusive endpoints. If the first verse has no NASB text, the entry reports that its excerpt is unavailable and still opens in context.

Results are ordered by the dataset's votes, highest first, with ties in Bible order. The first page shows up to four passages. **Show more** appends the next page. A failed request leaves any previously loaded results available and offers **Retry**. A successful response with no results says that the verse has no cross-references.

The chart shows linked passages per destination book, grouped by testament and arranged in Bible order. A range counts as one passage. Bar lengths share a scale whose maximum is the largest book count. Selecting a book filters and restarts the list. Selecting it again or choosing **All books** clears the filter. The chart retains the counts for the entire source verse while the list is filtered or paged.

The list and chart sit side by side in a wide reader and stack in a narrow one. Book filters are buttons with visible counts and a programmatic pressed state. The list communicates loading, filtering, and errors through a live status region. The reader's theme and passage font settings apply to the panel.

## Opening a linked passage

Selecting a reference opens its full chapter and highlights every verse in the destination range. The reader focuses the first highlighted verse below the sticky toolbar. Original-language text and word details are available through the usual reader controls.

**Back to cross-references** restores the source reading view, open panel, active book filter, loaded results, scroll position, and focus on the reference that was opened. Following multiple links gives one return step per link. A fresh lookup or search starts a new reading view. Cross-reference navigation takes place in the current page session and leaves the submitted query, History, and saved passage cache intact.

## Data and attribution

The supplied read-only Bible database includes the `cross_refs` table. Its `idx_cross_refs_source` index starts with `source_book_id`, `source_chapter`, and `source_verse`. Each link follows the direction recorded in the dataset. Targets use `target_book_id`, `target_chapter`, `target_verse_start`, and an optional `target_verse_end` within the same chapter. Book IDs and verse numbers use the reader's English coordinates. The server excludes targets outside the chapter bounds and collapses duplicate destinations from multiple datasets, keeping the highest vote score for ordering. It leaves out links whose highest score is negative, because OpenBible.info users voted them down. They count nowhere: not in the list, the book chart, or the verse counts. Links with zero votes, or no score, stay. NASB text comes from the existing `verses` table and is read only for the requested page.

The app serves links from its local database. **Settings → Credits** identifies the adapted cross-reference data, its source, and its license. [OpenBible.info cross-reference data](https://www.openbible.info/labs/cross-references/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

### HTTP contract

`GET /api/cross-references/{bookId}/{chapter}` returns an object keyed by source verse number, with a `{ total, bookCount }` value for each verse with links. An absent verse key represents zero links. An unknown chapter returns 404, and a database without cross-reference data returns 503.

`GET /api/cross-references/{bookId}/{chapter}/{verse}` takes optional `book` (destination book ID) and `page` (positive integer, default 1) query parameters. `HEAD` returns the same status and headers without a body. Successful responses use `Cache-Control: no-cache` with the shared Scripture `ETag` described in the [app specification](app-spec.md#compression-and-caching); errors use `no-store`.

```typescript
type CrossReferences = {
  page: number
  pageSize: number
  total: number
  filteredTotal: number
  books: { bookId: number; count: number }[]
  targets: {
    bookId: number
    chapter: number
    startVerse: number
    endVerse: number
    excerpt: string | null
  }[]
}
```

Totals and book counts cover all valid destinations for the source. `filteredTotal` counts destinations matching the optional book filter. A page past the last result returns an empty `targets` array. Single verses use the same start and end. Excerpts contain at most 160 characters.

| Status | Meaning |
| --- | --- |
| 200 | Valid source, including one with zero links |
| 400 | Invalid book filter or page |
| 404 | Invalid source coordinates |
| 503 | Installed database lacks the cross-reference table |
| 500 | Database query failed |

## Acceptance checks

1. Open Matthew 2:15. Activate its icon with the keyboard and with touch. Confirm Hosea 11:1 appears among the related passages. Select Hosea in the chart, clear the filter, then load more results. Confirm book counts stay stable.
2. From Genesis 12:10, follow 2 Kings 8:1–2. Confirm both verses are highlighted and the first receives focus. Go back and check the restored filter, list, scroll position, and focus. Follow a second cross-reference from a destination chapter and return through both steps.
3. Open a search result in its chapter and follow a cross-reference. Return to the original chapter and then to the same search result. Check that original-language visibility and word details still work.
4. Exercise a verse with zero references and simulate a failed request. Retry, switch verses during loading, and confirm a stale response cannot replace the newly selected verse's results.
5. Check the stacked layout on a phone, the desktop layout in both themes, and keyboard navigation. Open **Settings → Credits** to check attribution and the license link.
