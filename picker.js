// The passage picker: book, chapter and verse grids, and the press-and-drag wheels.
import { books, splitReferences, parseReference } from './reference-parser.js';
import {
  WHEEL_PAD, WHEEL_HUB_RADIUS, WHEEL_DEADZONE, WHEEL_CONTROLS_HEIGHT, SVG_NS, clampWheelAnchor,
  normalizeAngleToArc, buildAdaptiveWheelLayout, computePagedBlockItems, buildSectorPathData,
} from './picker-geometry.js';
import {
  parseTaggedReference, taggedLabel, verseCounts, loadVerseCounts, loadChapter, form, input,
  clearReferencesBtn, openPickerBtn, passagePicker, pickerPreview, pickerHint, pickerRangeModeBtn,
  pickerWholeChapterBtn, pickerCommitBtn, pickerCloseBtn, pickerStepButtons, pickerBooksGrid,
  pickerChaptersGrid, pickerVersesGrid, pickerBooksCol, pickerChaptersCol, pickerVersesCol,
  chapterWheel, busy, selectionMode, pickerBubbleScale, entryMode, selectionModeVerb,
  syncClearReferences, setEntryMode, setToolbarCollapsed, setControls, runLookup,
} from './app.js';
import { element } from './page-helpers.js';

const textareaBookLabels = [
  'Gen', 'Ex', 'Lev', 'Num', 'Dt', 'Jos',
  'Jdg', 'Ru', '1Sm', '2Sm', '1Kg', '2Kg',
  '1Ch', '2Ch', 'Ezr', 'Neh', 'Est', 'Job',
  'Ps', 'Pr', 'Ecc', 'Sos', 'Isa', 'Jer',
  'Lam', 'Ez', 'Dan', 'Hos', 'Jl', 'Am',
  'Ob', 'Jon', 'Mic', 'Nah', 'Hab', 'Zep',
  'Hag', 'Zec', 'Mal',
  'Mt', 'Mk', 'Lk', 'Jn', 'Ac', 'Rom',
  '1Co', '2Co', 'Gal', 'Eph', 'Php', 'Col',
  '1Th', '2Th', '1Tm', '2Tm', 'Tit', 'Phm',
  'Heb', 'Jas', '1Pt', '2Pt', '1Jn', '2Jn',
  '3Jn', 'Jud', 'Rev',
];

const pickerState = {
  open: false,
  step: 'book',
  rangeMode: false,
  bookId: null,
  chapterStart: null,
  chapterEnd: null,
  verseSpans: [],
  verseStart: null,
  verseEnd: null,
  verseAnchorLocked: false,
  verseLoadToken: 0,
  drag: null,
  wheel: null,
  wheelMulti: false,
  touchPending: null,
  suppressTriggerClick: false,
};

function setPickerStep(step) {
  pickerState.step = step;
  passagePicker.dataset.step = step;
  updatePickerUI();
}

function resetToBooks() {
  pickerState.bookId = null;
  pickerState.chapterStart = null;
  pickerState.chapterEnd = null;
  pickerState.verseSpans = [];
  pickerState.verseStart = null;
  pickerState.verseEnd = null;
  pickerState.verseAnchorLocked = false;
  pickerState.verseLoadToken++;
  pickerChaptersGrid.replaceChildren(element('p', 'Select a book.', 'picker-empty'));
  pickerVersesGrid.replaceChildren(element('p', 'Select a chapter.', 'picker-empty'));
  setPickerStep('book');
}

