'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const bcrypt = require('bcryptjs');
const { createHash } = require('node:crypto');

test('Intégration avec le serveur PHENIX, le portail ARGOS et l’administration centrale', async t => {
  const root = path.resolve(__dirname, '..');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'syrius-server-test-'));
  const temporaryPassword = 'temporary-integration-only';
  const agent = { id: 'agent', login: 'agent', displayName: 'Agent de test', role: 'operateur', passwordHash: bcrypt.hashSync(temporaryPassword, 4), mustChangePassword: true };
  fs.writeFileSync(path.join(directory, 'data.json'), JSON.stringify({
    users: [
      { id: 'integration-admin', login: 'integration-admin', role: 'admin', displayName: 'Administration test', passwordHash: bcrypt.hashSync('integration-test-only', 4), passwordChangedAt: new Date().toISOString() },
      agent,
      { ...agent, id: 'sso', login: 'sso', mustChangePassword: false, passwordChangedAt: new Date().toISOString() },
      { ...agent, id: 'expired', login: 'expired', mustChangePassword: false, passwordChangedAt: '2000-01-01T00:00:00Z' },
      { ...agent, id: 'disabled', login: 'disabled' }
    ],
    events: [{ id: 'integration-event', title: 'Test uniquement' }]
  }));
  fs.writeFileSync(path.join(directory, 'admin.json'), JSON.stringify({
    security: { passwordMinLength: 12 },
    userPolicies: { agent: { phenix: { enabled: false } }, disabled: { argos: { enabled: false } }, sso: { argos: { role: 'admin' } } }
  }));
  fs.writeFileSync(path.join(directory, 'portal.json'), JSON.stringify({
    schemaVersion: 2, users: [], categories: [{ id: 'cat-operationnel', name: 'Opérationnel', order: 10 }],
    apps: [{ id: 'app-phenix', name: 'PHENIX', categoryId: 'cat-operationnel', url: '/', order: 10 }]
  }));
  const reservation = net.createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const geocodingQueries = [];
  const geocoder = createServer((req, res) => {
    const query = new URL(req.url, 'http://localhost').searchParams;
    geocodingQueries.push(query);
    const features = [
      { properties: { label: '3 Rue du Test 71100 Saint-Rémy', citycode: '71475' }, geometry: { coordinates: [4.835, 46.767] } },
      { properties: { label: '3 Rue du Test 71100 Chalon-sur-Saône', citycode: '71076' }, geometry: { coordinates: [4.854, 46.781] } }
    ];
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ features: query.get('q') === 'Saint-Rémy' ? [features[0]] : features }));
  });
  await new Promise(resolve => geocoder.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => geocoder.close(resolve)));
  const child = spawn(process.execPath, ['server.js'], { cwd: root, env: {
    ...process.env, NODE_ENV: 'development', RENDER: 'false', PORT: String(port),
    SESSION_SECRET: 'isolated-integration-test-not-production-2026',
    PORTAL_ADMIN_LOGIN: 'sso', PORTAL_ADMIN_PASSWORD: 'technical-integration-only',
    PHENIX_DATA_FILE: path.join(directory, 'data.json'), CENTRAL_ADMIN_DATA_FILE: path.join(directory, 'admin.json'),
    SYRIUS_DATA_FILE: path.join(directory, 'syrius.json'), PORTAL_DATA_DIR: directory,
    ATLAS_DATA_DIR: directory, ARRETES_DATA_DIR: path.join(directory, 'arretes'), AUTO_REFRESH_STREETS: 'false',
    BAN_GEOCODING_URL: `http://127.0.0.1:${geocoder.address().port}/search`
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Démarrage impossible : ${output}`)), 5000);
    child.stdout.on('data', chunk => { output += chunk; if (output.includes('PHENIX sécurisé prêt')) { clearTimeout(timer); resolve(); } });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Serveur arrêté (${code}) : ${output}`)); });
  });
  const origin = `http://127.0.0.1:${port}`;
  await t.test('Renouvellement dans ARGOS avec un compte privé d’accès à PHENIX', async () => {
    const post = (url, body, headers = {}) => fetch(origin + url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
    });
    const credentials = { login: 'AGENT', password: temporaryPassword };
    const nextPassword = 'new-integration-only';
    const loginUrl = '/portail/api/login', changeUrl = '/portail/api/password';
    for (const login of ['AGENT', 'expired']) {
      const required = await post(loginUrl, { ...credentials, login });
      assert.equal(required.status, 428);
      assert.equal(required.headers.get('set-cookie'), null);
      const result = await required.json();
      assert.equal(result.error, 'PASSWORD_CHANGE_REQUIRED');
      assert.equal(result.passwordMinLength, 12);
    }
    assert.equal((await fetch(origin + '/portail/api/portal')).status, 401);
    const change = { ...credentials, newPassword: nextPassword };
    assert.equal((await post(changeUrl, { ...change, password: 'incorrect' })).status, 401);
    assert.equal((await post(changeUrl, { ...change, login: 'disabled' })).status, 403);
    assert.equal((await post(changeUrl, change, { origin: 'https://outside.example' })).status, 403);
    for (const newPassword of ['trop-court', temporaryPassword, 'é'.repeat(37)]) {
      assert.equal((await post(changeUrl, { ...change, newPassword })).status, 400);
    }
    const changed = await post(changeUrl, change);
    assert.equal(changed.status, 200);
    const cookie = changed.headers.get('set-cookie').split(';')[0];
    const session = await changed.json();
    assert.equal(session.user.login, 'agent');
    assert.ok(session.csrfToken);
    assert.equal((await fetch(origin + '/portail/api/portal', { headers: { cookie } })).status, 200);
    assert.equal((await post(changeUrl, { ...change, password: nextPassword, newPassword: temporaryPassword }, { cookie })).status, 403);
    assert.equal((await post(loginUrl, credentials)).status, 401);
    assert.equal((await post(loginUrl, { login: 'agent', password: nextPassword })).status, 200);
    assert.equal((await post('/api/login', { login: 'agent', password: nextPassword })).status, 403);
    const denied = await post('/portail/api/sso/phenix', {}, { cookie, 'x-portal-csrf': session.csrfToken });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('set-cookie'), null);
    const data = JSON.parse(fs.readFileSync(path.join(directory, 'data.json'), 'utf8'));
    const saved = data.users.find(user => user.id === 'agent');
    assert.equal(saved.mustChangePassword, false);
    assert.ok(Number.isFinite(Date.parse(saved.passwordChangedAt)));
    assert.ok(bcrypt.compareSync(nextPassword, saved.passwordHash));
    assert.equal(data.logs.filter(log => log.userId === 'agent' && log.msg === 'Changement de mot de passe depuis ARGOS').length, 1);
  });
  await t.test('La session ARGOS ouvre PHENIX avec les droits du compte PHENIX', async () => {
    const signIn = async password => {
      const response = await fetch(origin + '/portail/api/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ login: 'sso', password })
      });
      assert.equal(response.status, 200);
      return { cookie: response.headers.get('set-cookie').split(';')[0], session: await response.json() };
    };
    const exchange = headers => fetch(origin + '/portail/api/sso/phenix', { method: 'POST', headers });
    const { cookie, session } = await signIn(temporaryPassword);
    assert.equal(session.user.role, 'admin');
    assert.equal((await exchange({})).status, 401);
    assert.equal((await exchange({ cookie })).status, 403);
    const headers = { cookie, 'x-portal-csrf': session.csrfToken };
    assert.equal((await exchange({ ...headers, origin: 'https://outside.example' })).status, 403);
    const response = await exchange(headers);
    assert.equal(response.status, 200);
    const phenixCookie = response.headers.get('set-cookie').split(';')[0];
    assert.match(phenixCookie, /^phenix\.sid=/);
    const phenix = await response.json();
    assert.equal(phenix.user.id, 'sso');
    assert.equal(phenix.user.role, 'operateur');
    assert.ok(phenix.csrfToken && phenix.csrfToken !== session.csrfToken);
    const dataResponse = await fetch(origin + '/api/data', { headers: { cookie: phenixCookie } });
    assert.equal(dataResponse.status, 200);
    const data = await dataResponse.json();
    assert.equal(data.user.id, 'sso');
    assert.ok(data.logs.some(log => log.msg === 'Connexion via ARGOS' && log.userId === 'sso'));

    const renewed = await exchange({ ...headers, cookie: cookie + '; ' + phenixCookie });
    assert.equal(renewed.status, 200);
    assert.notEqual(renewed.headers.get('set-cookie').split(';')[0], phenixCookie);
    assert.equal((await fetch(origin + '/api/data', { headers: { cookie: phenixCookie } })).status, 401);

    const technical = await signIn('technical-integration-only');
    const denied = await exchange({ cookie: technical.cookie, 'x-portal-csrf': technical.session.csrfToken });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('set-cookie'), null);
  });
  const home = await fetch(`${origin}/`);
  assert.equal(home.status, 200);
  assert.equal(home.url, `${origin}/`, 'ARGOS reste affiché à la racine');
  const homeHtml = await home.text();
  assert.match(homeHtml, /<title>.*ARGOS/i);
  assert.match(homeHtml, /id="forgotPasswordBtn"/);
  assert.match(homeHtml, /\/security-badge\.js/);
  assert.match(await (await fetch(`${origin}/security-badge.js`)).text(), /showAnssiBadge/);
  assert.match(await (await fetch(`${origin}/security-badge.css`)).text(), /phenix-anssi-badge/);
  const badgeImage = await fetch(`${origin}/security-badge.webp`);
  assert.equal(badgeImage.status, 200);
  assert.match(badgeImage.headers.get('content-type'), /image\/webp/);
  assert.ok((await badgeImage.arrayBuffer()).byteLength > 1000);
  assert.match(home.headers.get('cache-control'), /no-store/);
  assert.match(await (await fetch(`${origin}/portail/`)).text(), /<title>.*ARGOS/i);
  const phenixRedirect = await fetch(`${origin}/phenix?mode=test`, { redirect: 'manual' });
  assert.equal(phenixRedirect.status, 302);
  assert.equal(phenixRedirect.headers.get('location'), '/phenix/?mode=test');
  const phenix = await fetch(`${origin}/phenix/`);
  assert.equal(phenix.status, 200);
  const phenixHtml = await phenix.text();
  assert.match(phenixHtml, /<title>PHENIX<\/title>/);
  assert.match(phenixHtml, /id="argosLoginOption"[^>]+href="\/portail\/\?connexion=phenix"/);
  assert.match(phenixHtml, /\/phenix\/argos-login\.css/);
  assert.equal((await fetch(`${origin}/phenix/argos-login.css`)).status, 200);
  assert.match(phenixHtml, /\/phenix\/crew-address\.css/);
  assert.match(phenixHtml, /\/phenix\/crew-address\.js/);
  assert.match(phenixHtml, /\/phenix\/crew-map\.js/);
  assert.match(phenixHtml, /\/security-badge\.js/);
  assert.equal((await fetch(`${origin}/phenix/crew-address.js`)).status, 200);
  assert.match(phenix.headers.get('content-security-policy'), /img-src[^;]*https:\/\/tile\.openstreetmap\.org[^;]*https:\/\/data\.geopf\.fr/);
  assert.equal((await fetch(`${origin}/phenix/leaflet/leaflet.js`)).status, 200);
  const phenixManifest = await (await fetch(`${origin}/manifest.json`)).json();
  assert.equal(phenixManifest.start_url, '/phenix/');
  assert.equal(phenixManifest.scope, '/phenix/');
  assert.equal((await fetch(`${origin}/admin-theme.js`)).status, 200);
  const dashboardHtml = await (await fetch(`${origin}/dashboard/`)).text();
  assert.match(dashboardHtml, /\/dashboard\/pages\.js/);
  assert.match(dashboardHtml, /\/security-badge\.js/);
  assert.match(await (await fetch(`${origin}/syrius/`)).text(), /\/security-badge\.js/);
  assert.equal((await fetch(`${origin}/dashboard/api/state`)).status, 401);
  const login = await fetch(`${origin}/syrius/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'integration-admin', password: 'integration-test-only' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const status = await fetch(`${origin}/api/status`, { headers: { cookie } });
  const sessionStatus = await status.json();
  assert.equal(sessionStatus.user.id, 'integration-admin');
  await t.test('La recherche d’adresses exclut les autres communes, même avec le même code postal', async () => {
    const search = async q => {
      const response = await fetch(`${origin}/api/addresses?${new URLSearchParams({ q })}`, { headers: { cookie } });
      assert.equal(response.status, 200);
      return (await response.json()).addresses;
    };
    const results = await search('Rue du Test');
    assert.deepEqual(results.map(item => item.label), ['3 Rue du Test 71100 Chalon-sur-Saône']);
    assert.equal(results[0].location.cityCode, '71076');
    assert.deepEqual(await search('Saint-Rémy'), []);
    assert.deepEqual(geocodingQueries.map(query => query.get('citycode')), ['71076', '71076']);
  });
  await t.test('La position d’intervention est conservée pendant INDISPO et effacée au retour DISPO', async () => {
    const headers = { cookie, 'content-type': 'application/json', 'x-csrf-token': sessionStatus.csrfToken };
    const post = (url, body) => fetch(origin + url, { method: 'POST', headers, body: JSON.stringify(body) });
    const getCrew = async () => {
      const { crews } = await (await fetch(origin + '/api/data', { headers: { cookie } })).json();
      return crews.find(crew => crew.callsign === 'CARTO-TEST');
    };
    assert.equal((await post('/api/crew', { crew: { callsign: 'CARTO-TEST' } })).status, 200);
    const crewUrl = `/api/crew/${(await getCrew()).id}/status`;
    const location = { lat: 46.781, lng: 4.854, cityCode: '71076' };
    const address = '3 Boulevard de la République 71100 Chalon-sur-Saône';
    assert.equal((await post(crewUrl, { status: 'INDISPO', address, location })).status, 200);
    assert.deepEqual((await getCrew()).interventionLocation, location);
    assert.equal((await post(crewUrl, { status: 'INDISPO', address, location: { ...location, cityCode: '71475' } })).status, 200);
    assert.equal((await getCrew()).interventionLocation, undefined);
    assert.equal((await post(crewUrl, { status: 'INDISPO', address, location: { ...location, lat: 95 } })).status, 200);
    assert.equal((await getCrew()).interventionLocation, undefined);
    assert.equal((await getCrew()).interventionAddress, address);
    assert.equal((await post(crewUrl, { status: 'INDISPO', address, location })).status, 200);
    assert.equal((await post(crewUrl, { status: 'DISPO' })).status, 200);
    assert.equal((await getCrew()).interventionLocation, undefined);
    assert.equal((await getCrew()).interventionAddress, '');
  });
  // Le bouton ARGOS utilise la même file de traitement que PHENIX, y compris
  // lorsqu’une session PHENIX existe déjà dans le navigateur.
  const resetRequest = async (login, extra = {}) => {
    const response = await fetch(`${origin}/portail/api/password-reset/request`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json', ...extra }, body: JSON.stringify({ login })
    });
    return { response, data: await response.json() };
  };
  const unknownReset = await resetRequest('unknown-user');
  const knownReset = await resetRequest('integration-admin');
  assert.equal(knownReset.response.status, 200);
  assert.deepEqual(unknownReset.data, knownReset.data, 'la réponse ne révèle pas si le compte existe');
  assert.equal((await resetRequest('INTEGRATION-ADMIN')).response.status, 200);
  assert.equal((await resetRequest('integration-admin', { origin: 'https://outside.example' })).response.status, 403);
  const oldReset = await fetch(`${origin}/api/password-reset/request`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': sessionStatus.csrfToken }, body: JSON.stringify({ login: 'integration-admin' })
  });
  assert.equal(oldReset.status, 200, 'le bouton PHENIX reste compatible'); await oldReset.json();
  const pending = await fetch(`${origin}/portail/administration/api/password-resets`, { headers: { cookie } });
  assert.equal(pending.status, 200);
  const requests = (await pending.json()).requests;
  assert.equal(requests.filter(item => item.login === 'integration-admin').length, 1, 'la demande ARGOS est visible sans doublon dans l’administration');
  assert.equal(requests.some(item => item.login === 'unknown-user'), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'data.json'), 'utf8')).passwordResetRequests[0].source, 'ARGOS');
  assert.equal((await fetch(`${origin}/portail/administration/api/password-resets`)).status, 403);
  const bootstrap = await fetch(`${origin}/syrius/api/bootstrap`, { headers: { cookie } });
  assert.equal((await bootstrap.json()).user.role, 'admin');
  for (const asset of ['app.js', 'styles.css', 'icons.svg', 'favicon.svg', 'map-fallback.svg', 'radio-audio.js', 'radio-sounds.js', 'audio-transport.js', 'audio-codec.js', 'audio-inbox.js', 'background-audio.js', 'ptt-control.js', 'branding.js', 'audio-worklet.js', 'manifest.webmanifest', 'sw.js', 'offline.html', 'icon-192.png', 'icon-512.png']) {
    assert.equal((await fetch(`${origin}/syrius/${asset}`)).status, 200, asset);
  }
  for (const [asset, hash] of [
    ['ptt.wav', '670a81f9c8036c673b0b801b7038e14e6a3b35ebf336f749c9ef34537160d4f6'],
    ['alerte-code-rouge.mp3', '95507460492852c4bf9c91a4140f379c7c61e30b908b8edda3a95752ec99681a']
  ]) {
    const response = await fetch(`${origin}/syrius/sounds/${asset}`); assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /audio\//);
    assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), hash, 'le fichier sonore validé est servi sans modification');
  }
  const manifest = await (await fetch(`${origin}/syrius/manifest.webmanifest`)).json();
  assert.equal(manifest.scope, '/syrius/'); assert.equal(manifest.display, 'standalone');
  const worker = await fetch(`${origin}/syrius/sw.js`);
  assert.match(worker.headers.get('content-type'), /javascript/);
  const permissions = (await fetch(`${origin}/syrius/`)).headers.get('permissions-policy');
  assert.match(permissions, /microphone=\(self\)/);
  const catalog = await fetch(`${origin}/portail/administration/api/catalog`, { headers: { cookie } });
  assert.equal(catalog.status, 200);
  const catalogData = await catalog.json();
  assert.ok(catalogData.applications.some(app => app.id === 'syrius'));
  assert.ok(catalogData.applications.some(app => app.id === 'dashboard' && app.roles.includes('superviseur')));
  assert.equal(catalogData.apps.find(app => app.id === 'app-phenix').url, '/phenix/');
  assert.ok(catalogData.categories.some(category => category.id === 'cat-outils'), 'la rubrique Outils est disponible même sur une ancienne base limitée à Opérationnel');
  assert.ok(catalogData.apps.some(app => app.id === 'app-syrius'), 'la tuile radio est administrable');
  assert.ok(catalogData.apps.some(app => app.id === 'app-dashboard'), 'la tuile Dashboard est administrable');
  // Le réglage reste exclusivement dans le centre d’administration existant.
  const adminSession = await (await fetch(`${origin}/portail/administration/api/session`, { headers: { cookie } })).json();
  const badgeSettingsUrl = `${origin}/portail/administration/api/public/security-badge`;
  const badgeSettings = async () => (await (await fetch(badgeSettingsUrl)).json()).showAnssiBadge;
  assert.equal(await badgeSettings(), true, 'le badge est activé par défaut');
  const updateBadge = enabled => fetch(`${origin}/portail/administration/api/security`, {
    method: 'PUT', headers: { cookie, 'content-type': 'application/json', 'x-admin-csrf': adminSession.csrfToken },
    body: JSON.stringify({ passwordMinLength: 6, showAnssiBadge: enabled })
  });
  const badBadgeValue = await updateBadge('false');
  assert.equal(badBadgeValue.status, 400, 'le réglage exige un booléen');
  const disableBadge = await updateBadge(false);
  assert.equal(disableBadge.status, 200);
  assert.equal(await badgeSettings(), false, 'le badge peut être masqué pour tous');
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'admin.json'), 'utf8')).security.showAnssiBadge, false, 'préférence enregistrée sur disque');
  const enableBadge = await updateBadge(true);
  assert.equal(enableBadge.status, 200);
  assert.equal(await badgeSettings(), true, 'le badge peut être réactivé');
  assert.match(await (await fetch(`${origin}/portail/administration/`, { headers: { cookie } })).text(), /id="showAnssiBadge"/);
  const streamController = new AbortController();
  t.after(() => streamController.abort());
  const stream = await fetch(`${origin}/syrius/api/stream?clientId=integration-branding-radio`, { headers: { cookie }, signal: streamController.signal });
  const reader = stream.body.getReader();
  await reader.read(); // état initial
  const logoData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  const changed = await fetch(`${origin}/portail/administration/api/appearance/syrius`, {
    method: 'PUT', headers: { cookie, 'content-type': 'application/json', 'x-admin-csrf': adminSession.csrfToken },
    body: JSON.stringify({ title: 'Radio de test', subtitle: 'Police de test', primaryColor: '#123456', accentColor: '#a32478', backgroundColor: '#eeeeee', logoData, faviconData: logoData, backgroundData: logoData })
  });
  assert.equal(changed.status, 200);
  const timer = setTimeout(() => streamController.abort(), 3000);
  let liveAppearance;
  try {
    const decoder = new TextDecoder(); let pending = '';
    while (!liveAppearance) {
      const { value, done } = await reader.read(); assert.equal(done, false); pending += decoder.decode(value, { stream: true });
      let index;
      while ((index = pending.indexOf('\n\n')) !== -1) {
        const frame = pending.slice(0, index); pending = pending.slice(index + 2);
        const raw = frame.match(/^data: (.+)$/m)?.[1];
        if (raw && frame.startsWith('event: state')) {
          const state = JSON.parse(raw);
          if (state.appearance.accentColor === '#a32478') liveAppearance = state.appearance;
        }
      }
    }
  } finally { clearTimeout(timer); streamController.abort(); }
  assert.equal(liveAppearance.title, 'Radio de test');
  assert.equal(liveAppearance.logoData, undefined, 'les images ne saturent pas le flux de parole');
  assert.match(liveAppearance.logoUrl, /^\/syrius\/branding\/logo\?v=/);
  const logo = await fetch(`${origin}${liveAppearance.logoUrl}`);
  assert.equal(logo.status, 200); assert.match(logo.headers.get('content-type'), /image\/png/);
  assert.equal(Buffer.from(await logo.arrayBuffer()).toString('base64'), logoData.split(',')[1]);
  const publicBranding = await (await fetch(`${origin}/syrius/branding`)).json();
  assert.equal(publicBranding.appearance.primaryColor, '#123456');
  const portalLogin = await fetch(`${origin}/portail/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'integration-admin', password: 'integration-test-only' }) });
  assert.equal(portalLogin.status, 200);
  const portalLoginData = await portalLogin.json();
  assert.ok(portalLoginData.csrfToken, 'le portail fournit un jeton CSRF et non un Bearer exposé');
  assert.equal(portalLoginData.token, undefined, 'le secret de session ne transite pas en JSON');
  const portal = await fetch(`${origin}/portail/api/portal`, { headers: { cookie: portalLogin.headers.get('set-cookie').split(';')[0] } });
  const portalData = await portal.json();
  assert.equal(portalData.apps.find(app => app.id === 'app-phenix').url, '/phenix/');
  assert.ok(portalData.apps.some(app => app.id === 'app-syrius' && app.url === '/syrius/'));
  assert.ok(portalData.apps.some(app => app.id === 'app-dashboard' && app.url === '/dashboard/'));
  const serviceDashboard = await fetch(`${origin}/dashboard/api/state`, { headers: { cookie } });
  assert.equal(serviceDashboard.status, 200);
  assert.equal((await serviceDashboard.json()).user.canEdit, true);
  const radioTile = portalData.apps.find(app => app.id === 'app-syrius');
  assert.equal(radioTile.name, 'Radio de test'); assert.equal(radioTile.logoData, logoData); assert.equal(radioTile.accentColor, '#a32478');

  await t.test('Le catalogue des tuiles est commun à ARGOS et aux deux panneaux d’administration', async () => {
    const portalCookie = portalLogin.headers.get('set-cookie').split(';')[0];
    const adminHeaders = { cookie, 'content-type': 'application/json', 'x-admin-csrf': adminSession.csrfToken };
    const readCatalog = async () => (await fetch(`${origin}/portail/administration/api/catalog`, { headers: { cookie } })).json();
    const readPortal = async () => (await fetch(`${origin}/portail/api/portal`, { headers: { cookie: portalCookie } })).json();
    const ids = apps => apps.map(app => app.id).sort();
    assert.deepEqual(ids((await readCatalog()).apps), ids(portalData.apps), 'aucune tuile n’est réservée à l’affichage public');
    const movedTile = { ...radioTile, name: 'Radio personnalisée', categoryId: 'cat-outils', accentColor: '#145678', order: 42 };
    const changedTile = await fetch(`${origin}/portail/administration/api/apps`, { method: 'POST', headers: adminHeaders, body: JSON.stringify(movedTile) });
    assert.equal(changedTile.status, 200); await changedTile.json();
    const saved = JSON.parse(fs.readFileSync(path.join(directory, 'portal.json'), 'utf8'));
    assert.equal(saved.schemaVersion, 3); assert.ok(saved.apps.some(app => app.id === 'app-dashboard'));
    const central = await readCatalog(), portal = await readPortal();
    assert.deepEqual(central.apps.find(app => app.id === 'app-syrius'), portal.apps.find(app => app.id === 'app-syrius'));
    assert.equal(portal.apps.find(app => app.id === 'app-syrius').categoryId, 'cat-outils');
    assert.equal(portal.apps.find(app => app.id === 'app-syrius').name, 'Radio personnalisée');
    assert.equal(portal.apps.find(app => app.id === 'app-syrius').logoData, logoData);
    assert.deepEqual(ids(central.apps), ids(portal.apps));

    const dashboardTile = central.apps.find(app => app.id === 'app-dashboard');
    const legacyEdit = await fetch(`${origin}/portail/api/admin/apps`, { method: 'POST', headers: { cookie: portalCookie, 'content-type': 'application/json', 'x-portal-csrf': portalLoginData.csrfToken }, body: JSON.stringify({ ...dashboardTile, categoryId: 'cat-outils', name: 'Écran du service', order: 43 }) });
    assert.equal(legacyEdit.status, 200); await legacyEdit.json();
    assert.equal((await readCatalog()).apps.find(app => app.id === 'app-dashboard').name, 'Écran du service', 'les modifications de l’ancien panneau sont visibles dans le centre');
    assert.equal((await readPortal()).apps.find(app => app.id === 'app-dashboard').categoryId, 'cat-outils');
    const nonEmpty = await fetch(`${origin}/portail/administration/api/categories/cat-outils`, { method: 'DELETE', headers: adminHeaders });
    assert.equal(nonEmpty.status, 400); await nonEmpty.json();
    const denied = await fetch(`${origin}/portail/administration/api/apps`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(movedTile) });
    assert.equal(denied.status, 403); await denied.json();
    for (const id of ['app-syrius', 'app-dashboard']) {
      const removed = await fetch(`${origin}/portail/administration/api/apps/${id}`, { method: 'DELETE', headers: adminHeaders });
      assert.equal(removed.status, 200); await removed.json();
    }
    for (const current of [await readCatalog(), await readPortal()]) {
      assert.equal(current.apps.some(app => ['app-syrius', 'app-dashboard'].includes(app.id)), false, 'une tuile supprimée ne réapparaît pas automatiquement');
    }
  });
});

