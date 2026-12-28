const notesPath = '/api/session-notes';
const keyName = 'scripture-reader-notes-key';
const activeName = 'scripture-reader-active-notes';
const splitWidthName = 'scripture-reader-split-width';
const dateFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
});

function remember(name, value) {
  try {
    if (value) sessionStorage.setItem(name, value);
    else sessionStorage.removeItem(name);
  } catch {
    // The current tab can still use the server if browser storage is unavailable.
  }
}

function recall(name) {
  try {
    return sessionStorage.getItem(name) ?? '';
  } catch {
    return '';
  }
}

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, className) {
  const node = make('button', text, className);
  node.type = 'button';
  return node;
}

function overlaps(left, right) {
  if (left.bookId !== right.bookId) return false;
  return left.spans.some((a) => right.spans.some((b) =>
    a.startChapter * 1000 + a.start <= b.endChapter * 1000 + (b.end ?? 999) &&
    b.startChapter * 1000 + b.start <= a.endChapter * 1000 + (a.end ?? 999)));
}

export function captureButton(reference, verse = false) {
  const node = button(verse ? '+' : 'Add passage to session', 'notes-capture ' +
    (verse ? 'notes-capture-verse' : 'notes-capture-passage'));
  node.dataset.notesCapture = reference;
  node.title = 'Add ' + reference + ' to session';
  node.setAttribute('aria-label', node.title);
  return node;
}

function initReaderSplit(workspace, onLayoutChange) {
  const reader = document.getElementById('scripture-reader-pane');
  const divider = document.getElementById('reader-split');
  const grip = document.getElementById('reader-split-grip');
  const controls = [
    { pane: 'reader', label: 'Scripture', arrow: '‹', restoreArrow: '›', button: document.getElementById('collapse-reader-pane') },
    { pane: 'notes', label: 'Session Notes', arrow: '›', restoreArrow: '‹', button: document.getElementById('collapse-notes-pane') },
  ];
  const widthProperty = '--reader-pane-width';
  let collapsed = '';
  let drag;

  try {
    const ratio = Number(localStorage.getItem(splitWidthName));
    if (ratio > 0 && ratio < 1) workspace.style.setProperty(widthProperty, ratio * 100 + '%');
  } catch {
    // Resizing still works when browser preferences cannot be stored.
  }

  const isCollapsed = (pane) => collapsed === pane && divider.offsetWidth > 0;

  function syncGrip() {
    const available = workspace.clientWidth - divider.offsetWidth;
    if (!divider.offsetWidth || available <= 0) return;
    const percent = Math.round(reader.offsetWidth / available * 100);
    grip.setAttribute('aria-valuenow', String(percent));
    grip.setAttribute('aria-valuetext', collapsed === 'reader' ? 'Scripture collapsed'
      : collapsed === 'notes' ? 'Session Notes collapsed' : 'Scripture width ' + percent + '%');
  }

  function setCollapsed(pane) {
    if (collapsed === pane) return;
    collapsed = pane;
    if (pane) workspace.dataset.collapsedPane = pane;
    else delete workspace.dataset.collapsedPane;
    for (const control of controls) {
      const hidden = pane === control.pane;
      const label = (hidden ? 'Expand ' : 'Collapse ') + control.label;
      control.button.textContent = hidden ? control.restoreArrow : control.arrow;
      control.button.title = label;
      control.button.setAttribute('aria-label', label);
      control.button.setAttribute('aria-expanded', String(!hidden));
    }
    syncGrip();
    onLayoutChange();
  }

  function setWidth(width) {
    workspace.style.setProperty(widthProperty, width / workspace.clientWidth * 100 + '%');
    syncGrip();
  }

  function rememberWidth() {
    const ratio = reader.offsetWidth / workspace.clientWidth;
    if (ratio <= 0 || ratio >= 1 || !divider.offsetWidth) return;
    setWidth(reader.offsetWidth);
    try {
      localStorage.setItem(splitWidthName, String(ratio));
    } catch {
      // Keep the chosen width for the current page.
    }
  }

  for (const control of controls) {
    control.button.title = control.button.getAttribute('aria-label');
    control.button.addEventListener('click', () => setCollapsed(collapsed === control.pane ? '' : control.pane));
  }
  grip.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight': {
        const direction = event.key === 'ArrowLeft' ? -1 : 1;
        if (collapsed) {
          if (collapsed === (direction === 1 ? 'reader' : 'notes')) setCollapsed('');
        } else {
          const step = event.shiftKey ? 96 : 24;
          setWidth(reader.offsetWidth + direction * step);
          rememberWidth();
        }
        break;
      }
      case 'Home': setCollapsed('reader'); break;
      case 'End': setCollapsed('notes'); break;
      case 'Enter': setCollapsed(collapsed ? '' : 'reader'); break;
      default: return;
    }
    event.preventDefault();
  });

  grip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || drag) return;
    grip.focus({ preventScroll: true });
    grip.setPointerCapture(event.pointerId);
    drag = {
      id: event.pointerId,
      x: event.clientX,
      startWidth: reader.offsetWidth,
      previousWidth: workspace.style.getPropertyValue(widthProperty),
      previousPane: collapsed,
    };
    workspace.setAttribute('data-split-dragging', '');
    event.preventDefault();
  });
  grip.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const delta = event.clientX - drag.x;
    if (drag.width === undefined && Math.abs(delta) < 4) return;
    drag.width = drag.startWidth + delta;
    setCollapsed('');
    setWidth(drag.width);
  });

  function finishDrag(event, canceled) {
    if (drag?.id !== event.pointerId) return;
    const { width, previousWidth, previousPane } = drag;
    drag = undefined;
    workspace.removeAttribute('data-split-dragging');
    if (width === undefined) return;
    const edge = 48;
    const available = workspace.clientWidth - divider.offsetWidth;
    const pane = width < edge ? 'reader' : width > available - edge ? 'notes' : '';
    if (canceled || pane) {
      workspace.style.setProperty(widthProperty, previousWidth);
      setCollapsed(canceled ? previousPane : pane);
      syncGrip();
    } else {
      rememberWidth();
    }
  }
  grip.addEventListener('pointerup', (event) => finishDrag(event, false));
  grip.addEventListener('pointercancel', (event) => finishDrag(event, true));
  grip.addEventListener('lostpointercapture', (event) => finishDrag(event, true));
  const observeSize = new ResizeObserver(() => {
    syncGrip();
    onLayoutChange();
  });
  observeSize.observe(workspace);
  observeSize.observe(divider);

  return {
    isCollapsed,
    reveal(pane) {
      if (isCollapsed(pane)) setCollapsed('');
    },
  };
}