function mergeVerseSpans(spans) {
  if (!spans.length) return [];
  const sorted = spans
    .map(({ start, end }) => ({ start: Math.min(start, end), end: Math.max(start, end) }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged.at(-1);
    const curr = sorted[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function currentVerseSpans() {
  const spans = [...pickerState.verseSpans];
  if (pickerState.verseStart !== null && pickerState.verseEnd !== null) {
    spans.push({ start: pickerState.verseStart, end: pickerState.verseEnd });
  }
  return mergeVerseSpans(spans);
}

function formatPickerReference({ short = false } = {}) {
  if (!pickerState.bookId) return null;
  const bookName = short ? textareaBookLabels[pickerState.bookId - 1] : books[pickerState.bookId - 1][1];
  if (pickerState.chapterStart === null) return null;
  const chStart = pickerState.chapterStart;
  const chEnd = pickerState.chapterEnd ?? chStart;
  if (chEnd !== chStart) {
    const lo = Math.min(chStart, chEnd);
    const hi = Math.max(chStart, chEnd);
    return bookName + ' ' + lo + '-' + hi;
  }
  const spans = currentVerseSpans();
  if (!spans.length) return bookName + ' ' + chStart;
  const list = spans.map(({ start, end }) => (start === end ? String(start) : start + '-' + end)).join(', ');
  return bookName + ' ' + chStart + ':' + list;
}

function updatePickerUI() {
  passagePicker.dataset.step = pickerState.step;
  pickerBooksCol.setAttribute('aria-hidden', String(pickerState.step !== 'book'));
  pickerChaptersCol.setAttribute('aria-hidden', String(pickerState.step !== 'chapter'));
  pickerVersesCol.setAttribute('aria-hidden', String(pickerState.step !== 'verse'));

  for (const tile of pickerBooksGrid.querySelectorAll('button[data-picker-book]')) {
    const selected = Number(tile.dataset.pickerBook) === pickerState.bookId;
    tile.toggleAttribute('data-selected', selected);
    tile.setAttribute('aria-pressed', String(selected));
  }

  const chLo = pickerState.chapterStart === null
    ? null : Math.min(pickerState.chapterStart, pickerState.chapterEnd ?? pickerState.chapterStart);
  const chHi = pickerState.chapterStart === null
    ? null : Math.max(pickerState.chapterStart, pickerState.chapterEnd ?? pickerState.chapterStart);

  for (const tile of pickerChaptersGrid.querySelectorAll('button[data-picker-chapter]')) {
    const ch = Number(tile.dataset.pickerChapter);
    const inRange = chLo !== null && ch >= chLo && ch <= chHi;
    const isEnd = chLo !== null && (ch === chLo || ch === chHi);
    tile.toggleAttribute('data-in-range', inRange && !isEnd);
    tile.toggleAttribute('data-selected', isEnd);
    tile.setAttribute('aria-pressed', String(inRange));
  }

  const spans = currentVerseSpans();
  const isSingleActiveChapter = pickerState.chapterStart !== null &&
    (pickerState.chapterEnd === null || pickerState.chapterEnd === pickerState.chapterStart);

  for (const tile of pickerVersesGrid.querySelectorAll('button[data-picker-verse]')) {
    const v = Number(tile.dataset.pickerVerse);
    const inSpan = isSingleActiveChapter && spans.some(({ start, end }) => v >= start && v <= end);
    const isEndpoint = isSingleActiveChapter && spans.some(({ start, end }) => v === start || v === end);
    const isAnchor = isSingleActiveChapter && pickerState.verseAnchorLocked && v === pickerState.verseStart;
    tile.toggleAttribute('data-in-range', inSpan && !isEndpoint);
    tile.toggleAttribute('data-selected', isEndpoint);
    tile.toggleAttribute('data-anchor', isAnchor);
    tile.setAttribute('aria-pressed', String(inSpan));
  }

  const shortBook = pickerState.bookId ? textareaBookLabels[pickerState.bookId - 1] : null;
  for (const tab of pickerStepButtons) {
    const step = tab.dataset.pickerStep;
    const active = step === pickerState.step;
    tab.setAttribute('aria-selected', String(active));
    if (step === 'book') {
      tab.textContent = shortBook ? 'Book: ' + shortBook : 'Book';
      tab.disabled = false;
    } else if (step === 'chapter') {
      tab.textContent = chLo !== null
        ? (chLo === chHi ? 'Ch: ' + chLo : 'Ch: ' + chLo + '–' + chHi)
        : 'Chapter';
      tab.disabled = !pickerState.bookId;
    } else if (step === 'verse') {
      tab.textContent = spans.length
        ? 'Verses: ' + spans.map(({ start, end }) => (start === end ? start : start + '–' + end)).join(',')
        : 'Verses';
      tab.disabled = !isSingleActiveChapter;
    }
  }

  const bookName = pickerState.bookId ? books[pickerState.bookId - 1][1] : null;
  const reference = formatPickerReference();

  if (!bookName) {
    pickerPreview.textContent = 'Choose a book, chapter, and verse';
  } else if (pickerState.chapterStart === null) {
    pickerPreview.textContent = bookName + ' — choose a chapter';
  } else {
    pickerPreview.textContent = reference;
  }

  const booksReady = pickerState.step === 'book' &&
    pickerBooksGrid.scrollHeight <= pickerBooksGrid.clientHeight + 2;
  const chaptersReady = pickerState.step === 'chapter' && Boolean(pickerState.bookId) &&
    pickerChaptersGrid.scrollHeight <= pickerChaptersGrid.clientHeight + 2;
  const versesReady = pickerState.step === 'verse' && isSingleActiveChapter &&
    (pickerState.rangeMode || pickerVersesGrid.scrollHeight <= pickerVersesGrid.clientHeight + 2);

  pickerBooksGrid.toggleAttribute('data-touch-drag-ready', booksReady);
  pickerChaptersGrid.toggleAttribute('data-touch-drag-ready', chaptersReady);
  pickerVersesGrid.toggleAttribute('data-touch-drag-ready', versesReady);

  if (pickerState.drag?.origin === 'book') {
    pickerHint.textContent = pickerState.chapterStart !== null
      ? 'Release for ' + bookName + ' ' + pickerState.chapterStart + ' verses'
      : 'Drag to a chapter · Lift to go back to books';
  } else if (pickerState.step === 'book') {
    pickerHint.textContent = 'Press a book & drag to a chapter';
  } else if (pickerState.step === 'chapter') {
    pickerHint.textContent = 'Tap a chapter, or drag across chapters';
  } else if (pickerState.rangeMode && isSingleActiveChapter) {
    pickerHint.textContent = pickerState.verseAnchorLocked && pickerState.verseStart !== null
      ? 'From :' + pickerState.verseStart + ' — drag or tap end'
      : 'Range: drag or tap start & end';
  } else if (pickerState.drag && pickerState.verseAnchorLocked && pickerState.verseStart !== null) {
    pickerHint.textContent = 'From :' + pickerState.verseStart + ' — drag to end';
  } else if (spans.length) {
    pickerHint.textContent = 'Release to ' + selectionModeVerb().toLowerCase() + ' · Hold Shift to add another verse span';
  } else {
    pickerHint.textContent = versesReady
      ? 'Tap or drag across verses'
      : 'Tap a verse, or tap Range to select a span';
  }

  const dragging = Boolean(pickerState.drag);
  pickerRangeModeBtn.hidden = pickerState.step !== 'verse' || !isSingleActiveChapter;
  pickerRangeModeBtn.setAttribute('aria-pressed', String(pickerState.rangeMode));
  pickerWholeChapterBtn.hidden = !isSingleActiveChapter || pickerState.drag?.origin === 'book';
  if (isSingleActiveChapter) {
    pickerWholeChapterBtn.textContent = 'Whole ch. ' + pickerState.chapterStart;
  }
  pickerCommitBtn.textContent = selectionModeVerb();
  pickerCommitBtn.hidden = dragging || !reference || (isSingleActiveChapter && !spans.length);
  setControls();
}

const bookCategorySpecs = [
  { key: 'law', testament: 'ot', label: 'Law', shortLabel: 'Law', maxBookId: 5 },
  { key: 'history', testament: 'ot', label: 'History', shortLabel: 'History', maxBookId: 17 },
  { key: 'poetry', testament: 'ot', label: 'Poetry', shortLabel: 'Poetry', maxBookId: 22 },
  { key: 'major-prophets', testament: 'ot', label: 'Major Prophets', shortLabel: 'Major', maxBookId: 27 },
  { key: 'minor-prophets', testament: 'ot', label: 'Minor Prophets', shortLabel: 'Minor', maxBookId: 39 },
  { key: 'gospels', testament: 'nt', label: 'Gospels', shortLabel: 'Gospels', maxBookId: 43 },
  { key: 'acts', testament: 'nt', label: 'Acts', shortLabel: 'Acts', maxBookId: 44 },
  { key: 'pauline', testament: 'nt', label: 'Pauline Epistles', shortLabel: 'Paul', maxBookId: 57 },
  { key: 'general', testament: 'nt', label: 'General Epistles', shortLabel: 'General', maxBookId: 65 },
  { key: 'prophecy', testament: 'nt', label: 'Revelation', shortLabel: 'Rev', maxBookId: 66 },
];

function bookCategoryForId(bookId) {
  return bookCategorySpecs.find((spec) => bookId <= spec.maxBookId) ?? bookCategorySpecs[bookCategorySpecs.length - 1];
}

function buildBookTiles() {
  const group = element('div', undefined, 'picker-book-group');
  for (let i = 0; i < books.length; i++) {
    const book = books[i];
    const bookId = i + 1;
    const category = bookCategoryForId(bookId);
    const tile = element('button', textareaBookLabels[i], 'picker-tile');
    tile.type = 'button';
    tile.dataset.pickerBook = String(bookId);
    tile.dataset.testament = category.testament;
    tile.dataset.bookType = category.key;
    const testamentShort = category.testament === 'ot' ? 'OT' : 'NT';
    const testamentFull = category.testament === 'ot' ? 'Old Testament' : 'New Testament';
    tile.title = book[1] + ' (' + testamentShort + ' · ' + category.label + ')';
    tile.setAttribute('aria-label', book[1] + ', ' + testamentFull + ', ' + category.label);
    tile.setAttribute('aria-pressed', 'false');
    group.append(tile);
  }

  const legend = element('div', undefined, 'picker-book-legend');
  legend.setAttribute('aria-hidden', 'true');
  for (const [testament, heading] of [['ot', 'OT'], ['nt', 'NT']]) {
    const row = element('div', undefined, 'picker-legend-group');
    row.append(element('span', heading, 'picker-legend-testament'));
    for (const spec of bookCategorySpecs) {
      if (spec.testament !== testament) continue;
      const item = element('span', undefined, 'picker-legend-item');
      const swatch = element('span', undefined, 'picker-legend-swatch');
      swatch.dataset.testament = spec.testament;
      swatch.dataset.bookType = spec.key;
      item.append(swatch, document.createTextNode(spec.shortLabel));
      row.append(item);
    }
    legend.append(row);
  }

  pickerBooksGrid.replaceChildren(group, legend);
}

async function resolveVerseCount(bookId, chapter) {
  try {
    const counts = await loadVerseCounts();
    const count = counts[bookId - 1]?.[chapter - 1];
    if (count > 0) return count;
  } catch {
    // Fall back to loading the chapter directly if verse counts are unavailable.
  }
  const { lastVerse } = await loadChapter(bookId + '/' + chapter);
  return lastVerse;
}

async function renderVersesForChapter(bookId, chapter) {
  const token = ++pickerState.verseLoadToken;
  if (verseCounts?.[bookId - 1]?.[chapter - 1] > 0) {
    paintVerseGrid(verseCounts[bookId - 1][chapter - 1]);
    return;
  }
  pickerVersesGrid.replaceChildren(element('p', 'Loading verses…', 'picker-empty'));
  try {
    const count = await resolveVerseCount(bookId, chapter);
    if (token !== pickerState.verseLoadToken || pickerState.bookId !== bookId || pickerState.chapterStart !== chapter) return;
    paintVerseGrid(count);
  } catch {
    if (token !== pickerState.verseLoadToken) return;
    pickerVersesGrid.replaceChildren(element('p', 'Could not load verse count.', 'picker-empty'));
  }
}

function paintVerseGrid(count) {
  const tiles = [];
  for (let v = 1; v <= count; v++) {
    const tile = element('button', String(v), 'picker-tile');
    tile.type = 'button';
    tile.dataset.pickerVerse = String(v);
    tile.setAttribute('aria-pressed', 'false');
    tiles.push(tile);
  }
  pickerVersesGrid.replaceChildren(...tiles);
  updatePickerUI();
}

function selectBook(bookId) {
  if (pickerState.bookId === bookId && pickerChaptersGrid.querySelector('button[data-picker-chapter]')) return;
  pickerState.bookId = bookId;
  pickerState.chapterStart = null;
  pickerState.chapterEnd = null;
  pickerState.verseSpans = [];
  pickerState.verseStart = null;
  pickerState.verseEnd = null;
  pickerState.verseAnchorLocked = false;
  pickerState.verseLoadToken++;

  const [, , lastChapter] = books[bookId - 1];
  const chapterTiles = [];
  for (let ch = 1; ch <= lastChapter; ch++) {
    const tile = element('button', String(ch), 'picker-tile');
    tile.type = 'button';
    tile.dataset.pickerChapter = String(ch);
    tile.setAttribute('aria-pressed', 'false');
    chapterTiles.push(tile);
  }
  pickerChaptersGrid.replaceChildren(...chapterTiles);
  pickerChaptersGrid.scrollTop = 0;
  pickerVersesGrid.replaceChildren(element('p', 'Select a chapter.', 'picker-empty'));
  updatePickerUI();
}

function selectChapterRange(startCh, endCh) {
  if (!pickerState.bookId) return;
  const changedSingle = startCh === endCh &&
    (pickerState.chapterStart !== startCh || pickerState.chapterEnd !== startCh ||
      !pickerVersesGrid.querySelector('button[data-picker-verse]'));
  pickerState.chapterStart = startCh;
  pickerState.chapterEnd = endCh;
  pickerState.verseSpans = [];
  pickerState.verseStart = null;
  pickerState.verseEnd = null;
  pickerState.verseAnchorLocked = false;

  if (startCh !== endCh) {
    pickerState.verseLoadToken++;
    const lo = Math.min(startCh, endCh);
    const hi = Math.max(startCh, endCh);
    pickerVersesGrid.replaceChildren(element('p', 'Release to load chapters ' + lo + '–' + hi + '.', 'picker-empty'));
    updatePickerUI();
  } else if (changedSingle) {
    pickerVersesGrid.scrollTop = 0;
    renderVersesForChapter(pickerState.bookId, startCh);
    updatePickerUI();
  } else {
    updatePickerUI();
  }
}

function applySelectionAndRun(reference) {
  if (!reference || busy) return;
  // Picking a passage while in a search mode jumps to that passage instead of
  // mixing it into the search text.
  const fromSearch = entryMode !== 'reference';
  if (fromSearch) setEntryMode('reference');
  let nextRaw = reference;
  if (!fromSearch && selectionMode !== 'replace') {
    let canonical = reference;
    try {
      canonical = parseReference(reference).label;
    } catch {
      // Keep provided text if parsing fails.
    }
    const existing = splitReferences(input.value).filter((item) => {
      try {
        return taggedLabel(parseTaggedReference(item)) !== canonical;
      } catch {
        return item !== canonical && item !== reference;
      }
    });
    nextRaw = (selectionMode === 'append' ? [...existing, reference] : [reference, ...existing]).join('; ');
  }
  input.value = nextRaw;
  syncClearReferences();
  closePicker();
  runLookup(nextRaw);
}

function openPicker() {
  if (busy) return;
  setToolbarCollapsed(false);
  pickerState.open = true;
  pickerState.rangeMode = false;
  pickerState.step = 'book';
  passagePicker.hidden = false;
  openPickerBtn.setAttribute('aria-expanded', 'true');
  loadVerseCounts().catch(() => {});
  if (!pickerState.bookId) {
    pickerChaptersGrid.replaceChildren(element('p', 'Select a book.', 'picker-empty'));
    pickerVersesGrid.replaceChildren(element('p', 'Select a chapter.', 'picker-empty'));
  }
  updatePickerUI();
}


function renderWheelSurface(wheel) {
  let svg = wheel.surface;
  if (!svg) {
    svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'wheel-surface');
    svg.setAttribute('aria-hidden', 'true');
    wheel.surface = svg;
  }

  const shapes = [];
  const hubPadR = WHEEL_HUB_RADIUS + 6;
  const pillR = wheel.pillSize / 2;
  const edgePad = 4;

  shapes.push({ type: 'circle', cx: wheel.cx, cy: wheel.cy, r: hubPadR });

  let minX = wheel.cx - hubPadR;
  let maxX = wheel.cx + hubPadR;
  let minY = wheel.cy - hubPadR;
  let maxY = wheel.cy + hubPadR;

  const includeCircle = (cx, cy, r) => {
    shapes.push({ type: 'circle', cx, cy, r });
    minX = Math.min(minX, cx - r);
    maxX = Math.max(maxX, cx + r);
    minY = Math.min(minY, cy - r);
    maxY = Math.max(maxY, cy + r);
  };

  const includeSector = (cx, cy, r, firstAngle, lastAngle, itemPts) => {
    const span = lastAngle - firstAngle;
    if (span > 0.02) {
      shapes.push({ type: 'path', d: buildSectorPathData(cx, cy, r, firstAngle, lastAngle), absCx: cx, absCy: cy });
      // Bound using endpoints + any cardinal extremes (0, pi/2, pi, 3pi/2) inside [firstAngle, lastAngle]
      const checkAngles = [firstAngle, lastAngle];
      for (const card of [-Math.PI / 2, 0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
        const nc = normalizeAngleToArc(card, firstAngle);
        if (nc >= firstAngle && nc <= lastAngle) checkAngles.push(nc);
      }
      for (const a of checkAngles) {
        minX = Math.min(minX, cx + r * Math.cos(a));
        maxX = Math.max(maxX, cx + r * Math.cos(a));
        minY = Math.min(minY, cy + r * Math.sin(a));
        maxY = Math.max(maxY, cy + r * Math.sin(a));
      }
    }
    for (const pt of itemPts) {
      includeCircle(pt.x, pt.y, pillR + edgePad);
    }
  };

  if (wheel.isPaged) {
    if (wheel.blockFullCircle) {
      includeCircle(wheel.cx, wheel.cy, wheel.innerRadius + Math.max(wheel.blockWidth / 2, wheel.blockHeight / 2) + edgePad);
    } else if (wheel.blockItems.length) {
      const bw = wheel.blockWidth / 2 + edgePad;
      const bh = wheel.blockHeight / 2 + edgePad;
      for (const b of wheel.blockItems) {
        shapes.push({ type: 'rect', x: b.x - bw, y: b.y - bh, width: bw * 2, height: bh * 2, rx: bh });
        minX = Math.min(minX, b.x - bw);
        maxX = Math.max(maxX, b.x + bw);
        minY = Math.min(minY, b.y - bh);
        maxY = Math.max(maxY, b.y + bh);
      }
      const bFirst = wheel.blockItems[0].angle;
      const bLast = wheel.blockItems[wheel.blockItems.length - 1].angle;
      if (bLast - bFirst > 0.02) {
        shapes.push({ type: 'path', d: buildSectorPathData(wheel.cx, wheel.cy, wheel.innerRadius + 14, bFirst, bLast), absCx: wheel.cx, absCy: wheel.cy });
      }
    }
    if (wheel.fanRings?.length) {
      for (const ring of wheel.fanRings) {
        const itemsOnRing = wheel.outerItems.filter((it) => Math.abs(Math.hypot(it.x - wheel.cx, it.y - wheel.cy) - ring.radius) < 1);
        includeSector(wheel.cx, wheel.cy, ring.radius + pillR + edgePad, ring.firstAngle, ring.lastAngle, itemsOnRing);
      }
    }
  } else {
    const allFull = wheel.rings.length > 0 && wheel.rings.every((ring) => ring.fullCircle);
    if (allFull) {
      includeCircle(wheel.cx, wheel.cy, wheel.maxItemRadius + pillR + edgePad);
    } else {
      let idx = 0;
      for (const ring of wheel.rings) {
        const ringPts = wheel.ringItems.slice(idx, idx + ring.angles.length);
        idx += ring.angles.length;
        if (ring.fullCircle) {
          includeCircle(wheel.cx, wheel.cy, ring.radius + pillR + edgePad);
        } else {
          includeSector(wheel.cx, wheel.cy, ring.radius + pillR + edgePad, ring.firstAngle, ring.lastAngle, ringPts);
        }
      }
    }
  }

  const strokePad = 2;
  const left = Math.max(0, Math.floor(minX - strokePad));
  const top = Math.max(0, Math.floor(minY - strokePad));
  const right = Math.min(wheel.vw, Math.ceil(maxX + strokePad));
  const bottom = Math.min(wheel.vh, Math.ceil(maxY + strokePad));
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);

  svg.style.left = left + 'px';
  svg.style.top = top + 'px';
  svg.style.width = width + 'px';
  svg.style.height = height + 'px';
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

  const buildLayer = (cls) => {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', cls);
    g.setAttribute('transform', `translate(${-left}, ${-top})`);
    for (const s of shapes) {
      const node = document.createElementNS(SVG_NS, s.type);
      for (const [k, v] of Object.entries(s)) {
        if (k === 'type' || k === 'absCx' || k === 'absCy') continue;
        node.setAttribute(k, typeof v === 'number' ? v.toFixed(1) : v);
      }
      g.append(node);
    }
    return g;
  };

  svg.replaceChildren(buildLayer('wheel-surface-outline'), buildLayer('wheel-surface-fill'));
  return svg;
}

function closeChapterWheel() {
  if (!pickerState.wheel) return;
  pickerState.wheel = null;
  chapterWheel.hidden = true;
  chapterWheel.removeAttribute('data-mode');
  chapterWheel.setAttribute('aria-hidden', 'true');
  chapterWheel.replaceChildren();
}

function placeWheelControls(wheel, controls) {
  const vw = wheel.vw;
  const vh = wheel.vh;
  const pad = WHEEL_PAD;
  const pillR = wheel.pillSize / 2;
  let minY = wheel.cy - WHEEL_HUB_RADIUS - 6;
  let maxY = wheel.cy + WHEEL_HUB_RADIUS + 6;

  if (wheel.isPaged) {
    // Reserve envelope covering any block's outer fan so controls never collide when switching blocks
    const maxR = wheel.maxItemRadius + pillR + 6;
    const minBlockY = Math.min(...wheel.blockItems.map((b) => b.y), wheel.cy);
    const maxBlockY = Math.max(...wheel.blockItems.map((b) => b.y), wheel.cy);
    if (wheel.blockFullCircle) {
      minY = Math.min(minY, wheel.cy - maxR);
      maxY = Math.max(maxY, wheel.cy + maxR);
    } else {
      minY = Math.min(minY, Math.max(pad, minBlockY - (wheel.outerGap + wheel.outerStep * 2 + pillR + 4)));
      maxY = Math.max(maxY, Math.min(vh - pad, maxBlockY + (wheel.outerGap + wheel.outerStep * 2 + pillR + 4)));
    }
    if (wheel.surface) {
      const sTop = parseFloat(wheel.surface.style.top);
      const sHeight = parseFloat(wheel.surface.style.height);
      minY = Math.min(minY, sTop);
      maxY = Math.max(maxY, sTop + sHeight);
    }
  } else {
    for (const item of wheel.ringItems) {
      minY = Math.min(minY, item.y - pillR - 6);
      maxY = Math.max(maxY, item.y + pillR + 6);
    }
  }

  const belowY = maxY + 6;
  const aboveY = minY - 6;
  const fitsBelow = belowY + WHEEL_CONTROLS_HEIGHT <= vh - pad;
  const fitsAbove = aboveY - WHEEL_CONTROLS_HEIGHT >= pad;

  let above = false;
  if (fitsBelow && fitsAbove) {
    above = (wheel.cy - aboveY) < (belowY - wheel.cy);
  } else if (fitsAbove) {
    above = true;
  } else if (fitsBelow) {
    above = false;
  } else {
    above = (aboveY - pad) > (vh - pad - belowY);
  }

  controls.toggleAttribute('data-above', above);
  const topY = above
    ? Math.max(pad + WHEEL_CONTROLS_HEIGHT, aboveY)
    : Math.min(vh - pad - WHEEL_CONTROLS_HEIGHT, belowY);
  controls.style.top = topY + 'px';
  const halfW = controls.offsetWidth / 2;
  const ctrlX = Math.min(Math.max(wheel.cx, 8 + halfW), Math.max(8 + halfW, vw - 8 - halfW));
  controls.style.left = ctrlX + 'px';
}

function syncVerseWheelVisuals(wheel) {
  if (!wheel || wheel.mode !== 'verse') return;
  const spans = currentVerseSpans();
  const list = wheel.isPaged ? wheel.outerItems : wheel.ringItems;
  for (const item of list) {
    const v = item.value;
    const inSpan = spans.some(({ start, end }) => v >= start && v <= end);
    const isEndpoint = spans.some(({ start, end }) => v === start || v === end);
    const isAnchor = pickerState.verseAnchorLocked && v === pickerState.verseStart;
    item.el.toggleAttribute('data-in-range', inSpan && !isEndpoint);
    item.el.toggleAttribute('data-selected', isEndpoint);
    item.el.toggleAttribute('data-anchor', isAnchor);
  }

  if (wheel.loading) {
    wheel.hub.textContent = '…';
    wheel.hub.removeAttribute('data-commit');
  } else if (spans.length) {
    const summary = spans.map(({ start, end }) => (start === end ? start : start + '–' + end)).join(',');
    wheel.hub.textContent = wheel.shortBook + ' ' + wheel.chapter + ':' + summary;
    wheel.hub.setAttribute('data-commit', '');
  } else {
    wheel.hub.textContent = wheel.shortBook + ' ' + wheel.chapter;
    wheel.hub.removeAttribute('data-commit');
  }

  if (wheel.rangeBtn) wheel.rangeBtn.setAttribute('aria-pressed', String(pickerState.rangeMode));
  if (wheel.multiBtn) wheel.multiBtn.setAttribute('aria-pressed', String(pickerState.wheelMulti));
  if (wheel.commitBtn) {
    wheel.commitBtn.textContent = selectionModeVerb();
    wheel.commitBtn.hidden = !spans.length;
  }
  updatePickerUI();
}

function setWheelBlock(wheel, blockIndex) {
  if (!wheel?.isPaged || wheel.activeBlockIndex === blockIndex) return;
  wheel.activeBlockIndex = blockIndex;
  for (let i = 0; i < wheel.blockItems.length; i++) {
    wheel.blockItems[i].el.toggleAttribute('data-active-block', i === blockIndex);
  }
  for (const item of wheel.outerItems) item.el.remove();
  wheel.outerItems = [];
  wheel.fanRings = [];
  if (blockIndex === null) {
    renderWheelSurface(wheel);
    return;
  }

  const isVerse = wheel.mode === 'verse';
  const { specs, fanRings } = computePagedBlockItems(wheel, blockIndex);
  wheel.fanRings = fanRings;
  for (const spec of specs) {
    const el = element('div', String(spec.value), 'wheel-item');
    el.dataset[isVerse ? 'wheelVerse' : 'wheelChapter'] = String(spec.value);
    el.style.left = spec.x + 'px';
    el.style.top = spec.y + 'px';
    el.style.width = wheel.pillSize + 'px';
    el.style.height = wheel.pillSize + 'px';
    chapterWheel.append(el);
    wheel.outerItems.push({ value: spec.value, x: spec.x, y: spec.y, el });
  }
  renderWheelSurface(wheel);
  if (isVerse) syncVerseWheelVisuals(wheel);
}

function openChapterWheel(bookId, pressX, pressY) {
  closeChapterWheel();
  const [, , lastChapter] = books[bookId - 1];
  const shortBook = textareaBookLabels[bookId - 1];
  const layout = buildAdaptiveWheelLayout(lastChapter, pressX, pressY, pickerBubbleScale);
  if (!layout) {
    setPickerStep('chapter');
    return false;
  }

  const hub = element('div', shortBook, 'wheel-hub');
  hub.style.left = layout.cx + 'px';
  hub.style.top = layout.cy + 'px';

  const wheel = {
    mode: 'chapter',
    ...layout,
    bookId,
    shortBook,
    surface: null,
    hub,
    ringItems: [],
    blockItems: [],
    outerItems: [],
    fanRings: [],
    activeBlockIndex: null,
  };

  const fragment = document.createDocumentFragment();

  if (layout.isPaged) {
    const count = layout.blocks.length;
    for (let i = 0; i < count; i++) {
      const block = layout.blocks[i];
      const angle = layout.blockAngles[i];
      const x = layout.cx + layout.innerRadius * Math.cos(angle);
      const y = layout.cy + layout.innerRadius * Math.sin(angle);
      const el = element('div', block.start + '–' + block.end, 'wheel-item wheel-block');
      el.dataset.wheelBlock = String(i);
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      el.style.width = layout.blockWidth + 'px';
      el.style.height = layout.blockHeight + 'px';
      fragment.append(el);
      wheel.blockItems.push({ index: i, block, angle, x, y, el });
    }
  } else {
    let ch = 1;
    for (const ring of layout.rings) {
      for (let i = 0; i < ring.angles.length && ch <= lastChapter; i++, ch++) {
        const angle = ring.angles[i];
        const x = layout.cx + ring.radius * Math.cos(angle);
        const y = layout.cy + ring.radius * Math.sin(angle);
        const el = element('div', String(ch), 'wheel-item');
        el.dataset.wheelChapter = String(ch);
        el.style.left = x + 'px';
        el.style.top = y + 'px';
        el.style.width = layout.pillSize + 'px';
        el.style.height = layout.pillSize + 'px';
        fragment.append(el);
        wheel.ringItems.push({ value: ch, x, y, el });
      }
    }
  }

  const surface = renderWheelSurface(wheel);
  chapterWheel.dataset.mode = 'chapter';
  chapterWheel.replaceChildren(surface, hub, fragment);
  chapterWheel.hidden = false;
  chapterWheel.setAttribute('aria-hidden', 'false');
  pickerState.wheel = wheel;
  return true;
}

function populateVerseWheel(wheel, verseCount) {
  const layout = buildAdaptiveWheelLayout(verseCount, wheel.anchorX, wheel.anchorY, pickerBubbleScale);
  if (!layout) {
    closeChapterWheel();
    return;
  }
  Object.assign(wheel, layout, {
    loading: false,
    surface: null,
    ringItems: [],
    blockItems: [],
    outerItems: [],
    fanRings: [],
    activeBlockIndex: null,
  });

  const hub = element('div', wheel.shortBook + ' ' + wheel.chapter, 'wheel-hub');
  hub.style.left = layout.cx + 'px';
  hub.style.top = layout.cy + 'px';

  const controls = element('div', undefined, 'wheel-controls');

  const rangeBtn = element('button', 'Range');
  rangeBtn.type = 'button';
  rangeBtn.dataset.wheelAction = 'range';
  rangeBtn.setAttribute('aria-pressed', String(pickerState.rangeMode));

  const multiBtn = element('button', '+ Multi');
  multiBtn.type = 'button';
  multiBtn.dataset.wheelAction = 'multi';
  multiBtn.setAttribute('aria-pressed', String(pickerState.wheelMulti));

  const wholeBtn = element('button', 'Whole ch. ' + wheel.chapter);
  wholeBtn.type = 'button';
  wholeBtn.dataset.wheelAction = 'whole';

  const commitBtn = element('button', selectionModeVerb());
  commitBtn.type = 'button';
  commitBtn.dataset.wheelAction = 'commit';
  commitBtn.hidden = true;

  controls.append(rangeBtn, multiBtn, wholeBtn, commitBtn);

  wheel.hub = hub;
  wheel.controls = controls;
  wheel.rangeBtn = rangeBtn;
  wheel.multiBtn = multiBtn;
  wheel.commitBtn = commitBtn;

  const fragment = document.createDocumentFragment();

  if (layout.isPaged) {
    const count = layout.blocks.length;
    for (let i = 0; i < count; i++) {
      const block = layout.blocks[i];
      const angle = layout.blockAngles[i];
      const x = layout.cx + layout.innerRadius * Math.cos(angle);
      const y = layout.cy + layout.innerRadius * Math.sin(angle);
      const el = element('div', block.start + '–' + block.end, 'wheel-item wheel-block');
      el.dataset.wheelBlock = String(i);
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      el.style.width = layout.blockWidth + 'px';
      el.style.height = layout.blockHeight + 'px';
      fragment.append(el);
      wheel.blockItems.push({ index: i, block, angle, x, y, el });
    }
  } else {
    let v = 1;
    for (const ring of layout.rings) {
      for (let i = 0; i < ring.angles.length && v <= verseCount; i++, v++) {
        const angle = ring.angles[i];
        const x = layout.cx + ring.radius * Math.cos(angle);
        const y = layout.cy + ring.radius * Math.sin(angle);
        const el = element('div', String(v), 'wheel-item');
        el.dataset.wheelVerse = String(v);
        el.style.left = x + 'px';
        el.style.top = y + 'px';
        el.style.width = layout.pillSize + 'px';
        el.style.height = layout.pillSize + 'px';
        fragment.append(el);
        wheel.ringItems.push({ value: v, x, y, el });
      }
    }
  }

  const surface = renderWheelSurface(wheel);
  chapterWheel.replaceChildren(surface, hub, controls, fragment);
  if (layout.isPaged) {
    setWheelBlock(wheel, 0);
  }
  placeWheelControls(wheel, controls);
  syncVerseWheelVisuals(wheel);
}

function openVerseWheel(bookId, chapter, upX, upY) {
  closeChapterWheel();
  pickerState.wheelMulti = false;
  const shortBook = textareaBookLabels[bookId - 1];
  const cachedCount = verseCounts?.[bookId - 1]?.[chapter - 1];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const { cx, cy } = clampWheelAnchor(upX, upY, vw, vh);
  const wheel = {
    mode: 'verse',
    bookId,
    shortBook,
    chapter,
    anchorX: upX,
    anchorY: upY,
    loading: !(cachedCount > 0),
    vw,
    vh,
    cx,
    cy,
    pillSize: 24,
    isPaged: false,
    rings: [],
    maxItemRadius: 0,
    maxHitRadius: WHEEL_HUB_RADIUS + 20,
    surface: null,
    hub: null,
    ringItems: [],
    blockItems: [],
    outerItems: [],
    fanRings: [],
    activeBlockIndex: null,
  };

  chapterWheel.dataset.mode = 'verse';
  chapterWheel.hidden = false;
  chapterWheel.setAttribute('aria-hidden', 'false');
  pickerState.wheel = wheel;

  if (cachedCount > 0) {
    populateVerseWheel(wheel, cachedCount);
    return;
  }

  const surface = renderWheelSurface(wheel);
  const hub = element('div', '…', 'wheel-hub');
  hub.style.left = cx + 'px';
  hub.style.top = cy + 'px';
  wheel.hub = hub;
  chapterWheel.replaceChildren(surface, hub);

  resolveVerseCount(bookId, chapter)
    .then((count) => {
      if (pickerState.wheel !== wheel || pickerState.bookId !== bookId || pickerState.chapterStart !== chapter) return;
      populateVerseWheel(wheel, count);
    })
    .catch(() => {
      if (pickerState.wheel === wheel) closeChapterWheel();
    });
}

function setWheelSelectedChapter(wheel, ch) {
  const list = wheel.isPaged ? wheel.outerItems : wheel.ringItems;
  for (const item of list) {
    item.el.toggleAttribute('data-selected', item.value === ch);
  }
  wheel.hub.textContent = ch !== null ? wheel.shortBook + ' ' + ch : wheel.shortBook;
  if (pickerState.chapterStart !== ch || pickerState.chapterEnd !== ch) {
    pickerState.chapterStart = ch;
    pickerState.chapterEnd = ch;
    updatePickerUI();
  }
}

function hitTestWheelItems(items, clientX, clientY, maxDist) {
  let best = null;
  let bestDist = maxDist;
  for (const item of items) {
    const d = Math.hypot(clientX - item.x, clientY - item.y);
    if (d <= bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return best;
}

function updateChapterWheelHover(clientX, clientY, moved) {
  const wheel = pickerState.wheel;
  if (!wheel || wheel.mode !== 'chapter') return;
  if (!moved) {
    setWheelSelectedChapter(wheel, null);
    return;
  }
  const rCenter = Math.hypot(clientX - wheel.cx, clientY - wheel.cy);
  if (rCenter < WHEEL_DEADZONE || rCenter > wheel.maxHitRadius) {
    setWheelSelectedChapter(wheel, null);
    return;
  }

  if (wheel.isPaged) {
    if (rCenter < wheel.splitRadius) {
      const hitBlock = hitTestWheelItems(wheel.blockItems, clientX, clientY, Infinity);
      if (hitBlock) setWheelBlock(wheel, hitBlock.index);
      setWheelSelectedChapter(wheel, null);
      return;
    }
    if (wheel.activeBlockIndex === null) {
      const hitBlock = hitTestWheelItems(wheel.blockItems, clientX, clientY, Infinity);
      if (hitBlock) setWheelBlock(wheel, hitBlock.index);
    }
    const hitCh = hitTestWheelItems(wheel.outerItems, clientX, clientY, wheel.pillSize / 2 + 16);
    if (!hitCh && rCenter < wheel.innerRadius + 24) {
      const hitBlock = hitTestWheelItems(wheel.blockItems, clientX, clientY, 26);
      if (hitBlock) setWheelBlock(wheel, hitBlock.index);
    }
    setWheelSelectedChapter(wheel, hitCh ? hitCh.value : null);
    return;
  }

  const hitCh = hitTestWheelItems(wheel.ringItems, clientX, clientY, wheel.pillSize / 2 + 14);
  setWheelSelectedChapter(wheel, hitCh ? hitCh.value : null);
}

function closePicker({ restoreFocus = false } = {}) {
  cancelTouchPending();
  cancelPickerDrag();
  closeChapterWheel();
  if (!pickerState.open) return;
  pickerState.open = false;
  pickerState.rangeMode = false;
  pickerState.wheelMulti = false;
  passagePicker.hidden = true;
  openPickerBtn.setAttribute('aria-expanded', 'false');
  if (restoreFocus) openPickerBtn.focus();
}

function clearDragTimers(drag) {
  if (!drag) return;
  clearTimeout(drag.touchHoldTimer);
  cancelAnimationFrame(drag.autoScrollRaf);
  drag.touchHoldTimer = null;
  drag.autoScrollRaf = 0;
}

function cancelPickerDrag() {
  const drag = pickerState.drag;
  if (!drag) return;
  clearDragTimers(drag);
  if (pickerState.wheel?.mode === 'chapter') {
    closeChapterWheel();
  }
  pickerBooksGrid.removeAttribute('data-touch-dragging');
  pickerChaptersGrid.removeAttribute('data-touch-dragging');
  pickerVersesGrid.removeAttribute('data-touch-dragging');
  window.removeEventListener('pointermove', onPickerPointerMove);
  window.removeEventListener('pointerup', onPickerPointerUp);
  window.removeEventListener('pointercancel', onPickerPointerCancel);
  pickerState.drag = null;
  if (pickerState.suppressTriggerClick) {
    setTimeout(() => {
      pickerState.suppressTriggerClick = false;
    }, 0);
  }
}

function updateAutoScroll(drag, clientX, clientY) {
  cancelAnimationFrame(drag.autoScrollRaf);
  drag.autoScrollRaf = 0;
  const container = pickerState.step === 'verse'
    ? pickerVersesGrid
    : pickerState.step === 'chapter'
      ? pickerChaptersGrid
      : pickerBooksGrid;
  const rect = container.getBoundingClientRect();
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return;
  if (container.scrollHeight <= container.clientHeight) return;
  let step = 0;
  if (clientY < rect.top + 22) step = -5;
  else if (clientY > rect.bottom - 22) step = 5;
  if (step) {
    const tick = () => {
      if (!pickerState.drag) return;
      container.scrollTop += step;
      drag.autoScrollRaf = requestAnimationFrame(tick);
    };
    drag.autoScrollRaf = requestAnimationFrame(tick);
  }
}

function beginPickerDrag(origin, event, extra = {}) {
  clearDragTimers(pickerState.drag);
  if (pickerState.drag) {
    window.removeEventListener('pointermove', onPickerPointerMove);
    window.removeEventListener('pointerup', onPickerPointerUp);
    window.removeEventListener('pointercancel', onPickerPointerCancel);
  }
  const drag = {
    pointerId: event.pointerId,
    pointerType: event.pointerType || 'mouse',
    origin,
    startX: event.clientX,
    startY: event.clientY,
    moved: false,
    hasEnteredContent: origin !== 'trigger',
    touchHoldTimer: null,
    autoScrollRaf: 0,
    ...extra,
  };
  pickerState.drag = drag;
  window.addEventListener('pointermove', onPickerPointerMove);
  window.addEventListener('pointerup', onPickerPointerUp);
  window.addEventListener('pointercancel', onPickerPointerCancel);
  return drag;
}

function hitTestGridTile(grid, selector, clientX, clientY, maxGap = 6) {
  const direct = document.elementFromPoint(clientX, clientY)?.closest(selector);
  if (direct) return direct;
  const gridRect = grid.getBoundingClientRect();
  if (clientX < gridRect.left || clientX > gridRect.right || clientY < gridRect.top || clientY > gridRect.bottom) {
    return null;
  }
  let best = null;
  let bestDist = maxGap;
  for (const tile of grid.querySelectorAll(selector)) {
    const r = tile.getBoundingClientRect();
    const dx = Math.max(r.left - clientX, 0, clientX - r.right);
    const dy = Math.max(r.top - clientY, 0, clientY - r.bottom);
    const dist = Math.hypot(dx, dy);
    if (dist <= bestDist) {
      bestDist = dist;
      best = tile;
    }
  }
  return best;
}

function onPickerPointerMove(event) {
  const drag = pickerState.drag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
  if (dist > 8) {
    drag.moved = true;
    clearTimeout(drag.touchHoldTimer);
  }

  if (drag.origin === 'book') {
    updateChapterWheelHover(event.clientX, event.clientY, drag.moved);
    return;
  }

  if (drag.origin === 'wheel-verse' || drag.origin === 'wheel-verse-block') {
    const wheel = pickerState.wheel;
    if (!wheel || wheel.mode !== 'verse' || wheel.loading) return;
    const rCenter = Math.hypot(event.clientX - wheel.cx, event.clientY - wheel.cy);
    if (wheel.isPaged && rCenter >= WHEEL_DEADZONE && rCenter < wheel.splitRadius) {
      const hitBlock = hitTestWheelItems(wheel.blockItems, event.clientX, event.clientY, Infinity);
      if (hitBlock) setWheelBlock(wheel, hitBlock.index);
      return;
    }
    if (rCenter >= WHEEL_DEADZONE && rCenter <= wheel.maxHitRadius) {
      const list = wheel.isPaged ? wheel.outerItems : wheel.ringItems;
      const hitVerse = hitTestWheelItems(list, event.clientX, event.clientY, wheel.pillSize / 2 + 16);
      if (hitVerse) {
        if (drag.origin === 'wheel-verse-block') {
          drag.origin = 'wheel-verse';
          drag.rangeSecondTap = pickerState.rangeMode && pickerState.verseAnchorLocked && pickerState.verseStart !== null;
          drag.multiActive = pickerState.wheelMulti || event.shiftKey || event.metaKey || event.ctrlKey;
          if (!drag.rangeSecondTap) {
            if (!drag.multiActive) pickerState.verseSpans = [];
            pickerState.verseAnchorLocked = true;
            pickerState.verseStart = hitVerse.value;
          }
        }
        if (pickerState.verseStart === null) pickerState.verseStart = hitVerse.value;
        pickerState.verseEnd = hitVerse.value;
        syncVerseWheelVisuals(wheel);
      } else if (wheel.isPaged && drag.origin === 'wheel-verse-block' && rCenter < wheel.innerRadius + 24) {
        const hitBlock = hitTestWheelItems(wheel.blockItems, event.clientX, event.clientY, 26);
        if (hitBlock) setWheelBlock(wheel, hitBlock.index);
      }
    }
    return;
  }

  if (drag.pointerType !== 'touch' || pickerState.rangeMode || pickerVersesGrid.hasAttribute('data-touch-dragging')) {
    updateAutoScroll(drag, event.clientX, event.clientY);
  }

  const target = document.elementFromPoint(event.clientX, event.clientY);
  const bookTile = target?.closest('button[data-picker-book]');
  const chapterTile = drag.origin === 'chapter'
    ? hitTestGridTile(pickerChaptersGrid, 'button[data-picker-chapter]', event.clientX, event.clientY)
    : target?.closest('button[data-picker-chapter]');
  const verseTile = drag.origin === 'verse'
    ? hitTestGridTile(pickerVersesGrid, 'button[data-picker-verse]', event.clientX, event.clientY)
    : target?.closest('button[data-picker-verse]');

  if (drag.origin === 'trigger' && bookTile) {
    drag.hasEnteredContent = true;
    const bookId = Number(bookTile.dataset.pickerBook);
    selectBook(bookId);
    if (!openChapterWheel(bookId, event.clientX, event.clientY)) return;
    drag.origin = 'book';
    drag.bookId = bookId;
    drag.startX = event.clientX;
    drag.startY = event.clientY;
    drag.moved = false;
    updatePickerUI();
  } else if (drag.origin === 'chapter' && chapterTile) {
    drag.hasEnteredContent = true;
    const ch = Number(chapterTile.dataset.pickerChapter);
    selectChapterRange(drag.chapterAnchor, ch);
  } else if (drag.origin === 'verse' && verseTile) {
    drag.hasEnteredContent = true;
    const v = Number(verseTile.dataset.pickerVerse);
    if (pickerState.verseStart === null) pickerState.verseStart = v;
    pickerState.verseEnd = v;
    updatePickerUI();
  }
}

function onPickerPointerUp(event) {
  const drag = pickerState.drag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const { origin, wasOpen, hasEnteredContent, chapterAnchor } = drag;
  const chosenChapter = origin === 'book' ? pickerState.chapterStart : null;
  const chosenBookId = drag.bookId ?? pickerState.bookId;
  cancelPickerDrag();

  if (origin === 'trigger') {
    if (!hasEnteredContent && wasOpen) closePicker();
    else updatePickerUI();
    return;
  }

  if (origin === 'book') {
    if (chosenChapter !== null) {
      selectChapterRange(chosenChapter, chosenChapter);
      setPickerStep('verse');
      openVerseWheel(chosenBookId, chosenChapter, event.clientX, event.clientY);
    } else {
      resetToBooks();
    }
    return;
  }

  if (origin === 'chapter') {
    if (pickerState.chapterStart !== null && pickerState.chapterEnd !== chapterAnchor) {
      applySelectionAndRun(formatPickerReference({ short: true }));
    } else if (pickerState.chapterStart !== null) {
      setPickerStep('verse');
      openVerseWheel(pickerState.bookId, pickerState.chapterStart, event.clientX, event.clientY);
    } else {
      updatePickerUI();
    }
    return;
  }

  if (origin === 'wheel-verse-block') {
    syncVerseWheelVisuals(pickerState.wheel);
    return;
  }

  if (origin === 'wheel-verse') {
    if (pickerState.verseStart !== null && pickerState.verseEnd !== null) {
      const span = { start: pickerState.verseStart, end: pickerState.verseEnd };
      const multiActive = pickerState.wheelMulti || drag.multiActive || event.shiftKey || event.metaKey || event.ctrlKey;
      if (pickerState.rangeMode && !drag.rangeSecondTap && span.start === span.end) {
        pickerState.verseAnchorLocked = true;
        syncVerseWheelVisuals(pickerState.wheel);
      } else if (multiActive) {
        pickerState.verseSpans = mergeVerseSpans([...pickerState.verseSpans, span]);
        pickerState.verseStart = null;
        pickerState.verseEnd = null;
        pickerState.verseAnchorLocked = false;
        syncVerseWheelVisuals(pickerState.wheel);
      } else {
        applySelectionAndRun(formatPickerReference({ short: true }));
      }
    } else {
      syncVerseWheelVisuals(pickerState.wheel);
    }
    return;
  }

  if (origin === 'verse' && pickerState.verseStart !== null && pickerState.verseEnd !== null) {
    const span = { start: pickerState.verseStart, end: pickerState.verseEnd };
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      pickerState.verseSpans = mergeVerseSpans([...pickerState.verseSpans, span]);
      pickerState.verseStart = null;
      pickerState.verseEnd = null;
      pickerState.verseAnchorLocked = false;
      updatePickerUI();
    } else if (pickerState.rangeMode && !drag.rangeSecondTap && span.start === span.end) {
      pickerState.verseAnchorLocked = true;
      updatePickerUI();
    } else {
      applySelectionAndRun(formatPickerReference({ short: true }));
    }
  }
}

function onPickerPointerCancel(event) {
  const drag = pickerState.drag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const { origin } = drag;
  cancelPickerDrag();
  if (origin === 'book') {
    resetToBooks();
    return;
  }
  if (pickerState.verseStart !== null && !pickerState.verseSpans.length) {
    pickerState.verseStart = null;
    pickerState.verseEnd = null;
    pickerState.verseAnchorLocked = false;
  }
  if (origin === 'wheel-verse' || origin === 'wheel-verse-block') {
    syncVerseWheelVisuals(pickerState.wheel);
  } else {
    updatePickerUI();
  }
}

function cancelTouchPending() {
  const pending = pickerState.touchPending;
  if (!pending) return;
  clearTimeout(pending.timer);
  window.removeEventListener('pointermove', onTouchPendingMove);
  window.removeEventListener('pointerup', onTouchPendingUp);
  window.removeEventListener('pointercancel', onTouchPendingCancel);
  pickerState.touchPending = null;
}

function onTouchPendingMove(event) {
  const pending = pickerState.touchPending;
  if (!pending || event.pointerId !== pending.pointerId) return;
  if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) > 8) {
    cancelTouchPending();
  }
}

function onTouchPendingUp(event) {
  const pending = pickerState.touchPending;
  if (!pending || event.pointerId !== pending.pointerId) return;
  const { col, value } = pending;
  cancelTouchPending();

  if (col === 'book') {
    selectBook(value);
    setPickerStep('chapter');
  } else if (col === 'chapter') {
    selectChapterRange(value, value);
    setPickerStep('verse');
    openVerseWheel(pickerState.bookId, value, event.clientX, event.clientY);
  } else if (col === 'verse') {
    if (pickerState.rangeMode) {
      if (!pickerState.verseAnchorLocked || pickerState.verseStart === null) {
        pickerState.verseSpans = [];
        pickerState.verseAnchorLocked = true;
        pickerState.verseStart = value;
        pickerState.verseEnd = value;
        updatePickerUI();
      } else {
        pickerState.verseEnd = value;
        applySelectionAndRun(formatPickerReference({ short: true }));
      }
    } else {
      pickerState.verseSpans = [];
      pickerState.verseAnchorLocked = false;
      pickerState.verseStart = value;
      pickerState.verseEnd = value;
      applySelectionAndRun(formatPickerReference({ short: true }));
    }
  }
}

function onTouchPendingCancel(event) {
  const pending = pickerState.touchPending;
  if (!pending || event.pointerId !== pending.pointerId) return;
  cancelTouchPending();
}

function initPicker() {
  buildBookTiles();

  chapterWheel.addEventListener('pointerdown', (event) => {
    const wheel = pickerState.wheel;
    if (!wheel) return;
    if (wheel.mode === 'chapter') {
      if (!pickerState.drag) {
        closeChapterWheel();
        resetToBooks();
      }
      return;
    }
    if (busy || wheel.mode !== 'verse') return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.target.closest('.wheel-controls')) return;

    event.preventDefault();

    if (event.target.closest('.wheel-hub')) {
      if (currentVerseSpans().length) {
        applySelectionAndRun(formatPickerReference({ short: true }));
      }
      return;
    }

    if (wheel.loading) {
      const rCenter = Math.hypot(event.clientX - wheel.cx, event.clientY - wheel.cy);
      if (rCenter > wheel.maxHitRadius) {
        closeChapterWheel();
        updatePickerUI();
      }
      return;
    }

    const blockEl = event.target.closest('[data-wheel-block]');
    if (blockEl && wheel.isPaged) {
      setWheelBlock(wheel, Number(blockEl.dataset.wheelBlock));
      beginPickerDrag('wheel-verse-block', event);
      return;
    }

    const verseEl = event.target.closest('[data-wheel-verse]');
    let v = verseEl ? Number(verseEl.dataset.wheelVerse) : null;
    if (v === null) {
      const rCenter = Math.hypot(event.clientX - wheel.cx, event.clientY - wheel.cy);
      if (rCenter >= WHEEL_DEADZONE && rCenter <= wheel.maxHitRadius) {
        const list = wheel.isPaged ? wheel.outerItems : wheel.ringItems;
        const hitVerse = hitTestWheelItems(list, event.clientX, event.clientY, wheel.pillSize / 2 + 16);
        if (hitVerse) v = hitVerse.value;
      }
      if (v === null) {
        const sRect = wheel.surface?.getBoundingClientRect();
        const inSurface = sRect &&
          event.clientX >= sRect.left && event.clientX <= sRect.right &&
          event.clientY >= sRect.top && event.clientY <= sRect.bottom;
        if (rCenter > wheel.maxHitRadius || !inSurface) {
          closeChapterWheel();
          updatePickerUI();
        }
        return;
      }
    }

    const rangeSecondTap = pickerState.rangeMode && pickerState.verseAnchorLocked && pickerState.verseStart !== null;
    if (rangeSecondTap) {
      pickerState.verseEnd = v;
      syncVerseWheelVisuals(wheel);
      beginPickerDrag('wheel-verse', event, { rangeSecondTap: true });
      return;
    }

    const multiActive = pickerState.wheelMulti || event.shiftKey || event.metaKey || event.ctrlKey;
    if (!multiActive) {
      pickerState.verseSpans = [];
    }
    pickerState.verseAnchorLocked = true;
    pickerState.verseStart = v;
    pickerState.verseEnd = v;
    syncVerseWheelVisuals(wheel);
    beginPickerDrag('wheel-verse', event, { rangeSecondTap: false, multiActive });
  });

  window.addEventListener('touchmove', (event) => {
    if (pickerState.drag || pickerState.wheel) {
      event.preventDefault();
    }
  }, { passive: false });

  chapterWheel.addEventListener('click', (event) => {
    const wheel = pickerState.wheel;
    if (busy || !wheel || wheel.mode !== 'verse') return;
    const actionBtn = event.target.closest('button[data-wheel-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.wheelAction;
    if (action === 'range') {
      pickerState.rangeMode = !pickerState.rangeMode;
      if (!pickerState.rangeMode && pickerState.verseStart !== null && !pickerState.verseSpans.length) {
        pickerState.verseStart = null;
        pickerState.verseEnd = null;
        pickerState.verseAnchorLocked = false;
      }
      syncVerseWheelVisuals(wheel);
    } else if (action === 'multi') {
      pickerState.wheelMulti = !pickerState.wheelMulti;
      syncVerseWheelVisuals(wheel);
    } else if (action === 'whole') {
      applySelectionAndRun(wheel.shortBook + ' ' + wheel.chapter);
    } else if (action === 'commit') {
      const reference = formatPickerReference({ short: true });
      if (reference) applySelectionAndRun(reference);
    }
  });

  openPickerBtn.addEventListener('pointerdown', (event) => {
    if (busy || event.pointerType === 'touch' || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    pickerState.suppressTriggerClick = true;
    const wasOpen = pickerState.open;
    if (!wasOpen) openPicker();
    beginPickerDrag('trigger', event, { wasOpen });
  });

  openPickerBtn.addEventListener('click', () => {
    if (pickerState.suppressTriggerClick) {
      pickerState.suppressTriggerClick = false;
      return;
    }
    if (pickerState.open) {
      closePicker();
    } else {
      openPicker();
    }
  });

  for (const tab of pickerStepButtons) {
    tab.addEventListener('click', () => {
      if (!tab.disabled) setPickerStep(tab.dataset.pickerStep);
    });
  }

  pickerRangeModeBtn.addEventListener('click', () => {
    pickerState.rangeMode = !pickerState.rangeMode;
    if (!pickerState.rangeMode && pickerState.verseStart !== null && !pickerState.verseSpans.length) {
      pickerState.verseStart = null;
      pickerState.verseEnd = null;
      pickerState.verseAnchorLocked = false;
    }
    updatePickerUI();
  });

  passagePicker.addEventListener('pointerdown', (event) => {
    if (busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const bookTile = event.target.closest('button[data-picker-book]');
    const chapterTile = event.target.closest('button[data-picker-chapter]');
    const verseTile = event.target.closest('button[data-picker-verse]');
    if (!bookTile && !chapterTile && !verseTile) return;

    if (event.pointerType === 'touch' && !bookTile) {
      const readyChapter = Boolean(chapterTile && pickerChaptersGrid.hasAttribute('data-touch-drag-ready'));
      const readyVerse = Boolean(verseTile && pickerVersesGrid.hasAttribute('data-touch-drag-ready'));
      if (!readyChapter && !readyVerse) {
        cancelTouchPending();
        const col = chapterTile ? 'chapter' : 'verse';
        const value = Number((chapterTile || verseTile).dataset[
          col === 'chapter' ? 'pickerChapter' : 'pickerVerse'
        ]);
        const pending = {
          pointerId: event.pointerId,
          col,
          value,
          startX: event.clientX,
          startY: event.clientY,
          timer: null,
        };
        pending.timer = setTimeout(() => {
          if (pickerState.touchPending !== pending) return;
          cancelTouchPending();
          if (col === 'chapter') {
            selectChapterRange(value, value);
            pickerChaptersGrid.setAttribute('data-touch-dragging', '');
            beginPickerDrag('chapter', event, { chapterAnchor: value });
          } else {
            pickerState.verseSpans = [];
            pickerState.verseAnchorLocked = true;
            pickerState.verseStart = value;
            pickerState.verseEnd = value;
            updatePickerUI();
            pickerVersesGrid.setAttribute('data-touch-dragging', '');
            beginPickerDrag('verse', event);
          }
        }, 200);
        pickerState.touchPending = pending;
        window.addEventListener('pointermove', onTouchPendingMove);
        window.addEventListener('pointerup', onTouchPendingUp);
        window.addEventListener('pointercancel', onTouchPendingCancel);
        return;
      }
    }

    event.preventDefault();

    if (bookTile) {
      const bookId = Number(bookTile.dataset.pickerBook);
      selectBook(bookId);
      if (!openChapterWheel(bookId, event.clientX, event.clientY)) return;
      if (event.pointerType === 'touch') pickerBooksGrid.setAttribute('data-touch-dragging', '');
      beginPickerDrag('book', event, { bookId });
    } else if (chapterTile) {
      const ch = Number(chapterTile.dataset.pickerChapter);
      selectChapterRange(ch, ch);
      beginPickerDrag('chapter', event, { chapterAnchor: ch });
    } else if (verseTile) {
      const v = Number(verseTile.dataset.pickerVerse);
      const rangeSecondTap = pickerState.rangeMode && pickerState.verseAnchorLocked && pickerState.verseStart !== null;
      if (rangeSecondTap) {
        pickerState.verseEnd = v;
        updatePickerUI();
        beginPickerDrag('verse', event, { rangeSecondTap: true });
        return;
      }
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey) {
        pickerState.verseSpans = [];
      }
      pickerState.verseAnchorLocked = true;
      pickerState.verseStart = v;
      pickerState.verseEnd = v;
      updatePickerUI();
      beginPickerDrag('verse', event, { rangeSecondTap: false });
    }
  });

  passagePicker.addEventListener('click', (event) => {
    if (busy || event.detail !== 0) return;
    const bookTile = event.target.closest('button[data-picker-book]');
    const chapterTile = event.target.closest('button[data-picker-chapter]');
    const verseTile = event.target.closest('button[data-picker-verse]');
    if (bookTile) {
      selectBook(Number(bookTile.dataset.pickerBook));
      setPickerStep('chapter');
    } else if (chapterTile) {
      const ch = Number(chapterTile.dataset.pickerChapter);
      selectChapterRange(ch, ch);
      setPickerStep('verse');
    } else if (verseTile) {
      pickerState.verseSpans = [];
      pickerState.verseStart = Number(verseTile.dataset.pickerVerse);
      pickerState.verseEnd = pickerState.verseStart;
      applySelectionAndRun(formatPickerReference({ short: true }));
    }
  });

  passagePicker.addEventListener('dblclick', (event) => {
    const chapterTile = event.target.closest('button[data-picker-chapter]');
    if (!chapterTile || !pickerState.bookId) return;
    const ch = Number(chapterTile.dataset.pickerChapter);
    applySelectionAndRun(textareaBookLabels[pickerState.bookId - 1] + ' ' + ch);
  });

  pickerWholeChapterBtn.addEventListener('click', () => {
    if (!pickerState.bookId || pickerState.chapterStart === null) return;
    applySelectionAndRun(textareaBookLabels[pickerState.bookId - 1] + ' ' + pickerState.chapterStart);
  });

  pickerCommitBtn.addEventListener('click', () => {
    const reference = formatPickerReference({ short: true });
    if (reference) applySelectionAndRun(reference);
  });

  pickerCloseBtn.addEventListener('click', () => closePicker({ restoreFocus: true }));

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && pickerState.open) {
      event.preventDefault();
      if (pickerState.wheel?.mode === 'verse') {
        closeChapterWheel();
        updatePickerUI();
        return;
      }
      closePicker({ restoreFocus: true });
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (!pickerState.open || pickerState.drag || pickerState.touchPending) return;
    if (passagePicker.contains(event.target) || chapterWheel.contains(event.target) ||
        openPickerBtn.contains(event.target) || clearReferencesBtn.contains(event.target)) return;
    closePicker();
  });

  window.addEventListener('resize', () => {
    if (pickerState.open) updatePickerUI();
  });

  form.addEventListener('submit', () => closePicker());
  document.querySelector('#open-settings').addEventListener('click', () => closePicker());
  document.querySelector('#open-history').addEventListener('click', () => closePicker());
  document.querySelector('#open-session-notes').addEventListener('click', () => closePicker());
}

export { pickerState, updatePickerUI, syncVerseWheelVisuals, closePicker, initPicker };
