const el = (id) => document.getElementById(id);
const form = el('editor');
const fields = form.elements;
let editions = [], current, pending, key, busy = false;

if (location.protocol === 'https:') {
  el('reader-link').hidden = true;
  el('key-label').textContent = 'VPN administrator key';
}
el('lock').onclick = () => {
  if (fields.source.value && !confirm('Lock the library and discard unsaved source text?')) return;
  key = undefined;
  form.reset();
  location.reload();
};

async function request(data) {
  const response = await fetch('/api/translations', {
    method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (response.status === 413) throw Error('Request exceeds the upload limit.');
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

async function perform(work) {
  if (busy) return;
  busy = true;
  el('library').inert = true;
  el('result').textContent = 'Working…';
  try {
    el('result').textContent = await work();
  } catch (error) {
    el('result').textContent = error.message;
  } finally {
    el('library').inert = false;
    busy = false;
  }
}

function invalidate() {
  pending = null;
  el('review').hidden = true;
}

function selectEdition() {
  invalidate();
  form.reset();
  current = editions.find(({ id }) => id === el('choice').value);
  fields.namedItem('id').readOnly = !!current;
  el('existing').hidden = !current;
  el('operation').textContent = current ? 'Replace all verse text' : 'Add verse text';
  for (const name of ['id', 'name', 'url', 'edition', 'credit']) fields.namedItem(name).value = current?.[name] ?? '';
}

async function load() {
  const result = await request({ action: 'list' });
  editions = result.editions;
  el('bundled').textContent = 'Built in (read only) • ' + result.bundled.join(', ');
  el('choice').replaceChildren(new Option('Add a translation', ''),
    ...editions.map(({ id, name }) => new Option(id + ' · ' + name, id)));
  selectEdition();
  el('unlock').hidden = true;
  el('key').value = '';
  el('library').hidden = false;
}

el('unlock').onsubmit = (event) => {
  event.preventDefault();
  key = el('key').value;
  perform(async () => { await load(); return ''; });
};
el('choice').onchange = selectEdition;
form.oninput = invalidate;
el('file').onchange = () => perform(async () => {
  invalidate();
  const file = el('file').files[0];
  if (!file) return '';
  if (file.size > 16 * 1024 * 1024) throw Error('File exceeds 16 MiB.');
  fields.source.value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  fields.format.value = /\.csv$/i.test(file.name) ? 'csv' : /\.tsv$/i.test(file.name) ? 'tsv' : 'text';
  return 'Loaded ' + file.name;
});

function details() {
  return { ...Object.fromEntries(new FormData(form)), revision: current?.revision };
}
form.onsubmit = (event) => {
  event.preventDefault();
  perform(async () => {
    invalidate();
    const data = details();
    const report = await request({ ...data, action: 'preview' });
    el('summary').textContent = [
      report.count + ' verses • ' + report.invalid + ' errors • ' + report.missing + ' missing',
      ...report.errors, ...report.sample.map(([b,c,v,t]) => b + ' ' + c + ':' + v + ' ' + t),
    ].join('\n');
    el('coverage').hidden = el('ack').hidden = !report.missing;
    el('coverage').open = true;
    el('gaps').textContent = report.gaps.join(', ');
    el('accept').checked = false;
    el('publish').hidden = !!report.invalid;
    el('publish').disabled = !!report.missing;
    el('publish').textContent = current ? 'Replace ' + current.id : 'Publish ' + data.id;
    if (!report.invalid) pending = data;
    el('review').hidden = false;
    el('review').scrollIntoView({ block: 'nearest' });
    return report.invalid ? 'Correct the reported lines and check again.' : 'Review the prepared text below.';
  });
};
el('accept').onchange = () => { el('publish').disabled = !el('accept').checked; };
function change(data) {
  perform(async () => {
    const result = await request(data);
    await load();
    navigator.serviceWorker?.getRegistration().then((registration) => registration?.update()).catch(() => {});
    return result.message + ' Refresh open readers to see changes.';
  });
}
el('publish').onclick = () => {
  if (pending && (!current || confirm('Replace all verses in ' + current.id + '?'))) {
    change({ ...pending, action: 'import', acceptGaps: el('accept').checked });
  }
};
el('edit').onclick = () => {
  if (form.reportValidity()) change({ ...details(), source: undefined, action: 'edit' });
};
el('remove').onclick = () => {
  if (confirm('Permanently remove ' + current.id + ' and all its verses?')) change({ ...current, action: 'remove' });
};
el('validate').onclick = () => perform(async () => (await request({ action: 'validate' })).message);
