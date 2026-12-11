'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../portail/index.html'), 'utf8');
const script = new vm.Script(fs.readFileSync(path.join(__dirname, '../portail/app.js'), 'utf8'));
const appearancePath = '/portail/administration/api/public/appearance/argos';
const announcementsPath = '/portail/administration/api/public/portal-announcements';
const appearance = { title: 'Portail ARGOS', primaryColor: '#000091', backgroundData: 'data:image/png;base64,Zm9uZA==' };
const announcement = { id: 'notice', title: 'Information', text: 'Annonce de connexion', enabled: true };

function node(id = '', classes = '') {
  const names = new Set(classes.split(/\s+/).filter(Boolean));
  return {
    id, value: '', dataset: {}, hidden: false, textContent: '', children: [],
    style: { setProperty(key, value) { this[key] = value; } },
    classList: {
      add(...values) { values.forEach(value => names.add(value)); },
      remove(...values) { values.forEach(value => names.delete(value)); },
      contains(value) { return names.has(value); },
      toggle(value, enabled = !names.has(value)) { if (enabled) names.add(value); else names.delete(value); }
    },
    addEventListener() {}, reset() {}, focus() {},
    append(...children) { this.children.push(...children); },
    appendChild(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; }
  };
}

function browser(responses = {}) {
  const nodes = new Map([...html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)].map(match => [match[1], node(match[1], match[0].match(/class="([^"]*)"/)?.[1] || '')]));
  const requests = [], rendered = [], errors = [];
  const body = node(), root = node(), favicon = node();
  const document = {
    body, documentElement: root, head: node(),
    getElementById: id => nodes.get(id),
    querySelectorAll: () => [], querySelector: () => favicon,
    createElement: () => node(), addEventListener() {}
  };
  const context = vm.createContext({
    document, window: { location: { search: '' }, history: { replaceState() {} } },
    Headers, FormData, URLSearchParams,
    sessionStorage: { removeItem() {} }, setTimeout: callback => callback(),
    console: { error: (...args) => errors.push(args) },
    ArgosAnnouncements: { render(container, items) { assert.ok(container); rendered.push(container.id); container.hidden = !items.length; } },
    fetch: async (url, options) => {
      requests.push({ url, options });
      let payload = Object.hasOwn(responses, url) ? responses[url] : {
        [appearancePath]: { appearance }, [announcementsPath]: { announcements: [announcement] },
        '/portail/api/me': { user: null }, '/portail/api/logout': { ok: true }
      }[url];
      if (typeof payload === 'function') payload = await payload();
      if (payload instanceof Error) throw payload;
      assert.notEqual(payload, undefined, `Requête inattendue : ${url}`);
      return { status: 200, ok: true, json: async () => payload };
    }
  });
  const ready = script.runInContext(context);
  return { context, ready, nodes, body, root, requests, rendered, errors };
}

test('Le fond personnalisé est chargé avant authentification, y compris après un rechargement', async () => {
  for (let visit = 0; visit < 2; visit += 1) {
    const page = browser();
    await page.ready;
    assert.ok(page.requests.some(request => request.url === appearancePath));
    assert.equal(page.body.style.backgroundImage, `url(${JSON.stringify(appearance.backgroundData)})`);
    assert.equal(page.root.style['--navy'], '#000091');
    assert.equal(page.nodes.get('loginView').classList.contains('hidden'), false);
    assert.equal(page.errors.length, 0);
  }
});

test('L’annonce apparaît uniquement à la connexion, puis disparaît dans les applications et le changement de mot de passe', async () => {
  const page = browser(); await page.ready;
  assert.deepEqual(page.rendered, ['loginAnnouncements']);
  assert.equal(page.nodes.has('portalAnnouncements'), false);
  vm.runInContext("state.user = { name: 'Agent', source: 'PHENIX' }; showPortal();", page.context);
  assert.equal(page.nodes.get('loginView').classList.contains('hidden'), true);
  assert.equal(page.nodes.get('portalView').classList.contains('hidden'), false);
  vm.runInContext("showPasswordChange('agent', '', 8);", page.context);
  await vm.runInContext('loadAnnouncements()', page.context);
  assert.equal(page.nodes.get('loginAnnouncements').classList.contains('hidden'), true, 'une réponse tardive ne réaffiche pas l’annonce pendant le changement du mot de passe');
  await vm.runInContext('logout()', page.context);
  assert.equal(page.nodes.get('loginAnnouncements').classList.contains('hidden'), false);
  assert.equal(page.nodes.get('loginView').classList.contains('hidden'), false);
  assert.equal(page.body.style.backgroundImage, `url(${JSON.stringify(appearance.backgroundData)})`);
});

test('Une erreur de session ne bloque pas le chargement du fond de la connexion', async () => {
  const page = browser({ '/portail/api/me': new Error('Serveur temporairement indisponible') });
  await page.ready;
  assert.equal(page.nodes.get('loginView').classList.contains('hidden'), false);
  assert.equal(page.body.style.backgroundImage, `url(${JSON.stringify(appearance.backgroundData)})`);
});

test('Une réponse publique tardive ne remplace pas le fond reçu après connexion', async () => {
  let releaseAppearance, portalRequested;
  const waiting = new Promise(resolve => { releaseAppearance = resolve; });
  const portalReady = new Promise(resolve => { portalRequested = resolve; });
  const latest = { ...appearance, backgroundData: 'data:image/png;base64,bm91dmVhdQ==' };
  const user = { name: 'Agent', source: 'PHENIX' };
  const page = browser({
    [appearancePath]: () => waiting,
    '/portail/api/me': { user },
    '/portail/api/portal': () => { portalRequested(); return { user, appearance: latest, categories: [], apps: [] }; }
  });
  await portalReady;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.body.style.backgroundImage, `url(${JSON.stringify(latest.backgroundData)})`);
  releaseAppearance({ appearance });
  await page.ready;
  assert.equal(page.body.style.backgroundImage, `url(${JSON.stringify(latest.backgroundData)})`);
  assert.equal(page.nodes.get('portalView').classList.contains('hidden'), false);
});

test('L’échec du chargement de l’apparence laisse la connexion et les annonces utilisables', async () => {
  const page = browser({ [appearancePath]: new Error('Indisponible') }); await page.ready;
  assert.equal(page.nodes.get('loginView').classList.contains('hidden'), false);
  assert.equal(page.nodes.get('loginAnnouncements').hidden, false);
});
