'use strict';

const byId = id => document.getElementById(id);
const form = byId('call-form');
const validate = byId('validate');
const journal = byId('journal-list');
const older = byId('older');
const fields = [
  ['Requérant', 'caller'],
  ['Numéro de téléphone', 'phone'],
  ['Adresse de l’appel', 'callerAddress'],
  ['Lieu des faits', 'incidentAddress'],
  ['Exposé', 'narrative']
];
const dateTime = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'medium'
});

let draft;
let agentId;
let csrfToken;
let next;

function setTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  byId('theme').textContent = dark ? 'Mode jour' : 'Mode nuit';
  byId('theme').setAttribute('aria-pressed', String(dark));
}

setTheme(localStorage.getItem('phenixTheme'));
byId('theme').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('phenixTheme', theme);
  setTheme(theme);
});
window.addEventListener('storage', event => {
  if (event.key === 'phenixTheme') setTheme(event.newValue);
});

function setStatus(id, message, tone = '') {
  const element = byId(id);
  element.textContent = message;
  element.dataset.tone = tone;
  element.hidden = !message;
}

async function api(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    const error = new Error(body?.error || 'Le CIC est momentanément indisponible.');
    error.status = response.status;
    throw error;
  }
  return body;
}

function renderCall(call) {
  const item = document.createElement('li');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const time = document.createElement('time');
  time.className = 'journal-time';
  time.dateTime = call.receivedAt;
  time.textContent = dateTime.format(new Date(call.receivedAt));
  const title = document.createElement('strong');
  title.textContent = call.incidentAddress || call.caller || 'Appel reçu';
  const pending = document.createElement('span');
  pending.className = 'pending';
  pending.textContent = 'À transmettre';
  summary.append(time, title, pending);

  const data = document.createElement('dl');
  for (const [label, value] of [
    ...fields.map(([name, key]) => [name, call[key]]),
    ['Validé par', call.createdBy.name],
    ['Heure de validation', dateTime.format(new Date(call.validatedAt))]
  ]) {
    const term = document.createElement('dt');
    const definition = document.createElement('dd');
    term.textContent = label;
    definition.textContent = value || 'Non renseigné';
    data.append(term, definition);
  }
  details.append(summary, data);
  item.append(details);
  return item;
}

async function loadJournal(before) {
  const url = before ? `/api/cic/calls?before=${encodeURIComponent(before)}` : '/api/cic/calls';
  const page = await api(url);
  if (draft && agentId !== page.agentId) {
    throw new Error('Reconnectez-vous au compte PÉGASE ayant commencé cet appel.');
  }
  agentId = page.agentId;
  csrfToken = page.csrfToken;
  next = page.next;
  byId('agent').textContent = page.agent;
  if (!before) journal.replaceChildren();
  journal.append(...page.calls.map(renderCall));
  byId('journal-empty').hidden = journal.children.length > 0;
  older.hidden = !next;
}

async function openWorkspace() {
  byId('retry').disabled = true;
  try {
    await loadJournal();
    byId('workspace').hidden = false;
    byId('access').hidden = true;
  } catch (error) {
    byId('access-message').textContent = error.status === 401 ? 'Connectez-vous à PÉGASE pour ouvrir le CIC.' : error.message;
    byId('sign-in').hidden = ![401, 428].includes(error.status);
    byId('retry').hidden = error.status === 403;
  } finally {
    byId('retry').disabled = false;
  }
}

function startDraft() {
  if (draft) return;
  draft = { requestId: crypto.randomUUID(), receivedAt: new Date().toISOString() };
  byId('received').textContent = dateTime.format(new Date(draft.receivedAt));
  setStatus('form-status', '');
}

form.addEventListener('input', startDraft);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (validate.disabled) return;
  startDraft();
  const body = JSON.stringify({ ...Object.fromEntries(new FormData(form)), ...draft });
  validate.disabled = true;
  for (const [, key] of fields) form.elements[key].readOnly = true;
  setStatus('form-status', 'Validation en cours…');

  const save = () => api('/api/cic/calls', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body
  });
  try {
    try {
      await save();
    } catch (error) {
      if (error.status !== 403) throw error;
      await loadJournal();
      await save();
    }
    form.reset();
    draft = null;
    byId('received').textContent = 'Heure de réception à la saisie';
    byId('renew').hidden = true;
    setStatus('form-status', 'Appel enregistré dans le CIC. Transmission LogipolWeb en attente de raccordement.');
    try {
      await loadJournal();
      setStatus('journal-status', '');
    } catch {
      setStatus('journal-status', 'Actualisez la page pour afficher les derniers appels.');
    }
  } catch (error) {
    byId('renew').hidden = ![401, 428].includes(error.status);
    setStatus('form-status', error.message === 'Failed to fetch' ? 'Connexion interrompue. Réessayez de valider la fiche.' : error.message, 'error');
  } finally {
    validate.disabled = false;
    for (const [, key] of fields) form.elements[key].readOnly = false;
  }
});

older.addEventListener('click', async () => {
  if (!next) return;
  older.disabled = true;
  try {
    await loadJournal(next);
    setStatus('journal-status', '');
  } catch (error) {
    setStatus('journal-status', error.message);
  } finally {
    older.disabled = false;
  }
});

byId('retry').addEventListener('click', openWorkspace);
openWorkspace();
