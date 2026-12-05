'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const { mountCic } = require('../cic-router');

test('CIC : saisie, accès au journal et validation rejouable', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'phenix-cic-'));
  const agents = {
    operator: { id: 'alice', role: 'operateur', displayName: 'Opérateur test' },
    colleague: { id: 'bob', role: 'operateur', displayName: 'Collègue test' },
    supervisor: { id: 'charlie', role: 'superviseur', displayName: 'Superviseur test' },
    wall: { id: 'wall', role: 'dashboard' }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { csrfToken: 'test-token' };
    next();
  });
  const current = req => agents[req.get('x-test-agent')];
  const needLogin = (req, res, next) => current(req) ? next() : res.sendStatus(401);
  mountCic(app, { dataDir, needLogin, current });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  function calls(agent, body) {
    return fetch(`${origin}/api/cic/calls`, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-test-agent': agent, 'content-type': 'application/json' },
      body: body && JSON.stringify(body)
    });
  }

  const draft = {
    requestId: randomUUID(), receivedAt: new Date().toISOString(), caller: '', phone: '',
    callerAddress: 'Adresse de test', incidentAddress: 'Lieu de test', narrative: 'Appel fictif\nDeuxième ligne'
  };
  assert.equal((await calls('anonymous')).status, 401);
  assert.equal((await calls('wall')).status, 403);
  assert.equal((await calls('wall', draft)).status, 403);
  assert.equal((await calls('operator', { ...draft, narrative: '  ' })).status, 400);

  const concurrent = await Promise.all([calls('operator', draft), calls('operator', draft)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 201]);
  const [{ call }, { call: repeated }] = await Promise.all(concurrent.map(response => response.json()));
  assert.deepEqual(repeated, call);
  assert.equal(call.narrative, draft.narrative);
  assert.equal(call.createdBy.id, 'alice');
  assert.equal((await calls('operator', { ...draft, narrative: 'Autre appel fictif' })).status, 409);
  assert.deepEqual((await (await calls('colleague')).json()).calls, []);
  assert.deepEqual((await (await calls('supervisor')).json()).calls, [call]);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dataDir, 'cic-calls.json'), 'utf8')), [call]);
  assert.equal((await fetch(`${origin}/cic/assets/cic-calls.json`)).status, 404);
});
