// Original-language lines, the interlinear view, and grammar tooltips.
import {
  wordLanguages, wordPattern, results, viewModeButtons, interlinearEnglish, interlinearStatus,
  alignmentRelease, showOriginal, showInterlinear, interlinearMode, originalLines,
  interlinearChapters, alignmentTriggers, restorePreferences, nasbOnScreen,
  passageTranslations,
} from './app.js';
import { element } from './page-helpers.js';
import { missingGreekMessage } from './greek-omissions.js';

let interlinearRefresh = 0;
let interlinearDescription = 0;

function originalText(text, corpus, bookId, { chapter, number }, highlights) {
  const absent = corpus === 'GNT' ? missingGreekMessage(bookId, chapter, number) : undefined;
  const line = element('p', text ?? absent ?? 'Text unavailable.', text ? 'original' : 'missing');
  if (!text) return line;
  [line.lang, line.dir] = wordLanguages[corpus];
  line.dataset.originalText = '';
  const state = { text, corpus, bookId, chapter, number, highlights };
  originalLines.set(line, state);
  renderOriginalText(line, state);
  return line;
}

function originalWord(word, start, { corpus, bookId, chapter, number, highlights }) {
  const button = element('button', undefined, 'word');
  button.append(highlights?.has(start) ? element('mark', word, 'word-match') : word);
  button.type = 'button';
  button.dataset.word = [corpus, bookId, chapter, number, start].join('/');
  button.setAttribute('aria-haspopup', 'dialog');
  return button;
}

function renderOriginalText(line, state) {
  const { text } = state;
  const fragment = document.createDocumentFragment();
  let previous = 0;
  for (const match of text.matchAll(wordPattern)) {
    const [word] = match;
    fragment.append(text.slice(previous, match.index), originalWord(word, match.index, state));
    previous = match.index + word.length;
  }
  fragment.append(text.slice(previous));
  line.classList.remove('interlinear');
  line.replaceChildren(fragment);
  state.rendered = null;
}

function effectiveInterlinearMode(corpus, mode) {
  return corpus === 'LXX' ? 'gloss' : mode;
}

function loadInterlinearChapter(state, mode) {
  const effectiveMode = effectiveInterlinearMode(state.corpus, mode);
  const path = [state.corpus, state.bookId, state.chapter].join('/');
  const key = [path, effectiveMode, effectiveMode === 'nas95' ? alignmentRelease : ''].join(':');
  if (!interlinearChapters.has(key)) {
    const request = fetch('/api/interlinear/' + path + '?english=' + effectiveMode, { signal: AbortSignal.timeout(12000) })
      .then((response) => {
        if (!response.ok) throw new Error('Interlinear unavailable');
        return response.json();
      })
      .then(({ verses, ...payload }) => {
        if (payload.english === 'nas95' && payload.releaseId !== alignmentRelease) throw new Error('Alignment release changed');
        return { ...payload, verses: new Map(verses.map((verse) => [verse.verse, verse])) };
      })
      .catch((error) => {
        if (interlinearChapters.get(key) === request) interlinearChapters.delete(key);
        throw error;
      });
    interlinearChapters.set(key, request);
    if (interlinearChapters.size > 60) interlinearChapters.delete(interlinearChapters.keys().next().value);
  }
  return interlinearChapters.get(key);
}

function renderAlignmentEnglish(meaning, word, state, button, cell, payload) {
  const ids = word.groupIds.filter((id) => payload.groups[id]?.relation === 'translation');
  if (!ids.length) {
    meaning.textContent = word.groupIds.length ? 'No direct equivalent' : 'Unreviewed';
    return;
  }
  cell.dataset.alignmentGroups = ids.join(' ');
  for (const [index, id] of ids.entries()) {
    const group = payload.groups[id];
    const anchor = group.sources[0];
    const isAnchor = anchor.ref.join(':') === [state.bookId, state.chapter, state.number].join(':') &&
      anchor.wordNum === word.wordNum;
    const target = element('button', isAnchor ? group.text : '↔', 'interlinear-group');
    target.type = 'button';
    if (!isAnchor) target.setAttribute('aria-label', 'Shared NAS95 wording: ' + group.text);
    const focus = { id, group, targetTexts: payload.targetTexts };
    alignmentTriggers.set(target, focus);
    if (ids.length === 1) alignmentTriggers.set(button, focus);
    if (index) meaning.append(' · ');
    meaning.append(target);
  }
}

