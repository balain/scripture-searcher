// The GNT parsing columns follow MorphGNT's eight-character schema.
const person = { 1: 'first person', 2: 'second person', 3: 'third person' };
const tense = { P: 'present', I: 'imperfect', F: 'future', A: 'aorist', X: 'perfect', Y: 'pluperfect' };
const voice = { A: 'active', M: 'middle', P: 'passive' };
const mood = { I: 'indicative', D: 'imperative', S: 'subjunctive', O: 'optative', N: 'infinitive', P: 'participle' };
const grammaticalCase = { N: 'nominative', G: 'genitive', D: 'dative', A: 'accusative', V: 'vocative' };
const number = { S: 'singular', P: 'plural', D: 'dual' };
const gender = { M: 'masculine', F: 'feminine', N: 'neuter' };
const degree = { C: 'comparative', S: 'superlative' };
const septuagintParts = {
  A: { short: 'Adj', full: 'adjective' },
  C: { short: 'Conj', full: 'conjunction' },
  D: { short: 'Adv', full: 'adverb' },
  I: { short: 'Interj', full: 'interjection' },
  M: { short: 'Num', full: 'numeral' },
  N: { short: 'N', full: 'noun' },
  P: { short: 'Prep', full: 'preposition' },
  RA: { short: 'Art', full: 'definite article' },
  RD: { short: 'DemPron', full: 'demonstrative pronoun' },
  RI: { short: 'IntPron', full: 'interrogative pronoun' },
  RP: { short: 'PersPron', full: 'personal pronoun' },
  RR: { short: 'RelPron', full: 'relative pronoun' },
  RX: { short: 'IndefRelPron', full: 'indefinite relative pronoun' },
  V: { short: 'V', full: 'verb' },
  X: { short: 'Prt', full: 'particle' },
};
const lexicalParts = {
  A: 'adjective', ADV: 'adverb', CONJ: 'conjunction', I: 'interjection', N: 'noun',
  PREP: 'preposition', PRT: 'particle', T: 'article', V: 'verb',
};
const greekPartShort = {
  adjective: 'Adj', adverb: 'Adv', article: 'Art', conjunction: 'Conj',
  interjection: 'Interj', noun: 'N', particle: 'Prt', preposition: 'Prep', verb: 'V',
};
const greekFields = [person, tense, voice, mood, grammaticalCase, number, gender, degree];

const wlcPartShort = {
  Adjective: 'Adj',
  Adverb: 'Adv',
  Article: 'Art',
  Conjunction: 'Conj',
  'Conjunctive imperfect': 'ConjImpf',
  'Conjunctive imperfect Cohortative': 'ConjImpfCoh',
  'Conjunctive imperfect Cohortative if contextual': 'ConjImpfCoh',
  'Conjunctive imperfect Jussive': 'ConjImpfJuss',
  'Conjunctive perfect': 'ConjPerf',
  'Conjunctive waw': 'Conj-w',
  'Consecutive imperfect': 'ConsecImpf',
  'Direct object marker': 'DirObjM',
  Hifil: 'Hif',
  Hitpael: 'Hit',
  Hofal: 'Hof',
  Imperative: 'Impv',
  Imperfect: 'Impf',
  'Imperfect Cohortative': 'ImpfCoh',
  'Imperfect Cohortative if contextual': 'ImpfCoh',
  'Imperfect Jussive': 'ImpfJuss',
  'Infinitive absolute': 'InfA',
  'Infinitive construct': 'InfC',
  Interjection: 'Interj',
  Interrogative: 'Interrog',
  'Negative particle': 'Neg',
  Nifal: 'Nif',
  Noun: 'N',
  Number: 'Num',
  'Paragogic nun': 'Parag-n',
  Participle: 'Ptc',
  Perfect: 'Perf',
  Piel: 'Pi',
  Preposition: 'Prep',
  Pronoun: 'Pron',
  Pual: 'Pu',
  Qal: 'Qal',
  QalPass: 'QalPass',
  QalPassParticiple: 'QalPassPtc',
  Verb: 'V',
  proper: 'Prop',
  relative: 'Rel',
};
const wlcInflectionTokens = {
  first: '1', second: '2', third: '3', person: '',
  masculine: 'm', feminine: 'f', common: 'c',
  singular: 's', singulard: 'sd', plural: 'p', dual: 'd',
  construct: 'c', determinate: 'd', absolute: 'a',
  md: 'md', mdd: 'mdd', fd: 'fd', cd: 'cd', cdc: 'cdc',
};
const wlcFullExpansions = {
  QalPass: 'Qal passive',
  QalPassParticiple: 'Qal passive participle',
  'common singulard': 'common singular determinate',
  md: 'masculine dual',
  mdd: 'masculine dual determinate',
  fd: 'feminine dual',
  cd: 'common dual',
  cdc: 'common dual construct',
};

