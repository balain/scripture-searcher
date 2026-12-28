// Today's reading on the empty reader, and Settings → Reading plan. The chosen plan, its start
// date and the days marked done are kept in localStorage.
import { form, input, submit, results, busy, setEntryMode, syncClearReferences } from './app.js';
import { element, plural } from './page-helpers.js';
import { readingPlans, planStatus } from './reading-plans.js';

const planKey = 'readingPlan';
const planSelect = document.querySelector('#reading-plan');
const planStart = document.querySelector('#reading-plan-start');
const planSave = document.querySelector('#reading-plan-save');
const planSettingsStatus = document.querySelector('#reading-plan-status');

function localDate(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

function loadPlan() {
  try {
    const saved = JSON.parse(localStorage.getItem(planKey));
    const plan = readingPlans.find(({ id }) => id === saved?.id);
    if (plan && /^\d{4}-\d{2}-\d{2}$/.test(saved.start)) return { plan, saved: { done: [], ...saved } };
  } catch {
    // No plan when storage is blocked or the value is damaged.
  }
  return undefined;
}

function storePlan(value) {
  try {
    if (value) localStorage.setItem(planKey, JSON.stringify(value));
    else localStorage.removeItem(planKey);
    return true;
  } catch {
    return false;
  }
}

// The start screen's card: the earliest unfinished day, with how far along the reader is.
function readingPlanCard() {
  const current = loadPlan();
  if (!current) return [];
  const { plan, saved } = current;
  const { next, due, behind, doneCount } = planStatus(plan, saved, localDate());
  const card = element('section', undefined, 'reading-plan');
  const heading = element('h3');
  heading.id = 'reading-plan-heading';
  heading.tabIndex = -1;
  card.setAttribute('aria-labelledby', heading.id);
  card.append(heading);
  if (next === -1) {
    heading.textContent = 'Reading plan complete';
    card.append(element('p', 'You finished ' + plan.name + '. Choose another plan in Settings.', 'muted'));
    return [card];
  }
  heading.textContent = due < 0 ? 'Your reading plan starts ' + saved.start
    : next < due ? 'Catch up' : next === due ? 'Today’s reading' : 'Today’s reading is done';
  const reading = plan.days[next];
  const actions = element('div', undefined, 'reading-plan-actions');
  const read = element('button', 'Read ' + reading);
  read.type = 'button';
  read.dataset.planRead = reading;
  const done = element('button', 'Mark day ' + (next + 1) + ' done');
  done.type = 'button';
  done.dataset.planDone = next;
  done.dataset.plan = plan.id + ' ' + saved.start;
  actions.append(read, done);
  card.append(
    element('p', plan.name + ' · ' + (next > due && due >= 0 ? 'Read ahead: ' : '') + 'Day ' + (next + 1) + ' of ' + plan.days.length, 'muted'),
    actions,
    element('p', doneCount + ' of ' + plural(plan.days.length, 'day') + ' done' + (behind ? ' · ' + plural(behind, 'day') + ' behind' : ''), 'muted'),
  );
  return [card];
}

// Redraws the card if the start screen is showing.
function refreshReadingPlan() {
  if (!results.querySelector(':scope > [data-start-screen]')) return;
  results.querySelector(':scope > .reading-plan')?.remove();
  results.append(...readingPlanCard());
}

function syncPlanSettings() {
  const current = loadPlan();
  planSelect.value = current?.plan.id ?? '';
  planStart.value = current?.saved.start ?? localDate();
}

function initReadingPlans() {
  planSelect.append(...readingPlans.map(({ id, name }) => new Option(name, id)));
  syncPlanSettings();
  refreshReadingPlan();

  results.addEventListener('click', (event) => {
    const read = event.target.closest('[data-plan-read]');
    const done = event.target.closest('[data-plan-done]');
    if (read && !busy) {
      setEntryMode('reference');
      input.value = read.dataset.planRead;
      syncClearReferences();
      form.requestSubmit(submit);
    } else if (done) {
      // Another tab may have changed the plan since this card was drawn.
      const current = loadPlan();
      if (current?.plan.id + ' ' + current?.saved.start !== done.dataset.plan) {
        refreshReadingPlan();
        return;
      }
      const day = Number(done.dataset.planDone);
      if (!storePlan({ ...current.saved, done: [...new Set([...current.saved.done, day])] })) {
        done.textContent = 'Could not save progress in this browser';
        return;
      }
      refreshReadingPlan();
      results.querySelector('#reading-plan-heading')?.focus();
    }
  });

  planSave.addEventListener('click', () => {
    const current = loadPlan();
    const id = planSelect.value;
    const start = planStart.value || localDate();
    if (current?.plan.id === (id || undefined) && current?.saved.start === start) {
      planSettingsStatus.textContent = 'No change to your reading plan.';
      return;
    }
    if (!current && !id) return;
    if (current && !confirm((id ? 'Change your reading plan? ' : 'Stop ' + current.plan.name + '? ') +
      'Progress on ' + current.plan.name + ' will be cleared.')) {
      syncPlanSettings();
      return;
    }
    if (!storePlan(id ? { id, start, done: [] } : undefined)) {
      planSettingsStatus.textContent = 'Could not save the reading plan in this browser.';
      return;
    }
    syncPlanSettings();
    planSettingsStatus.textContent = id
      ? readingPlans.find((plan) => plan.id === id).name + ' starts ' + start + '. Today’s reading shows when the reader is empty.'
      : 'Reading plan stopped.';
    refreshReadingPlan();
  });
}

export { readingPlanCard, initReadingPlans };
