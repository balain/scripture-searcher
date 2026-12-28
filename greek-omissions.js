// New Testament verses the Greek edition doesn't have at the English verse number, as
// book:chapter:verse. Most are absent from the edition. Acts 19:41 is printed inside verse 40.
// scripts/check-database.js reports any other New Testament verse without Greek, so this list
// was checked against the database (and checks for Greek stored under other verse numbers).
const verseInGreek = new Map([['44:19:41', 40]]);
const versesWithoutGreek = new Set(`
  40:17:21 40:18:11 40:23:14 41:7:16 41:9:44 41:9:46 41:11:26 41:15:28 42:17:36 42:23:17 43:5:4 43:7:53
  43:8:1 43:8:2 43:8:3 43:8:4 43:8:5 43:8:6 43:8:7 43:8:8 43:8:9 43:8:10 43:8:11
  44:8:37 44:15:34 44:19:41 44:24:7 44:28:29 45:16:25 45:16:26 45:16:27
`.trim().split(/\s+/));

// What the reader shows in place of a verse's Greek line, or undefined for a verse that should
// have Greek, so a missing one still reads as a problem.
function missingGreekMessage(bookId, chapter, verse) {
  const ref = bookId + ':' + chapter + ':' + verse;
  if (verseInGreek.has(ref)) return 'In this Greek edition, this verse is part of verse ' + verseInGreek.get(ref) + '.';
  if (versesWithoutGreek.has(ref)) return 'Not in this Greek edition.';
  return undefined;
}

export { missingGreekMessage, versesWithoutGreek };