function abbreviateWlcAtom(atom) {
  if (wlcPartShort[atom]) return wlcPartShort[atom];
  if (atom.startsWith('Preposition-')) return 'Prep-' + atom.slice('Preposition-'.length);
  const ordinal = atom.startsWith('ordinal ');
  const words = (ordinal ? atom.slice('ordinal '.length) : atom).split(/\s+/);
  if (words.length && words.every((word) => Object.hasOwn(wlcInflectionTokens, word))) {
    const compact = words.map((word) => wlcInflectionTokens[word]).join('');
    if (compact) return ordinal ? 'Ord-' + compact : compact;
  }
  return atom;
}

function renderWlcGrammar(code) {
  if (!code) return null;
  const segments = code.split(/\s*\|\s*/).filter(Boolean);
  if (!segments.length) return null;
  const short = segments.map((segment) =>
    segment.split(/\s+-\s+/).map((part) =>
      part.split(/\s*,\s*/).map(abbreviateWlcAtom).join(', ')
    ).join('-')
  ).join(' | ');
  const full = segments.map((segment) =>
    segment.split(/\s+-\s+/).map((part) => wlcFullExpansions[part] ?? part).join(' - ')
  ).join(' · ');
  return { short, full };
}

function renderGrammar(corpus, morph, lexicalPart) {
  const code = morph?.trim() || '';
  if (corpus === 'WLC') return renderWlcGrammar(code);

  if (corpus === 'GNT') {
    const hasCode = code.length === greekFields.length;
    const fields = hasCode ? greekFields.map((names, index) => names[code[index]]) : [];
    const part = fields[1] || fields[3] ? 'verb' : lexicalPart;
    const full = [part, ...fields].filter(Boolean).join(' · ');
    if (!full) return null;

    const partShort = greekPartShort[part];
    const codes = hasCode ? fields.map((value, index) => (value ? code[index] : '')) : [];
    const [p, t, v, m, c, n, g, d] = codes;
    const shortParts = [partShort];
    if (part === 'verb') {
      const tvm = t + v + m;
      const tail = c ? c + n + g : p + n;
      if (tvm) shortParts.push(tvm);
      if (tail) shortParts.push(tail);
    } else {
      const cng = c + n + g;
      if (cng) shortParts.push(cng);
      if (d) shortParts.push(d);
    }
    return { short: shortParts.filter(Boolean).join('-') || full, full };
  }

  const [kind, parsing = ''] = code.split('.');
  const parsedParts = kind.split('+').map((tag) => septuagintParts[tag]).filter(Boolean);
  const [first, second, third, fourth, fifth, sixth] = parsing;
  const isVerb = kind === 'V';
  const features = isVerb
    ? [tense[first], voice[second], mood[third], person[fourth] ?? grammaticalCase[fourth],
      number[fifth], gender[sixth]]
    : [grammaticalCase[first], number[second], gender[third], degree[fourth]];
  const full = [...parsedParts.map(({ full: label }) => label), ...features].filter(Boolean).join(' · ');
  if (!full) return null;

  const kindShort = parsedParts.map(({ short: label }) => label).join('+');
  const shortParts = [kindShort];
  if (isVerb) {
    const tvm = [first, second, third].filter((_, index) => features[index]).join('');
    const tail = [fourth, fifth, sixth].filter((_, index) => features[index + 3]).join('');
    if (tvm) shortParts.push(tvm);
    if (tail) shortParts.push(tail);
  } else {
    const cng = [first, second, third].filter((_, index) => features[index]).join('');
    const deg = features[3] ? fourth : '';
    if (cng) shortParts.push(cng);
    if (deg) shortParts.push(deg);
  }
  return { short: shortParts.filter(Boolean).join('-') || full, full };
}

function greekLexicalPart(lemma, entries) {
  if (!lemma) return;
  const parts = new Set(entries.filter((entry) => entry.lemma?.normalize('NFC') === lemma.normalize('NFC'))
    .map(({ morph }) => lexicalParts[morph?.match(/^G:([A-Z]+)(?:-|$)/)?.[1]]).filter(Boolean));
  if (parts.size === 1) return parts.values().next().value;
}

function interlinearGloss(token) {
  const gloss = token?.gloss?.trim();
  return gloss && gloss !== '-' ? gloss : null;
}

module.exports = { renderGrammar, greekLexicalPart, interlinearGloss };
