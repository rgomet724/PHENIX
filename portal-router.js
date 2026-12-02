'use strict';

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { isPhenixAppUrl } = require('./app-navigation');
const { defaultPortalCatalog, normalizePortalCatalog, portalDataDirectory } = require('./portal-catalog');
const { appAccess, appearanceFor, loadAdminConfig, passwordMinLength, policyForUser, portalAppAllowed } = require('./central-config');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_LOGO_SIZE = 400 * 1024;
const VERSION = '2.2.1-arretes-sso';

function safeEqual(a, b) {
  const aa = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => err ? reject(err) : resolve(key));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await scrypt(password, salt);
  return `scrypt$${salt}$${key.toString('hex')}`;
}

async function verifyPassword(password, encoded) {
  try {
    const [algo, salt, hashHex] = String(encoded || '').split('$');
    if (algo !== 'scrypt' || !salt || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = await scrypt(password, salt);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function validateLogoData(value) {
  if (!value) return { ok: true, value: '' };
  const match = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=]+)$/.exec(String(value));
  if (!match) return { ok: false, message: 'Format de logo non pris en charge.' };
  try {
    const decoded = Buffer.from(match[2], 'base64');
    if (decoded.length > MAX_LOGO_SIZE) return { ok: false, message: 'Le logo doit faire moins de 400 Ko.' };
    return { ok: true, value: String(value) };
  } catch {
    return { ok: false, message: 'Logo invalide.' };
  }
}

function validAppUrl(value) {
  const raw = String(value || '').trim();
  if (raw.startsWith('/') && !raw.startsWith('//')) return true;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

const PHENIX_PASSWORD_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

function normalizePhenixRole(role) {
  return String(role || '').trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function argosRoleFromPhenix(role) {
  const normalized = normalizePhenixRole(role);
  if (normalized === 'admin' || normalized === 'administrateur') return 'admin';
  if (normalized === 'superviseur' || normalized === 'operateur') return 'user';
  return null;
}

function phenixPasswordExpired(user) {
  if (!user) return true;
  if (normalizePhenixRole(user.role) === 'dashboard') return false;
  if (user.mustChangePassword) return true;
  if (!user.passwordChangedAt) return true;
  const changed = new Date(user.passwordChangedAt).getTime();
  return !Number.isFinite(changed) || (Date.now() - changed) >= PHENIX_PASSWORD_MAX_AGE_MS;
}

function mountPortal(app, deps = {}) {
  const IS_PROD = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  const ADMIN_LOGIN = String(process.env.PORTAL_ADMIN_LOGIN || 'admin').trim() || 'admin';
  const ADMIN_PASSWORD = String(process.env.PORTAL_ADMIN_PASSWORD || '');
  const ADMIN_NAME = String(process.env.PORTAL_ADMIN_NAME || 'Administrateur').trim() || 'Administrateur';
  const ENV_SECRET = String(process.env.SESSION_SECRET || '');
  const TOKEN_SECRET = ENV_SECRET.length >= 32 ? ENV_SECRET : crypto.randomBytes(48).toString('base64url');
  const PORTAL_DIR = path.join(__dirname, 'portail');
  const DATA_DIR = portalDataDirectory();
  const DB_FILE = path.join(DATA_DIR, 'portal.json');
  const PHENIX_DB_FILE = String(process.env.PHENIX_DATA_FILE || '/var/data/data.json').trim() || '/var/data/data.json';

  function loadPhenixUsers(readData = () => JSON.parse(fs.readFileSync(PHENIX_DB_FILE, 'utf8'))) {
    try {
      if (!fs.existsSync(PHENIX_DB_FILE)) return { ok: false, users: [], error: `Base PHENIX introuvable: ${PHENIX_DB_FILE}` };
      const data = readData();
      return { ok: true, data, users: Array.isArray(data.users) ? data.users : [], error: '' };
    } catch (err) {
      console.error('[PORTAIL] Lecture comptes PHENIX impossible:', err.message);
      return { ok: false, users: [], error: err.message };
    }
  }

  if (IS_PROD && ENV_SECRET.length < 32) console.warn('[PORTAIL] SESSION_SECRET absent ou trop court : jetons invalidés au redémarrage.');
  if (IS_PROD && !ADMIN_PASSWORD) console.warn('[PORTAIL] PORTAL_ADMIN_PASSWORD absent : connexion admin indisponible.');

  function defaultData() {
    return defaultPortalCatalog({ syrius: appearanceFor('syrius') });
  }

  function loadData() {
    const base = defaultData();
    try {
      if (!fs.existsSync(DB_FILE)) return base;
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      return normalizePortalCatalog({
        ...parsed,
        users: Array.isArray(parsed.users) ? parsed.users : [],
        categories: Array.isArray(parsed.categories) ? parsed.categories : base.categories,
        apps: Array.isArray(parsed.apps) ? parsed.apps : base.apps
      }, { syrius: appearanceFor('syrius') });
    } catch (err) {
      console.error('[PORTAIL] Lecture portal.json impossible:', err.message);
      return base;
    }
  }

  function saveData(data) {
    const tmp = `${DB_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, DB_FILE);
  }

  function signToken(user) {
    const now = Date.now();
    const payload = Buffer.from(JSON.stringify({
      sub: user.id, login: user.login, name: user.name, role: user.role,
      source: user.source || 'ARGOS', phenixRole: user.phenixRole || '',
      app: user.app || 'argos',
      iat: now, exp: now + TOKEN_TTL_MS
    }), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
    return `v1.${payload}.${sig}`;
  }

  function verifyToken(token) {
    try {
      const [version, payload, sig] = String(token || '').split('.');
      if (version !== 'v1' || !payload || !sig) return null;
      const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
      if (!safeEqual(expected, sig)) return null;
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!parsed.exp || parsed.exp < Date.now() || !parsed.sub || !parsed.login || !parsed.role) return null;
      return {
        id: parsed.sub,
        login: parsed.login,
        name: parsed.name || parsed.login,
        role: parsed.role === 'admin' ? 'admin' : 'user',
        source: parsed.source || 'ARGOS',
        phenixRole: parsed.phenixRole || '',
        app: parsed.app || 'argos'
      };
    } catch {
      return null;
    }
  }

  function parseCookies(header) {
    const out = {};
    for (const part of String(header || '').split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const key = part.slice(0, i).trim();
      const value = part.slice(i + 1).trim();
      if (key) {
        try { out[key] = decodeURIComponent(value); } catch { out[key] = value; }
      }
    }
    return out;
  }

  function tokenFromRequest(req) {
    const auth = String(req.headers.authorization || '');
    if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
    return parseCookies(req.headers.cookie).pm_portal_auth || '';
  }

  function csrfForToken(token) {
    return crypto.createHmac('sha256', TOKEN_SECRET).update('portal-csrf:' + token).digest('base64url');
  }

  function resolveTokenUser(token) {
    const user = verifyToken(token);
    if (!user) return null;

    if (user.source === 'PHENIX') {
      const phenix = loadPhenixUsers();
      if (!phenix.ok) return null;
      const rawId = String(user.id || '').startsWith('phenix:') ? String(user.id).slice(7) : String(user.id || '');
      const stored = phenix.users.find(u => String(u.id) === rawId);
      if (!stored) return null;

      const access = appAccess(stored, user.app || 'argos');
      if (!access.enabled || phenixPasswordExpired(stored)) return null;

      return {
        ...user,
        login: stored.login,
        name: stored.displayName || stored.login,
        role: access.role,
        phenixRole: normalizePhenixRole(stored.role)
      };
    }

    return user;
  }

  function currentUser(req) {
    return resolveTokenUser(tokenFromRequest(req));
  }

  const usedArretesTokens = new Map();
  function signArretesSsoToken(user) {
    const now = Date.now();
    const payload = Buffer.from(JSON.stringify({
      aud: 'arretes-municipaux',
      sub: user.id,
      login: user.login,
      name: user.name,
      role: user.role,
      source: user.source || 'ARGOS',
      phenixRole: user.phenixRole || '',
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + 45 * 1000
    }), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(`arretes.${payload}`).digest('base64url');
    return `a1.${payload}.${sig}`;
  }

  function consumeArretesSsoToken(token) {
    try {
      const [version, payload, sig] = String(token || '').split('.');
      if (version !== 'a1' || !payload || !sig) return null;
      const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(`arretes.${payload}`).digest('base64url');
      if (!safeEqual(expected, sig)) return null;
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (parsed.aud !== 'arretes-municipaux' || !parsed.jti || !parsed.exp || parsed.exp < Date.now()) return null;
      if (usedArretesTokens.has(parsed.jti)) return null;
      usedArretesTokens.set(parsed.jti, parsed.exp);
      for (const [jti, expiresAt] of usedArretesTokens) if (expiresAt < Date.now()) usedArretesTokens.delete(jti);
      return resolveTokenUser(signToken({
        id: parsed.sub,
        login: parsed.login,
        name: parsed.name,
        role: parsed.role,
        source: parsed.source,
        phenixRole: parsed.phenixRole,
        app: 'arretes'
      }));
    } catch {
      return null;
    }
  }
  function isSecure(req) { return IS_PROD || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https'; }
  function cookie(req, token, maxAge = Math.floor(TOKEN_TTL_MS / 1000)) {
    const parts = [`pm_portal_auth=${encodeURIComponent(token)}`, 'Path=/portail', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
    if (isSecure(req)) parts.push('Secure');
    return parts.join('; ');
  }

  function requireLogin(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Authentification requise.' });
    req.portalUser = user;
    next();
  }

  function requireAdmin(req, res, next) {
    requireLogin(req, res, () => {
      if (req.portalUser.role !== 'admin') return res.status(403).json({ error: 'ADMIN_REQUIRED', message: 'Droits administrateur requis.' });
      next();
    });
  }

  const attempts = new Map();
  function loginAllowed(req) {
    const key = String(req.ip || req.socket.remoteAddress || 'unknown');
    const now = Date.now(), windowMs = 15 * 60 * 1000, max = 25;
    const state = attempts.get(key);
    if (!state || state.resetAt <= now) {
      attempts.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    state.count += 1;
    return state.count <= max;
  }

  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, max-age=0');
    next();
  });

  router.post('/sso/phenix', (req, res) => {
    const token = parseCookies(req.headers.cookie).pm_portal_auth;
    const user = token && resolveTokenUser(token);
    if (!user) {
      return res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Reconnectez-vous à ARGOS pour ouvrir PHENIX.' });
    }
    if (!safeEqual(req.get('x-portal-csrf'), csrfForToken(token))) {
      return res.status(403).json({ error: 'CSRF_INVALID', message: 'Jeton de sécurité invalide. Rechargez la page.' });
    }
    if (user.app !== 'argos' || user.source !== 'PHENIX') {
      return res.status(403).json({ error: 'PHENIX_ACCOUNT_REQUIRED', message: 'Ce compte ARGOS n’est pas associé à un compte PHENIX.' });
    }
    const account = deps.loadPhenix().users.find(candidate => `phenix:${candidate.id}` === user.id);
    const config = loadAdminConfig();
    if (!appAccess(account, 'phenix', config).enabled || !portalAppAllowed(account, 'app-phenix', config)) {
      return res.status(403).json({ error: 'PHENIX_ACCESS_DISABLED', message: 'Votre compte n’est pas autorisé à ouvrir PHENIX depuis ARGOS.' });
    }
    deps.openPhenixSession(req, res, account, 'Connexion via ARGOS');
  });

  // Le renouvellement avant connexion vérifie le mot de passe actuel. Avec une
  // session valide, il exige aussi le même jeton CSRF que les autres mutations.
  router.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) ||
        ['/login', '/password-reset/request'].includes(req.path)) return next();
    const token = tokenFromRequest(req);
    const user = token && resolveTokenUser(token);
    if (req.path === '/password' && !user) return next();
    if (!user ||
        !safeEqual(req.get('x-portal-csrf'), csrfForToken(token))) {
      return res.status(403).json({ error: 'CSRF_INVALID', message: 'Jeton de sécurité invalide. Rechargez la page.' });
    }
    next();
  });

  router.get('/healthz', (_req, res) => {
    // La sonde publique ne doit divulguer ni chemins serveur, ni comptes,
    // ni informations sur la configuration de l'authentification.
    res.json({ ok: true, service: 'argos-portail', version: VERSION });
  });

  router.get('/me', (req, res) => {
    const token = tokenFromRequest(req);
    const user = resolveTokenUser(token);
    res.json({ user: user || null, csrfToken: user ? csrfForToken(token) : null });
  });

  // Les demandes ARGOS arrivent dans la même file d’administration que celles de PHENIX.
  router.post('/password-reset/request', deps.passwordResetLimiter || ((req, res, next) => next()), (req, res, next) => {
    if (typeof deps.requestPasswordReset !== 'function') return res.status(503).json({ error: 'Le service de récupération est indisponible. Contactez un administrateur.' });
    try { deps.requestPasswordReset(req, res); } catch (error) { next(error); }
  });

  function authenticateCredentials(req, res, next) {
    if (!loginAllowed(req)) return res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: 'Trop de tentatives. Réessayez dans quelques minutes.' });
    const login = String(req.body?.login || '').trim();
    const password = req.body?.password;
    if (!login || typeof password !== 'string' || !password) return res.status(400).json({ error: 'MISSING_CREDENTIALS', message: 'Identifiant et mot de passe requis.' });

    const loginNorm = login.toLocaleLowerCase('fr-FR');
    const envAdminMatches = loginNorm === ADMIN_LOGIN.toLocaleLowerCase('fr-FR');
    if (envAdminMatches && ADMIN_PASSWORD && safeEqual(password, ADMIN_PASSWORD)) {
      req.portalUser = { id: 'env-admin', login: ADMIN_LOGIN, name: ADMIN_NAME, role: 'admin', source: 'Render', phenixRole: '' };
      return next();
    }

    const phenix = loadPhenixUsers(req.route.path === '/password' ? deps.loadPhenix : undefined);
    if (!phenix.ok) {
      return res.status(503).json({ error: 'PHENIX_ACCOUNTS_UNAVAILABLE', message: 'Les comptes sont momentanément indisponibles. Réessayez dans quelques instants.' });
    }
    const stored = phenix.users.find(u => String(u.login || '') === login)
      || phenix.users.find(u => String(u.login || '').toLocaleLowerCase('fr-FR') === loginNorm);
    if (!stored?.passwordHash || !bcrypt.compareSync(password, stored.passwordHash)) {
      return res.status(401).json({ error: 'BAD_CREDENTIALS', message: 'Identifiant ou mot de passe incorrect.' });
    }
    const access = appAccess(stored, 'argos');
    if (!access.enabled) {
      return res.status(403).json({ error: 'ARGOS_ACCESS_DISABLED', message: 'Ce compte n’est pas autorisé à accéder à ARGOS.' });
    }

    res.locals.account = stored;
    res.locals.accountData = phenix.data;
    req.portalUser = {
      id: `phenix:${stored.id}`, login: stored.login, name: stored.displayName || stored.login,
      role: access.role, source: 'PHENIX', phenixRole: normalizePhenixRole(stored.role), app: 'argos'
    };
    next();
  }

  function openSession(req, res) {
    const user = req.portalUser;
    const token = signToken(user);
    console.log(`[PORTAIL] Connexion ARGOS réussie: ${user.login} (${user.source}/${user.role})`);
    res.set('Set-Cookie', cookie(req, token));
    res.json({ ok: true, user, csrfToken: csrfForToken(token) });
  }

  router.post('/login', authenticateCredentials, (req, res) => {
    if (res.locals.account && phenixPasswordExpired(res.locals.account)) {
      return res.status(428).json({
        error: 'PASSWORD_CHANGE_REQUIRED', passwordMinLength: passwordMinLength(),
        message: 'Choisissez un nouveau mot de passe pour accéder à ARGOS.'
      });
    }
    openSession(req, res);
  });

  router.post('/password', authenticateCredentials, (req, res) => {
    const { account, accountData } = res.locals;
    if (!account) return res.status(403).json({ error: 'Le mot de passe de ce compte technique est géré par l’hébergeur.' });
    const error = deps.changeOwnPassword(accountData, account, req, req.body.newPassword, 'Changement de mot de passe depuis ARGOS');
    if (error) return res.status(400).json({ error });
    openSession(req, res);
  });

  router.post('/logout', (req, res) => {
    res.set('Set-Cookie', cookie(req, '', 0));
    res.json({ ok: true });
  });

  router.get('/portal', requireLogin, (req, res) => {
    const data = loadData();
    const config = loadAdminConfig();
    const categories = [...data.categories].sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || String(a.name).localeCompare(String(b.name), 'fr'));
    let apps = [...data.apps];
    if (req.portalUser.source === 'PHENIX') {
      const phenix = loadPhenixUsers();
      const rawId = String(req.portalUser.id || '').replace(/^phenix:/, '');
      const stored = phenix.users.find(user => String(user.id) === rawId);
      if (stored) {
        apps = apps.filter(item => {
          if (!portalAppAllowed(stored, item.id, config)) return false;
          const url = String(item.url || '');
          if ((item.id === 'app-phenix' || isPhenixAppUrl(url)) && !appAccess(stored, 'phenix', config).enabled) return false;
          if ((item.id === 'app-atlas' || url.startsWith('/portail/atlas')) && !appAccess(stored, 'atlas', config).enabled) return false;
          if ((item.id === 'app-arretes' || url.startsWith('/arretes') || url.includes('arretes-municipaux')) && !appAccess(stored, 'arretes', config).enabled) return false;
          if ((item.id === 'app-syrius' || url.startsWith('/syrius')) && !appAccess(stored, 'syrius', config).enabled) return false;
          if ((item.id === 'app-dashboard' || /^\/dashboard(?:\/|$)/.test(url)) && !appAccess(stored, 'dashboard', config).enabled) return false;
          return true;
        });
      }
    }
    apps.sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || String(a.name).localeCompare(String(b.name), 'fr'));
    res.json({ categories, apps, user: req.portalUser, appearance: appearanceFor('argos', config), passwordMinLength: config.security.passwordMinLength });
  });

  router.get('/admin/users', requireAdmin, (req, res) => {
    const phenix = loadPhenixUsers();
    const users = [
      {
        id: 'env-admin',
        login: ADMIN_LOGIN,
        name: ADMIN_NAME,
        role: 'admin',
        protected: true,
        source: 'Render',
        phenixRole: '',
        accessEnabled: true
      }
    ];

    if (phenix.ok) {
      for (const u of phenix.users) {
        const access = appAccess(u, 'argos');
        users.push({
          id: `phenix:${u.id}`,
          login: u.login,
          name: u.displayName || u.login,
          role: access.role || 'user',
          protected: true,
          source: 'PHENIX',
          phenixRole: normalizePhenixRole(u.role),
          accessEnabled: Boolean(access.enabled),
          passwordChangeRequired: access.enabled ? phenixPasswordExpired(u) : false,
          access: policyForUser(u)
        });
      }
    }

    res.json({
      users,
      accountSource: 'PHENIX',
      phenixAvailable: phenix.ok,
      message: phenix.ok
        ? 'Les comptes ARGOS sont gérés depuis PHENIX.'
        : 'Impossible de lire les comptes PHENIX.'
    });
  });

  function accountsManagedByPhenix(req, res) {
    return res.status(409).json({
      error: 'ACCOUNTS_MANAGED_BY_PHENIX',
      message: 'Les comptes ARGOS sont gérés dans PHENIX. Créez, modifiez ou supprimez le compte depuis PHENIX.'
    });
  }

  router.post('/admin/users', requireAdmin, accountsManagedByPhenix);
  router.post('/admin/users/:id/password', requireAdmin, accountsManagedByPhenix);
  router.delete('/admin/users/:id', requireAdmin, accountsManagedByPhenix);

  router.post('/admin/categories', requireAdmin, (req, res) => {
    const data = loadData();
    const id = String(req.body?.id || '').trim();
    const name = String(req.body?.name || '').trim();
    const order = Number.isFinite(Number(req.body?.order)) ? Number(req.body.order) : 10;
    if (!name) return res.status(400).json({ error: 'NAME_REQUIRED', message: 'Le nom de la catégorie est requis.' });
    if (id) {
      const category = data.categories.find(c => c.id === id);
      if (!category) return res.status(404).json({ error: 'NOT_FOUND', message: 'Catégorie introuvable.' });
      category.name = name; category.order = order;
    } else data.categories.push({ id: crypto.randomUUID(), name, order });
    saveData(data); res.json({ ok: true });
  });

  router.delete('/admin/categories/:id', requireAdmin, (req, res) => {
    const data = loadData();
    if (!data.categories.some(c => c.id === req.params.id)) return res.status(404).json({ error: 'NOT_FOUND', message: 'Catégorie introuvable.' });
    data.categories = data.categories.filter(c => c.id !== req.params.id);
    data.apps = data.apps.filter(a => a.categoryId !== req.params.id);
    saveData(data); res.json({ ok: true });
  });

  router.post('/admin/apps', requireAdmin, (req, res) => {
    const data = loadData();
    const id = String(req.body?.id || '').trim();
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    const url = String(req.body?.url || '').trim();
    const categoryId = String(req.body?.categoryId || '').trim();
    const order = Number.isFinite(Number(req.body?.order)) ? Number(req.body.order) : 10;
    const accentColor = /^#[0-9a-f]{6}$/i.test(String(req.body?.accentColor || '')) ? String(req.body.accentColor).toLowerCase() : '#0878df';
    if (!name || !url || !categoryId) return res.status(400).json({ error: 'MISSING_FIELDS', message: 'Nom, lien et catégorie requis.' });
    if (!validAppUrl(url)) return res.status(400).json({ error: 'INVALID_URL', message: 'Lien invalide.' });
    if (!data.categories.some(c => c.id === categoryId)) return res.status(400).json({ error: 'INVALID_CATEGORY', message: 'Catégorie invalide.' });
    let logoData = null;
    if (req.body?.logoData) {
      const validated = validateLogoData(req.body.logoData);
      if (!validated.ok) return res.status(400).json({ error: 'INVALID_LOGO', message: validated.message });
      logoData = validated.value;
    }
    if (id) {
      const target = data.apps.find(a => a.id === id);
      if (!target) return res.status(404).json({ error: 'NOT_FOUND', message: 'Application introuvable.' });
      Object.assign(target, { name, description, url, categoryId, order, accentColor });
      if (target.followAppearance) target.followAppearance = false;
      if (logoData) target.logoData = logoData;
      if (req.body?.removeLogo === true) target.logoData = '';
    } else data.apps.push({ id: crypto.randomUUID(), categoryId, name, description, url, logoData: logoData || '', accentColor, order });
    saveData(data); res.json({ ok: true });
  });

  router.delete('/admin/apps/:id', requireAdmin, (req, res) => {
    const data = loadData();
    if (!data.apps.some(a => a.id === req.params.id)) return res.status(404).json({ error: 'NOT_FOUND', message: 'Application introuvable.' });
    data.apps = data.apps.filter(a => a.id !== req.params.id);
    saveData(data); res.json({ ok: true });
  });

  app.use('/portail/api', router);

  app.get('/portail/sso/arretes-municipaux', requireLogin, (req, res) => {
    const token = signArretesSsoToken(req.portalUser);
    res.redirect(303, `/arretes/sso/consume?token=${encodeURIComponent(token)}`);
  });

  const { mountArretes } = require('./arretes-router');
  mountArretes(app, {
    consumeSsoToken: consumeArretesSsoToken,
    issueSessionToken: signToken,
    verifySessionToken: resolveTokenUser,
    getAppearance: () => appearanceFor('arretes')
  });

  // Regex stricte : /portail uniquement. Une route Express en chaîne accepte aussi
  // la barre finale par défaut, ce qui créait une boucle /portail/ -> /portail/.
  app.get(/^\/portail$/, (req, res) => res.redirect(302, '/portail/'));
  app.use('/portail', express.static(PORTAL_DIR, {
    etag: true,
    maxAge: 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html') || filePath.endsWith('.js')) res.setHeader('Cache-Control', 'no-store, max-age=0');
    }
  }));
  app.get('/portail/*', (req, res) => res.sendFile(path.join(PORTAL_DIR, 'index.html')));

  console.log(`[PORTAIL] ARGOS disponible sur /portail/ — comptes: PHENIX (${PHENIX_DB_FILE}) — données portail: ${DB_FILE}`);
}

module.exports = { mountPortal };