function renderInterlinear(line, state, verse, mode, payload) {
  const fragment = document.createDocumentFragment();
  fragment.append(element('span', payload.english === 'nas95' ? 'NAS95' : 'Gloss', 'interlinear-label'));
  verse.words.forEach((word, index) => {
    const cell = element('span', undefined, 'interlinear-word');
    const form = element('span', undefined, 'interlinear-form');
    const button = originalWord(word.surface, word.start, state);
    const followingStart = verse.words[index + 1]?.start ?? verse.text.length;
    form.append(index === 0 ? verse.text.slice(0, word.start) : '', button, verse.text.slice(word.end, followingStart).trimEnd());
    const lemma = element('span', word.lemma ?? '—', 'interlinear-lemma');
    if (!word.lemma) lemma.setAttribute('aria-label', 'Lemma unavailable');
    const grammar = element('abbr', word.grammar ?? '', 'interlinear-detail interlinear-grammar');
    grammar.hidden = !word.grammar;
    if (word.grammar && word.grammarFull && word.grammarFull !== word.grammar) {
      grammar.dataset.tooltip = word.grammarFull;
      grammar.setAttribute('aria-label', word.grammarFull);
    }
    const meaning = element('span', word.english ?? '—', 'interlinear-detail interlinear-english');
    if (payload.english === 'nas95') {
      meaning.replaceChildren();
      renderAlignmentEnglish(meaning, word, state, button, cell, payload);
    } else if (!word.english) {
      meaning.setAttribute('aria-label', 'English gloss unavailable');
    }
    for (const detail of [lemma, grammar, meaning]) detail.id = 'interlinear-detail-' + ++interlinearDescription;
    button.setAttribute('aria-describedby', [lemma, ...(word.grammar ? [grammar] : []), meaning].map((detail) => detail.id).join(' '));
    cell.append(form, lemma, grammar, meaning);
    fragment.append(cell);
  });
  line.classList.add('interlinear');
  line.replaceChildren(fragment);
  state.rendered = mode;
}

const grammarTooltip = element('div', undefined, 'grammar-tooltip');
let activeGrammarTooltip;

function showGrammarTooltip(target) {
  const text = target?.dataset.tooltip;
  if (!text) return hideGrammarTooltip();
  activeGrammarTooltip = target;
  grammarTooltip.textContent = text;
  grammarTooltip.hidden = false;
  const rect = target.getBoundingClientRect();
  const tip = grammarTooltip.getBoundingClientRect();
  const margin = 8;
  const left = Math.min(
    Math.max(margin, rect.left + (rect.width - tip.width) / 2),
    Math.max(margin, window.innerWidth - tip.width - margin),
  );
  const above = rect.top - tip.height - 6;
  const top = above >= margin ? above : Math.min(rect.bottom + 6, window.innerHeight - tip.height - margin);
  grammarTooltip.style.left = left + 'px';
  grammarTooltip.style.top = top + 'px';
}

function hideGrammarTooltip() {
  activeGrammarTooltip = null;
  grammarTooltip.hidden = true;
}

function focusAlignment(button) {
  const alignment = alignmentTriggers.get(button);
  for (const cell of results.querySelectorAll('[data-alignment-groups]')) {
    cell.classList.toggle('interlinear-linked', Boolean(alignment && cell.dataset.alignmentGroups.split(' ').includes(alignment.id)));
  }
  if (!CSS.highlights) return;
  CSS.highlights.delete('nas95-link');
  if (!alignment) return;
  const highlight = new Highlight();
  for (const { ref, start, end } of alignment.group.spans) {
    const key = ref.join(':');
    for (const row of results.querySelectorAll('[data-interlinear-ref="' + key + '"]')) {
      const english = row.querySelector('.english[data-translation="NASB"]') ?? row.querySelector(':scope > .english');
      if (!english || english.textContent !== alignment.targetTexts[key]) continue;
      const walker = document.createTreeWalker(english, NodeFilter.SHOW_TEXT);
      let offset = 0;
      for (let node = walker.nextNode(); node && offset < end; node = walker.nextNode()) {
        const next = offset + node.length;
        if (next > start) {
          const range = new Range();
          range.setStart(node, Math.max(start - offset, 0));
          range.setEnd(node, Math.min(end - offset, node.length));
          if (!range.collapsed) highlight.add(range);
        }
        offset = next;
      }
    }
  }
  CSS.highlights.set('nas95-link', highlight);
}

