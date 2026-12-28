const editions = new Map([
  ['NAS95', 'NAS95'], ['NASB', 'NAS95'], ['WLC', 'WLC'], ['LXX', 'LXX'], ['GNT', 'GNT'],
]);
const maxLength = 1000;
const fieldBits = { surface: 1, exact: 1, lemma: 2, strong: 4 };
const hebrewMarks = /[\u0591-\u05BD\u05BF\u05C1-\u05C2\u05C4-\u05C5\u05C7\u05BE\u05C0\u05C3]/gu;
const hebrewFinals = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
const originalWord = /^[\p{L}\p{N}\p{M}'’ʼ\u05BE-]+$/u;
const strongId = /^[GH]\d+[A-Z]*$/i;
const tokenPattern = /["“”][^"“”]*(?:["“”]|$)|[():=@~>]|[^\s"“”():=@~>]+/gu;

class QueryError extends Error {
  constructor(message, offset) {
    super(message);
    this.offset = offset;
  }
}

function originalKey(corpus, word) {
  const decomposed = word.normalize('NFD');
  const folded = corpus === 'WLC'
    ? decomposed.replace(hebrewMarks, '').replace(/[ךםןףץ]/gu, (letter) => hebrewFinals[letter])
    : decomposed.toLowerCase().replace(/ς/gu, 'σ').replace(/[\u0300-\u036F'’ʼ]/gu, '');
  return folded.normalize('NFC');
}

function tokenize(source, offset = 0) {
  const tokens = [...source.matchAll(tokenPattern)].map((match) => ({ value: match[0], offset: offset + match.index }));
  tokens.push({ value: '', offset: offset + source.length });
  return tokens;
}

const separateWords = (splitEnglishWords) => (text) => splitEnglishWords(text).map((word) => [word]);

function parseCrossQuery(source, splitEnglishWords, groupEnglishWords = separateWords(splitEnglishWords)) {
  if (source.length > maxLength) throw new QueryError('Enter up to 1,000 characters.', maxLength);
  const tokens = tokenize(source);
  const used = new Set();
  let cursor = 0;
  let atoms = 0;
  let clauses = 0;

  const current = () => tokens[cursor];
  const is = (value) => current().value.toUpperCase() === value;
  const accept = (value) => is(value) && Boolean(tokens[cursor++]);
  function expect(value, message) {
    if (!accept(value)) throw new QueryError(message, current().offset);
  }
  function countAtoms(count, offset) {
    atoms += count;
    if (atoms > 32) throw new QueryError('Use up to 32 search terms.', offset);
  }

  function term(stream, corpus) {
    const prefix = stream[0].value === '@' || stream[0].value === '=' ? stream.shift().value : '';
    const { value, offset } = stream.shift() ?? { value: '', offset: current().offset };
    if (!originalWord.test(value) || !/[\p{L}\p{N}]/u.test(value)) {
      throw new QueryError('Enter an original-language word or identifier.', offset);
    }
    countAtoms(1, offset);
    if (prefix === '@' && strongId.test(value)) {
      return { field: 'strong', value: value[0].toUpperCase() + value.slice(1) };
    }
    const key = originalKey(corpus, value);
    if (prefix === '=') return { field: 'exact', value: value.normalize('NFC'), key };
    return { field: prefix === '@' ? 'lemma' : 'surface', value: key };
  }

  function singleTerm(corpus) {
    const count = is('@') || is('=') ? 2 : 1;
    const result = term(tokens.slice(cursor, cursor + count), corpus);
    cursor += count;
    return result;
  }

  function pattern(corpus) {
    const { value, offset } = current();
    const quoted = /^["“”]/u.test(value);
    if (quoted && (value.length === 1 || !/["“”]$/u.test(value))) {
      throw new QueryError('Close the phrase with a double quote.', offset);
    }
    if (corpus === 'NAS95') {
      if (!value || /^[:()=@~>]/u.test(value) || (!quoted && /^(AND|OR|NOT)$/i.test(value)) ||
          (quoted && /(^|\s)[=@]/u.test(value.slice(1, -1)))) {
        throw new QueryError('Use an English word or a quoted phrase for NAS95.', offset);
      }
      cursor++;
      const words = splitEnglishWords(quoted ? value.slice(1, -1) : value);
      if (!words.length) throw new QueryError('Enter at least one search word.', offset);
      countAtoms(words.length, offset);
      return quoted ? [words] : groupEnglishWords(value);
    }
    if (quoted) {
      cursor++;
      const stream = tokenize(value.slice(1, -1), offset + 1);
      if (!stream[0].value) throw new QueryError('Enter at least one word in the phrase.', offset);
      const terms = [];
      while (stream[0]?.value) terms.push(term(stream, corpus));
      return { kind: 'phrase', terms };
    }
    if (/^(AND|OR|NOT)$/i.test(value)) throw new QueryError('Enter a search term before the operator.', offset);
    const first = singleTerm(corpus);
    if (!is('>') && !is('~')) return { kind: 'term', terms: [first] };
    const kind = is('>') ? 'ordered' : 'unordered';
    cursor++;
    const distanceToken = current();
    const distance = Number(distanceToken.value);
    if (!/^\d{1,2}$/.test(distanceToken.value) || distance < 1 || distance > 20) {
      throw new QueryError('Use a distance from 1 to 20.', distanceToken.offset);
    }
    cursor++;
    return { kind, distance, terms: [first, singleTerm(corpus)] };
  }

  function clause() {
    const { value, offset } = current();
    const edition = editions.get(value.toUpperCase());
    if (!edition) throw new QueryError('Choose an edition: NAS95, WLC, LXX or GNT.', offset);
    used.add(edition);
    if (++clauses > 8) throw new QueryError('Use up to eight edition clauses.', offset);
    cursor++;
    expect(':', 'Use a colon after the edition.');
    const grouped = accept('(');
    const patterns = [pattern(edition)];
    if (grouped) {
      while (!is(')') && current().value) patterns.push(pattern(edition));
      expect(')', 'Close the edition clause with a parenthesis.');
    }
    if (edition === 'NAS95') return { edition, groups: patterns.flat() };
    const fields = patterns.flatMap((item) => item.terms).reduce((mask, item) => mask | fieldBits[item.field], 0);
    return { edition, patterns, fields };
  }

  function operand() {
    if (!accept('(')) return clause();
    const inner = query();
    expect(')', 'Close the query group with a parenthesis.');
    return inner;
  }
  function conjunction() {
    let left = operand();
    while (accept('AND')) {
      const exclude = accept('NOT');
      left = { op: exclude ? 'exclude' : 'and', left, right: exclude ? clause() : operand() };
    }
    return left;
  }
  function query() {
    let left = conjunction();
    while (accept('OR')) left = { op: 'or', left, right: conjunction() };
    return left;
  }

  const tree = query();
  if (current().value) throw new QueryError('Expected AND, OR or the end of the query.', current().offset);
  if (used.size < 2) throw new QueryError('Search at least two different editions.', source.length);
  return tree;
}

module.exports = { fieldBits, originalKey, parseCrossQuery, QueryError };
