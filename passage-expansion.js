// Expanding a verse-range lookup by a few verses at a time, within each chapter.
export const expansionStep = 5;

// Formats spans the way parseReference labels them: "16-18, 20, 4:2-5". "16ff" runs to the end of the chapter.
export function formatSpans(spans, chapter = spans[0].startChapter) {
  return spans.map((span) => {
    const { startChapter, start, endChapter, end } = span;
    const label = (startChapter === chapter ? '' : startChapter + ':') + start +
      (end === null ? 'ff' : endChapter !== startChapter ? '-' + endChapter + ':' + end : end !== start ? '-' + end : '');
    chapter = endChapter;
    return label;
  }).join(', ');
}

const comesBefore = (a, b) => a.startChapter - b.startChapter || a.start - b.start;

// Sorts spans and joins spans that overlap or touch, so no verse is listed twice.
export function expansionBlocks(spans) {
  const blocks = [];
  for (const span of [...spans].sort(comesBefore)) {
    const previous = blocks.at(-1);
    if (previous && (previous.endChapter > span.startChapter ||
        (previous.endChapter === span.startChapter && span.start <= previous.end + 1))) {
      if (span.endChapter > previous.endChapter ||
          (span.endChapter === previous.endChapter && span.end > previous.end)) {
        previous.endChapter = span.endChapter;
        previous.end = span.end;
      }
    } else {
      blocks.push({ startChapter: span.startChapter, start: span.start, endChapter: span.endChapter, end: span.end });
    }
  }
  return blocks;
}

function replaceBlocks(blocks, index, count, ...replacements) {
  const next = blocks.map((block) => ({ ...block }));
  next.splice(index, count, ...replacements);
  return next;
}

// Lists the controls for a lookup's verse ranges. Returns [] for whole-chapter lookups.
// Each control carries the spans the passage has after it is used.
export function expansionControls(spans, lastVerse) {
  if (!spans.length || spans.some((span) => span.end === null)) return [];
  const blocks = expansionBlocks(spans);
  const controls = [];
  const earlier = (index) => {
    const block = blocks[index];
    if (block.start === 1) return;
    const from = Math.max(1, block.start - expansionStep);
    controls.push({
      kind: 'earlier', chapter: block.startChapter, from, to: block.start - 1,
      spans: replaceBlocks(blocks, index, 1, { ...block, start: from }),
    });
  };
  const later = (index) => {
    const block = blocks[index];
    const last = lastVerse(block.endChapter);
    if (!(block.end < last)) return;
    const to = Math.min(last, block.end + expansionStep);
    controls.push({
      kind: 'later', chapter: block.endChapter, from: block.end + 1, to,
      spans: replaceBlocks(blocks, index, 1, { ...block, end: to }),
    });
  };

  earlier(0);
  for (let index = 0; index + 1 < blocks.length; index++) {
    const current = blocks[index];
    const next = blocks[index + 1];
    const gap = next.start - current.end - 1;
    if (current.endChapter === next.startChapter && gap <= expansionStep) {
      controls.push({
        kind: 'fill', chapter: current.endChapter, from: current.end + 1, to: next.start - 1,
        spans: replaceBlocks(blocks, index, 2, { ...current, endChapter: next.endChapter, end: next.end }),
      });
    } else {
      later(index);
      earlier(index + 1);
    }
  }
  later(blocks.length - 1);
  return controls;
}