function setInterlinearLoading(loading) {
  for (const button of viewModeButtons) {
    if (button.dataset.viewMode === 'int') {
      button.toggleAttribute('data-loading', loading);
      button.setAttribute('aria-busy', String(loading));
    }
  }
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

async function refreshInterlinear() {
  interlinearEnglish.hidden = !(alignmentRelease && showOriginal && showInterlinear && nasbOnScreen());
  if (activeGrammarTooltip && !activeGrammarTooltip.isConnected) hideGrammarTooltip();
  const revision = ++interlinearRefresh;
  if (!showOriginal) {
    hideGrammarTooltip();
    focusAlignment(null);
    interlinearStatus.textContent = '';
    setInterlinearLoading(false);
    return;
  }
  const enabled = showInterlinear;
  if (!enabled) {
    hideGrammarTooltip();
    focusAlignment(null);
  }
  const groups = new Map();
  for (const line of results.querySelectorAll('[data-original-text]')) {
    const state = originalLines.get(line);
    // NAS95 alignment needs a NASB line: tagged passages decide for themselves.
    const mode = passageTranslations(line.closest('.passage')).includes('NASB') ? interlinearMode : 'gloss';
    const targetMode = effectiveInterlinearMode(state.corpus, mode);
    if (state.rendered && (!enabled || state.rendered !== targetMode)) renderOriginalText(line, state);
    if (!enabled || state.rendered === targetMode) continue;
    const chapterKey = [state.corpus, state.bookId, state.chapter, targetMode].join(':');
    let group = groups.get(chapterKey);
    if (!group) {
      group = { state, targetMode, lines: [] };
      groups.set(chapterKey, group);
    }
    group.lines.push([line, state]);
  }
  if (!groups.size) {
    interlinearStatus.textContent = '';
    setInterlinearLoading(false);
    return;
  }
  interlinearStatus.textContent = 'Loading interlinear…';
  setInterlinearLoading(true);
  const pending = [...groups.values()].map(async ({ state, targetMode, lines }) => {
    const payload = await loadInterlinearChapter(state, targetMode);
    if (revision !== interlinearRefresh) return true;
    let missing = false;
    let frameStart = performance.now();
    for (let index = 0; index < lines.length; index++) {
      if (revision !== interlinearRefresh) return true;
      const [line, lineState] = lines[index];
      if (!line.isConnected) continue;
      const verse = payload.verses.get(lineState.number);
      if (verse?.text !== lineState.text || !verse.words.length) {
        missing = true;
        continue;
      }
      const previousWord = line.contains(document.activeElement) ? document.activeElement.dataset.word : null;
      renderInterlinear(line, lineState, verse, targetMode, payload);
      if (previousWord) {
        [...line.querySelectorAll('[data-word]')]
          .find((button) => button.dataset.word === previousWord)?.focus({ preventScroll: true });
      }
      if (index + 1 < lines.length && performance.now() - frameStart >= 12) {
        await nextFrame();
        frameStart = performance.now();
      }
    }
    return !missing;
  });
  const outcomes = await Promise.allSettled(pending);
  if (revision === interlinearRefresh) {
    setInterlinearLoading(false);
    interlinearStatus.textContent = outcomes.some((outcome) => outcome.status === 'rejected' || outcome.value === false)
      ? 'Interlinear is unavailable for some verses.' : '';
  }
}

function initInterlinear() {
  grammarTooltip.setAttribute('role', 'tooltip');
  grammarTooltip.hidden = true;
  document.body.append(grammarTooltip);

  restorePreferences();

  results.addEventListener('focusin', (event) => focusAlignment(event.target));
  results.addEventListener('focusout', () => focusAlignment(null));
  results.addEventListener('click', (event) => event.target.closest('.interlinear-group')?.focus());
  results.addEventListener('mouseover', (event) => {
    const target = event.target.closest('abbr.interlinear-grammar[data-tooltip]');
    if (target) showGrammarTooltip(target);
  });
  results.addEventListener('mouseout', (event) => {
    if (!activeGrammarTooltip) return;
    const related = event.relatedTarget;
    if (!related || !activeGrammarTooltip.contains(related)) hideGrammarTooltip();
  });
  window.addEventListener('scroll', hideGrammarTooltip, { capture: true, passive: true });
  window.addEventListener('resize', hideGrammarTooltip, { passive: true });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideGrammarTooltip();
  });
}

export { originalText, refreshInterlinear, initInterlinear };