export function initSessionNotes({ results, parseReference, splitReferences, openPassage }) {
  const find = (id) => document.getElementById(id);
  const workspace = find('reader-workspace');
  const panel = find('session-notes');
  const toggle = find('open-session-notes');
  const miniToggle = find('open-session-notes-mini');
  const toggles = [toggle, miniToggle];
  const status = find('notes-status');
  const unlock = find('notes-unlock');
  const archive = find('notes-archive');
  const sessionForm = find('notes-session-form');
  const sessionView = find('notes-session');
  const entryForm = find('notes-entry-form');
  const fields = entryForm.elements;
  const entryList = find('notes-entries');
  const saveStatus = find('notes-save-status');
  const query = find('notes-query');
  const filter = find('notes-filter-type');
  const from = find('notes-from');
  const through = find('notes-through');
  const split = initReaderSplit(workspace, syncNotesToggle);
  const types = new Map(Array.from(sessionForm.elements.type.options, (option) => [option.value, option.text]));
  for (const [value, text] of types) filter.add(new Option(text, value));

  let key = recall(keyName);
  let activeId = recall(activeName);
  let sessions = [];
  let loaded = false;
  let view;
  let working = false;
  let sessionEdit;
  let draft;
  let saveTimer;
  let entryRequest;
  let deletingEntryId;

  const current = () => sessions.find((session) => session.id === activeId);
  const label = (session) => session.title || types.get(session.type);
  const sessionDate = (session) => dateFormatter.format(new Date(session.date));

  async function request(suffix = '', body, method = body ? 'PUT' : 'GET') {
    const response = await fetch(notesPath + suffix, {
      method,
      headers: { Authorization: 'Bearer ' + key, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    }).catch(() => {
      throw new Error(navigator.onLine === false
        ? 'You’re offline. Session Notes needs a connection.' : 'Could not reach the notes server. Try again.');
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(data.error || 'Could not access session notes. Try again.'), { status: response.status });
    }
    return data;
  }

  function setStatus(node, message = '', isError = false) {
    node.textContent = message;
    node.toggleAttribute('data-error', isError);
  }

  function show(next) {
    view = next;
    for (const region of [unlock, archive, sessionForm, sessionView]) region.hidden = region !== next;
    setStatus(status);
    syncReader();
  }

  function syncReader() {
    const session = current();
    results.toggleAttribute('data-notes-active', Boolean(session && view !== sessionForm));
    find('notes-active-indicator').hidden = !session;
    find('notes-active-strip').hidden = !session;
    find('notes-active-label').textContent = session ? 'Capturing in ' + label(session) + ' · ' + sessionDate(session) : '';
    find('notes-end-session').disabled = view === sessionForm;
    for (const button of toggles) {
      button.setAttribute('aria-label', session ? 'Session Notes. Active session: ' + label(session) : 'Session Notes');
    }
    const highlights = session?.entries.filter((entry) => entry.highlight).flatMap((entry) => entry.references) ?? [];
    const rows = results.querySelectorAll(highlights.length ? '[data-interlinear-ref]' : '[data-session-highlight]');
    for (const row of rows) {
      const [bookId, chapter, verse] = row.dataset.interlinearRef.split(':').map(Number);
      const reference = { bookId, spans: [{ startChapter: chapter, start: verse, endChapter: chapter, end: verse }] };
      row.toggleAttribute('data-session-highlight', highlights.some((saved) => overlaps(reference, saved)));
    }
  }

  function syncNotesToggle() {
    const open = !panel.hidden && !split.isCollapsed('notes');
    for (const button of toggles) button.setAttribute('aria-expanded', String(open));
  }

  function setOpen(open) {
    panel.hidden = !open;
    workspace.toggleAttribute('data-notes-open', open);
    if (open) {
      split.reveal('notes');
      find('session-notes-heading').focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'nearest' });
    }
    syncNotesToggle();
  }

  async function work(action) {
    if (working) return;
    working = true;
    try {
      await action();
    } catch (error) {
      setStatus(status, error.message, true);
    } finally {
      working = false;
    }
  }

  function renderArchive() {
    const search = query.value.trim().toLowerCase();
    let scripture;
    // A name alone, such as "John" or "James", is more likely a teacher or a word than a chapter.
    if (/\d/.test(search)) {
      try {
        scripture = parseReference(search);
      } catch {
        // The query can also be a name or a phrase.
      }
    }
    const list = find('notes-session-list');
    list.replaceChildren();
    for (const session of sessions) {
      if ((filter.value && session.type !== filter.value) || (from.value && session.date < from.value) ||
          (through.value && session.date > through.value)) continue;
      const details = [session.title, types.get(session.type), session.teacher, ...session.entries.flatMap((entry) =>
        [entry.text, ...entry.references.map((ref) => ref.label)])];
      if (search && !details.some((value) => value.toLowerCase().includes(search)) &&
          !(scripture && session.entries.some((entry) => entry.references.some((ref) => overlaps(scripture, ref))))) continue;
      const card = button(undefined, 'notes-session-card');
      card.dataset.notesSession = session.id;
      if (session.id === activeId) card.setAttribute('aria-current', 'true');
      card.append(make('small', sessionDate(session) + (session.title ? ' · ' + types.get(session.type) : ''), 'muted'),
        make('strong', label(session)),
        make('small', [session.teacher, session.entries.length + (session.entries.length === 1 ? ' entry' : ' entries')]
          .filter(Boolean).join(' · '), 'muted'));
      const item = make('li');
      item.append(card);
      list.append(item);
    }
    const empty = find('notes-archive-empty');
    empty.hidden = Boolean(list.children.length);
    empty.textContent = sessions.length ? 'No sessions match these filters.' : 'Start a session to save your first notes.';
  }

  function renderSession() {
    const session = current();
    find('notes-session-title').textContent = label(session);
    find('notes-session-meta').textContent = sessionDate(session) + (session.title ? ' · ' + types.get(session.type) : '');
    const teacher = find('notes-session-teacher');
    teacher.textContent = session.teacher;
    teacher.hidden = !session.teacher;
    entryList.replaceChildren();
    for (const [index, entry] of session.entries.entries()) {
      const item = make('li', undefined, 'notes-entry');
      item.dataset.notesEntry = entry.id;
      item.toggleAttribute('data-highlight', entry.highlight);
      const top = make('div', undefined, 'notes-entry-top');
      const actions = make('div', undefined, 'notes-entry-controls');
      const edit = button('Edit');
      edit.dataset.notesAction = 'edit';
      const up = button('↑');
      const down = button('↓');
      for (const [direction, control] of [['up', up], ['down', down]]) {
        control.dataset.notesAction = direction;
        control.title = 'Move entry ' + direction;
        control.setAttribute('aria-label', 'Move entry ' + (index + 1) + ' ' + direction);
      }
      up.disabled = index === 0;
      down.disabled = index === session.entries.length - 1;
      const remove = button('Delete');
      remove.dataset.notesAction = 'delete';
      actions.append(edit, up, down, remove);
      top.append(make('span', entry.source === 'teacher' ? 'Teacher' : 'My notes', 'notes-entry-source'), actions);
      item.append(top);
      if (entry.references.length) {
        const refs = make('div', undefined, 'notes-references');
        for (const ref of entry.references) {
          const open = button(ref.label);
          open.dataset.notesReference = ref.label;
          if (entry.highlight) open.setAttribute('aria-label', 'Open highlighted passage ' + ref.label);
          refs.append(open);
        }
        item.append(refs);
      }
      if (entry.text) item.append(make('p', entry.text));
      entryList.append(item);
    }
    find('notes-entries-empty').hidden = Boolean(session.entries.length);
    syncReader();
  }

  function resetEntry(entry) {
    clearTimeout(saveTimer);
    draft = { id: entry?.id ?? crypto.randomUUID(), revision: entry?.revision ?? 0, version: 0, dirty: false };
    fields.source.value = entry?.source ?? 'personal';
    fields.references.value = entry?.references.map((ref) => ref.label).join('; ') ?? '';
    fields.text.value = entry?.text ?? '';
    fields.highlight.checked = entry?.highlight ?? false;
    find('notes-save-recovery').hidden = true;
    find('notes-entry-heading').textContent = entry ? 'Edit entry' : 'New entry';
    find('notes-next-entry').textContent = 'Save entry';
    setStatus(saveStatus);
  }

  function activate(id) {
    activeId = id;
    remember(activeName, id);
    resetEntry();
    show(sessionView);
    renderSession();
    find('notes-session-title').focus();
  }

  async function refresh(restore = false) {
    setStatus(status, 'Loading sessions…');
    try {
      sessions = (await request()).sessions;
      loaded = true;
      if (restore && current()) {
        activate(activeId);
      } else {
        show(archive);
        renderArchive();
      }
    } catch (error) {
      if (error.status === 401) {
        const hadKey = Boolean(key);
        key = '';
        remember(keyName);
        show(unlock);
        if (!hadKey) return;
      } else if (error.status === 503) {
        show(undefined);
      } else if (!loaded) {
        show(unlock);
      }
      throw error;
    }
  }

  async function refreshCurrent() {
    if (draft.dirty || entryRequest) return;
    const previous = draft;
    const version = draft.version;
    const fresh = (await request()).sessions;
    if (draft !== previous || draft.dirty || draft.version !== version) return;
    sessions = fresh;
    renderSession();
    setStatus(status);
  }

  function startSessionForm(session) {
    const today = new Date();
    const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((value) => String(value).padStart(2, '0')).join('-');
    const type = today.getDay() === 3 ? 'wednesday-pm-class' : today.getHours() >= 12 ? 'sunday-pm-class' : 'sunday-am-class';
    sessionEdit = { id: session?.id ?? crypto.randomUUID(), revision: session?.revision ?? 0 };
    sessionForm.elements.type.value = session?.type ?? type;
    sessionForm.elements.date.value = session?.date ?? date;
    sessionForm.elements.title.value = session?.title ?? '';
    sessionForm.elements.teacher.value = session?.teacher ?? '';
    find('notes-session-form-heading').textContent = session ? 'Edit session' : 'Start a session';
    find('notes-save-session').textContent = session ? 'Save details' : 'Start session';
    show(sessionForm);
    sessionForm.elements.type.focus();
  }

  function entryValues() {
    const typed = splitReferences(fields.references.value);
    const references = [...new Map(typed.map((value) => {
      const reference = parseReference(value);
      return [reference.label, reference];
    })).values()];
    const text = fields.text.value.trim();
    if (references.length > 20) throw new Error('Use up to 20 Scripture references per entry.');
    if (fields.highlight.checked && !references.length) throw new Error('Enter a reference to highlight verses.');
    return { source: fields.source.value, references, text, highlight: fields.highlight.checked };
  }

  function saveError(message, conflict = false) {
    setStatus(saveStatus, message, true);
    find('notes-save-recovery').hidden = false;
    find('notes-copy-entry').hidden = !conflict;
  }

  async function flushEntry() {
    clearTimeout(saveTimer);
    while (draft?.dirty || entryRequest) {
      if (entryRequest) {
        if (!await entryRequest) return false;
        continue;
      }
      if (draft.id === deletingEntryId) return false;
      const session = current();
      let values;
      try {
        values = entryValues();
        if (!values.text && !values.references.length) {
          if (draft.revision) throw new Error('Enter a note or a reference before saving.');
          draft.dirty = false;
          setStatus(saveStatus);
          find('notes-save-recovery').hidden = true;
          return true;
        }
      } catch (error) {
        saveError(error.message);
        return false;
      }
      const { id, version, revision } = draft;
      setStatus(saveStatus, 'Saving…');
      entryRequest = request('/' + session.id + '/entries/' + id, { ...values, revision }).then((saved) => {
        draft.revision = saved.revision;
        draft.dirty = draft.version !== version;
        const index = session.entries.findIndex((entry) => entry.id === id);
        if (index >= 0) session.entries[index] = saved;
        else session.entries.push(saved);
        renderSession();
        find('notes-save-recovery').hidden = true;
        find('notes-next-entry').textContent = 'Done';
        setStatus(saveStatus, draft.dirty ? 'Unsaved changes' : 'Saved to server');
        return true;
      }).catch((error) => {
        saveError(error.message, error.status === 409);
        return false;
      }).finally(() => {
        entryRequest = undefined;
      });
      if (!await entryRequest) return false;
    }
    return true;
  }

  function scheduleSave() {
    draft.version++;
    draft.dirty = true;
    setStatus(saveStatus, 'Unsaved changes');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushEntry, 600);
  }

  async function changeEntryList(id, action) {
    const deleting = action === 'delete';
    if (deleting && !window.confirm('Delete this entry?')) return;
    const deletingDraft = deleting && draft.id === id;
    entryForm.inert = true;
    let focusTarget;
    try {
      if (deletingDraft) {
        deletingEntryId = id;
        clearTimeout(saveTimer);
        if (entryRequest) await entryRequest;
      } else if (!await flushEntry()) {
        return;
      }
      const session = current();
      const index = session.entries.findIndex((entry) => entry.id === id);
      if (index === -1) return;
      const path = '/' + session.id + '/entries/' + id;
      if (deleting) {
        setStatus(status, 'Deleting entry…');
        await request(path, { revision: session.entries[index].revision }, 'DELETE');
        session.entries.splice(index, 1);
        if (draft.id === id) resetEntry();
        renderSession();
        setStatus(status, 'Entry deleted.');
        const next = entryList.children[Math.min(index, session.entries.length - 1)];
        focusTarget = next?.querySelector('[data-notes-action="edit"]') ?? fields.text;
      } else {
        const direction = action === 'up' ? -1 : 1;
        const adjacent = session.entries[index + direction];
        if (!adjacent) return;
        setStatus(status, 'Moving entry…');
        const { entries } = await request(path + '/position', { adjacentId: adjacent.id, direction });
        session.entries = entries;
        renderSession();
        const position = entries.findIndex((entry) => entry.id === id);
        setStatus(status, 'Entry moved to ' + (position + 1) + ' of ' + entries.length + '.');
        const row = entryList.children[position];
        focusTarget = row.querySelector('[data-notes-action="' + action + '"]:enabled') ??
          row.querySelector('[data-notes-action="edit"]');
      }
    } finally {
      entryForm.inert = false;
      deletingEntryId = undefined;
      if (deletingDraft && draft.dirty) saveTimer = setTimeout(flushEntry, 600);
      focusTarget?.focus();
    }
  }

  function togglePanel() {
    if (!panel.hidden && !split.isCollapsed('notes')) {
      setOpen(false);
      flushEntry();
      return;
    }
    setOpen(true);
    if (!view) work(() => refresh(true));
    else if (view === sessionView) work(refreshCurrent);
    else if (view === archive) work(() => refresh());
  }
  for (const button of toggles) button.addEventListener('click', togglePanel);

  const visibleToggle = () => miniToggle.getClientRects().length ? miniToggle : toggle;
  find('close-session-notes').addEventListener('click', () => {
    setOpen(false);
    visibleToggle().focus();
    flushEntry();
  });
  unlock.addEventListener('submit', (event) => {
    event.preventDefault();
    work(async () => {
      key = unlock.elements.key.value.trim();
      await refresh(true);
      remember(keyName, key);
      unlock.reset();
      // Highlights, bookmarks and verse notes sync with the same key.
      window.dispatchEvent(new Event('notes-key'));
    });
  });
  find('notes-refresh').addEventListener('click', () => work(() => refresh()));
  window.addEventListener('focus', () => {
    if (panel.hidden || !loaded) return;
    if (view === archive) work(() => refresh());
    if (view === sessionView) work(refreshCurrent);
  });
  window.addEventListener('beforeunload', (event) => {
    if (!draft?.dirty) return;
    event.preventDefault();
    event.returnValue = true;
  });
  for (const field of [query, filter, from, through]) field.addEventListener('input', renderArchive);
  find('notes-end-session').addEventListener('click', () => work(async () => {
    if (!await flushEntry()) {
      setOpen(true);
      return;
    }
    activeId = '';
    remember(activeName);
    show(archive);
    renderArchive();
    (panel.hidden || split.isCollapsed('notes') ? visibleToggle() : find('notes-new-session')).focus();
  }));
  find('notes-new-session').addEventListener('click', () => {
    if (!working) startSessionForm();
  });
  find('notes-session-list').addEventListener('click', (event) => {
    const card = event.target.closest('[data-notes-session]');
    if (card && !working) activate(card.dataset.notesSession);
  });
  find('notes-back').addEventListener('click', () => work(async () => {
    if (!await flushEntry()) return;
    resetEntry();
    show(archive);
    renderArchive();
    find('notes-new-session').focus();
    await refresh();
  }));
  find('notes-edit-session').addEventListener('click', () => work(async () => {
    if (await flushEntry()) startSessionForm(current());
  }));
  find('notes-cancel-session').addEventListener('click', () => {
    if (working) return;
    if (sessionEdit.revision) show(sessionView);
    else {
      show(archive);
      find('notes-new-session').focus();
    }
  });
  sessionForm.addEventListener('submit', (event) => {
    event.preventDefault();
    work(async () => {
      const submit = find('notes-save-session');
      const data = Object.fromEntries(new FormData(sessionForm));
      submit.disabled = true;
      setStatus(status, 'Saving session…');
      try {
        const saved = await request('/' + sessionEdit.id, { ...data, revision: sessionEdit.revision });
        const existing = sessions.find((session) => session.id === saved.id);
        if (existing) Object.assign(existing, saved);
        else sessions.unshift({ ...saved, entries: [] });
        sessions.sort((a, b) => b.date.localeCompare(a.date));
        activate(saved.id);
      } finally {
        submit.disabled = false;
      }
    });
  });
  entryForm.addEventListener('input', (event) => {
    if (event.isComposing) return;
    scheduleSave();
  });
  entryForm.addEventListener('compositionend', scheduleSave);
  entryForm.addEventListener('submit', (event) => {
    event.preventDefault();
    work(async () => {
      if (!await flushEntry()) return;
      resetEntry();
      fields.text.focus();
    });
  });
  find('notes-copy-entry').addEventListener('click', () => work(async () => {
    if (entryRequest) await entryRequest;
    draft.id = crypto.randomUUID();
    draft.revision = 0;
    await flushEntry();
  }));
  find('notes-discard-edit').addEventListener('click', () => work(async () => {
    if (entryRequest) await entryRequest;
    resetEntry();
  }));
  entryList.addEventListener('click', (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.notesReference) {
      openPassage(target.dataset.notesReference);
      return;
    }
    const { notesAction } = target.dataset;
    const entry = target.closest('[data-notes-entry]');
    if (notesAction === 'edit') work(async () => {
      if (!await flushEntry()) return;
      resetEntry(current().entries.find(({ id }) => id === entry.dataset.notesEntry));
      fields.text.focus();
    });
    else if (notesAction) work(() => changeEntryList(entry.dataset.notesEntry, notesAction));
  });
  results.addEventListener('click', (event) => {
    const target = event.target.closest('[data-notes-capture]');
    if (!target || !current()) return;
    work(async () => {
      setOpen(true);
      if (!await flushEntry()) return;
      if (view !== sessionView) show(sessionView);
      resetEntry();
      fields.references.value = target.dataset.notesCapture;
      draft.dirty = true;
      fields.text.focus();
      await flushEntry();
    });
  });
  new MutationObserver(syncReader).observe(results, { childList: true, subtree: true });
  return { revealReader: () => split.reveal('reader') };
}
