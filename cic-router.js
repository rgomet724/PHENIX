'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { appAccess, normalizedRole } = require('./central-config');

const OPERATIONAL_ROLES = ['admin', 'superviseur', 'operateur'];
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const PAGE_SIZE = 25;
const FIELDS = {
  caller: { label: 'Requérant', length: 160 },
  phone: { label: 'Numéro de téléphone', length: 40 },
  callerAddress: { label: 'Adresse de l’appel', length: 300 },
  incidentAddress: { label: 'Lieu des faits', length: 300 },
  narrative: { label: 'Exposé', length: 6000, required: true }
};

function canUseCic(user) {
  if (!user || !OPERATIONAL_ROLES.includes(normalizedRole(user.role))) return false;
  const access = appAccess(user, 'phenix');
  return access.enabled && OPERATIONAL_ROLES.includes(access.role);
}

function validateFields(body) {
  const values = {};
  for (const [key, { label, length, required }] of Object.entries(FIELDS)) {
    const raw = body[key] ?? '';
    if (typeof raw !== 'string' || raw.length > length || (required && !raw.trim())) {
      throw new Error(required && typeof raw === 'string' && !raw.trim()
        ? `${label} obligatoire.`
        : `${label} invalide (maximum ${length} caractères).`);
    }
    values[key] = raw.trim();
  }
  return values;
}

function mountCic(app, { dataDir, needLogin, current }) {
  const assets = path.join(__dirname, 'cic');
  const callsFile = path.join(dataDir, 'cic-calls.json');

  app.get(/^\/cic$/, (_req, res) => res.redirect(302, '/cic/'));
  app.get('/cic/', (_req, res) => res.set('Cache-Control', 'no-store').sendFile('index.html', { root: assets }));
  app.use('/cic/assets', express.static(assets, { index: false, redirect: false }));

  const api = express.Router();
  app.use('/api/cic', needLogin, api);
  api.use((req, res, next) => {
    const user = current(req);
    if (!canUseCic(user)) return res.status(403).json({ error: 'Le CIC est réservé aux comptes opérationnels.' });
    req.cicAgent = user;
    next();
  });

  function readCalls() {
    try {
      const calls = JSON.parse(fs.readFileSync(callsFile, 'utf8'));
      if (!Array.isArray(calls)) throw new Error('Journal CIC invalide.');
      return calls;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function writeCalls(calls) {
    const temporary = `${callsFile}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(calls), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, callsFile);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  api.get('/calls', (req, res) => {
    const agent = req.cicAgent;
    const role = appAccess(agent, 'phenix').role;
    const canReadServiceJournal = ['admin', 'superviseur'].includes(role) && ['admin', 'superviseur'].includes(normalizedRole(agent.role));
    const end = req.query.before;
    if (end !== undefined && (typeof end !== 'string' || !UUID.test(end))) {
      return res.status(400).json({ error: 'Repère de pagination invalide.' });
    }
    const visible = readCalls().filter(call => canReadServiceJournal || call.createdBy.id === agent.id);
    const offset = end ? visible.findIndex(call => call.id === end) + 1 : 0;
    if (end && offset === 0) return res.status(404).json({ error: 'Repère introuvable. Actualisez le journal.' });
    const calls = visible.slice(offset, offset + PAGE_SIZE);
    res.json({
      agent: agent.displayName || agent.login,
      agentId: agent.id,
      csrfToken: req.session.csrfToken,
      calls,
      next: visible.length > offset + PAGE_SIZE ? calls.at(-1).id : null
    });
  });

  api.post('/calls', (req, res) => {
    const body = req.body || {};
    if (typeof body.requestId !== 'string' || !UUID.test(body.requestId)) {
      return res.status(400).json({ error: 'Identifiant d’appel invalide.' });
    }
    let fields;
    try {
      fields = validateFields(body);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const received = new Date(typeof body.receivedAt === 'string' ? body.receivedAt : NaN);
    const now = new Date();
    if (!Number.isFinite(received.getTime()) || received.getTime() > now.getTime() + 5 * 60 * 1000) {
      return res.status(400).json({ error: 'Horodatage de l’appel invalide.' });
    }
    const agent = req.cicAgent;
    const calls = readCalls();
    const existing = calls.find(call => call.requestId === body.requestId && call.createdBy.id === agent.id);
    if (existing) {
      if (Object.keys(fields).some(key => existing[key] !== fields[key]) || existing.receivedAt !== received.toISOString()) {
        return res.status(409).json({ error: 'Cet appel a déjà été validé. Consultez le journal.' });
      }
      return res.json({ call: existing });
    }

    const call = {
      id: randomUUID(),
      requestId: body.requestId,
      ...fields,
      receivedAt: received.toISOString(),
      validatedAt: now.toISOString(),
      createdBy: { id: agent.id, name: agent.displayName || agent.login }
    };
    writeCalls([call, ...calls]);
    res.status(201).json({ call });
  });
}

module.exports = { canUseCic, mountCic };
