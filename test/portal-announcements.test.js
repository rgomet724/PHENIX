'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-announcements-'));
process.env.CENTRAL_ADMIN_DATA_FILE = path.join(directory, 'admin.json');
process.env.PORTAL_DATA_DIR = directory;
const { loadAdminConfig, saveAdminConfig } = require('../central-config');
const { mountCentralAdmin } = require('../admin-router');
const { render } = require('../portail/announcements');

test('Annonces ARGOS : migration, droits, publication et persistance', async t => {
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  // Un fichier déjà présent en production conserve ses autres réglages.
  fs.writeFileSync(process.env.CENTRAL_ADMIN_DATA_FILE, JSON.stringify({ security: { passwordMinLength: 10, showAnssiBadge: false } }));
  assert.deepEqual(loadAdminConfig().portalAnnouncements, []);
  const secret = 'isolated-announcements-test-secret-2026';
  const users = [{ id: 'admin', login: 'admin', role: 'admin' }, { id: 'operator', login: 'operator', role: 'operateur' }];
  function cookie(id, role) {
    const payload = Buffer.from(JSON.stringify({ sub: `phenix:${id}`, login: id, role, source: 'PHENIX', exp: Date.now() + 60000 })).toString('base64url');
    return `pm_portal_auth=v1.${payload}.${crypto.createHmac('sha256', secret).update(payload).digest('base64url')}`;
  }
  const app = express();
  mountCentralAdmin(app, { loadPhenix: () => ({ users }), savePhenix: () => {}, sessionSecret: secret });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}/portail/administration/api`;
  const adminCookie = cookie('admin', 'admin');
  const operatorCookie = cookie('operator', 'admin'); // Le rôle stocké doit primer sur le jeton.
  async function call(route, { method = 'GET', body, auth = '', csrf = '' } = {}) {
    const response = await fetch(origin + route, { method, headers: { cookie: auth, 'x-admin-csrf': csrf, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json(), response };
  }
  assert.equal((await call('/portal-announcements')).status, 403);
  assert.equal((await call('/portal-announcements', { auth: operatorCookie })).status, 403);
  const csrf = (await call('/session', { auth: adminCookie })).data.csrfToken;
  const draft = { title: 'ATTENTION', subtitle: 'Maintenance', text: 'Première ligne.\nDeuxième ligne.', order: 20, enabled: false };
  assert.equal((await call('/portal-announcements', { method: 'POST', auth: adminCookie, body: draft })).status, 403);
  const write = (body, extra = {}) => call('/portal-announcements', { method: 'POST', auth: adminCookie, csrf, body, ...extra });
  const saved = await write(draft);
  assert.equal(saved.status, 200);
  const id = saved.data.announcement.id;
  assert.ok(id);
  assert.deepEqual((await call('/public/portal-announcements')).data.announcements, []);
  assert.equal((await call('/portal-announcements', { auth: adminCookie })).data.announcements[0].text, draft.text);
  assert.equal((await write({ ...draft, title: ' ' })).status, 400);
  assert.equal((await write({ ...draft, text: 'x'.repeat(5001) })).status, 400);
  assert.equal((await write({ ...draft, order: 1.5 })).status, 400);
  assert.equal((await write({ ...draft, enabled: 'true' })).status, 400);
  assert.equal((await write({ ...draft, id: 'missing' })).status, 404);
  assert.equal((await write({ ...draft, id, enabled: true })).status, 200);
  const other = await write({ ...draft, title: 'Information prioritaire', text: '<img src=x onerror=alert(1)>', order: 10, enabled: true });
  const published = await call('/public/portal-announcements');
  assert.deepEqual(published.data.announcements.map(item => item.id), [other.data.announcement.id, id]);
  assert.match(published.response.headers.get('cache-control'), /no-store/);
  assert.equal(published.data.audit, undefined);
  assert.equal((await write({ ...draft, id, enabled: false })).status, 200);
  assert.equal((await call('/public/portal-announcements')).data.announcements.length, 1);
  const persisted = JSON.parse(fs.readFileSync(process.env.CENTRAL_ADMIN_DATA_FILE, 'utf8'));
  assert.equal(persisted.portalAnnouncements.length, 2);
  assert.equal(persisted.security.showAnssiBadge, false);
  assert.equal(persisted.security.passwordMinLength, 10);
  assert.ok(persisted.audit.some(item => item.action === 'Création annonce ARGOS'));
  const deleteRoute = `/portal-announcements/${id}`;
  assert.equal((await call(deleteRoute, { method: 'DELETE', auth: adminCookie })).status, 403);
  assert.equal((await call(deleteRoute, { method: 'DELETE', auth: adminCookie, csrf })).status, 200);
  assert.equal(loadAdminConfig().portalAnnouncements.length, 1);
  const config = loadAdminConfig(true);
  config.portalAnnouncements = Array.from({ length: 20 }, (_, i) => ({ ...draft, id: String(i) }));
  saveAdminConfig(config);
  assert.equal((await write(draft)).status, 400);
});

// Un DOM minimal permet de vérifier les changements visibles et les contrôles,
// sans exécuter de HTML provenant du texte saisi dans l’administration.
function node(tag = 'div', ownerDocument) {
  return {
    tagName: tag, ownerDocument, children: [], dataset: {}, attributes: {}, listeners: {}, textContent: '', hidden: false,
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(event, callback) { this.listeners[event] = callback; }
  };
}
function root() {
  const doc = { createElement: tag => node(tag, doc) };
  return node('div', doc);
}
function descendants(element) { return [element, ...element.children.flatMap(descendants)]; }

test('L’encadré est masqué sans annonce et les flèches parcourent les textes sans interpréter de HTML', () => {
  const container = root();
  render(container, []);
  assert.equal(container.hidden, true);
  const items = [
    { id: 'first', title: '<script>exemple</script>', subtitle: '', text: '<img src=x onerror=alert(1)>\nLigne 2', enabled: true, order: 10 },
    { id: 'hidden', text: 'Brouillon privé', enabled: false, order: 0 },
    { id: 'second', title: 'Information', subtitle: 'Sous-titre', text: 'Autre annonce', enabled: true, order: 20 }
  ];
  render(container, items);
  assert.equal(container.hidden, false);
  const find = className => descendants(container).find(item => item.className === className);
  assert.equal(find('announcement-title').textContent, items[0].title);
  assert.equal(find('announcement-text').textContent, items[0].text);
  assert.equal(find('announcement-subtitle').hidden, true);
  assert.equal(descendants(container).some(item => ['script', 'img'].includes(item.tagName)), false);
  find('announcement-arrow next').listeners.click();
  assert.equal(find('announcement-title').textContent, 'Information');
  assert.equal(find('announcement-subtitle').hidden, false);
  render(container, items);
  assert.equal(find('announcement-title').textContent, 'Information', 'le message sélectionné reste affiché');
  find('announcement-arrow next').listeners.click();
  assert.equal(find('announcement-title').textContent, items[0].title, 'la navigation revient au premier message');
  find('announcement-arrow previous').listeners.click();
  assert.equal(find('announcement-title').textContent, 'Information');
  render(container, [items[0]]);
  assert.equal(descendants(container).filter(item => item.tagName === 'button').length, 0);
});
