// Small page helpers shared by app.js and the view modules. They depend on nothing in app.js,
// so a module that needs only these doesn't have to import app.js.
import { books } from './reference-parser.js';

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');

function verseLabel(bookId, chapter, start, end = start) {
  return books[bookId - 1][1] + ' ' + chapter + ':' + start + (end > start ? '–' + end : '');
}

export { element, plural, verseLabel };
