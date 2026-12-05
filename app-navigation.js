'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');

const LEGACY_ORIGIN = 'https://pegase-2.onrender.com';

function injectBeforeClosingTag(html, tagName, content) {
  // Les scripts de signature contiennent eux-mêmes des documents HTML.
  // Leurs balises (ainsi que celles des styles/commentaires) ne sont pas
  // des points d'insertion dans la page PHENIX.
  const markup = /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<\/(head|body)\s*>/gi;
  for (const match of html.matchAll(markup)) {
    if (match[1]?.toLowerCase() !== tagName.toLowerCase()) continue;
    return `${html.slice(0, match.index)}${content}\n${html.slice(match.index)}`;
  }
  return `${html}\n${content}`;
}

function isPhenixAppUrl(value) {
  try {
    const url = new URL(String(value || ''), LEGACY_ORIGIN);
    return url.origin === LEGACY_ORIGIN && /^\/phenix(?:\/|$)/.test(url.pathname);
  } catch {
    return false;
  }
}

// Les tuiles PHENIX existantes peuvent encore utiliser l'ancienne racine.
// On adapte leur URL à la lecture sans modifier les liens des autres applications.
function normalizePortalApp(item) {
  if (item.id !== 'app-phenix' && String(item.name || '').trim().toUpperCase() !== 'PHENIX') return item;
  const raw = String(item.url || '').trim();
  if (!raw) return item;
  try {
    const url = new URL(raw, LEGACY_ORIGIN);
    if (url.origin !== LEGACY_ORIGIN || !['/', '/index.html'].includes(url.pathname)) return item;
    const relative = raw.startsWith('/') && !raw.startsWith('//');
    return { ...item, url: `${relative ? '' : url.origin}/phenix/${url.search}${url.hash}` };
  } catch {
    return item;
  }
}

function mountApplicationPages(app) {
  const publicDir = path.join(__dirname, 'public');
  const sourceIndex = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8')
    .replace('<button id="argosPortalBtn"', `<button id="cicBtn" type="button" class="hidden" onclick="window.location.href='/cic/'">CIC – PÉGASE 3</button><button id="argosPortalBtn"`)
    .replace('function applyRoleNavigation(){', `function applyRoleNavigation(){
      $('cicBtn')?.classList.toggle('hidden', !S.canUseCic);`);
  const withArgosLogin = sourceIndex.replace(
    /(<button\b[^>]*\bid="cardLoginOption"[^>]*>[\s\S]*?<\/button>)/,
    `$1
        <a id="argosLoginOption" class="loginOptionBtn argosLoginOption" href="/portail/?connexion=phenix">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 6v5c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>
          Authentification ARGOS
        </a>`
  );
  const withPhenixStyles = injectBeforeClosingTag(
    withArgosLogin,
    'head',
    `  <link rel="stylesheet" href="/phenix/crew-address.css">
  <link rel="stylesheet" href="/phenix/argos-login.css">
  <link rel="stylesheet" href="/phenix/crew-map.css">`
  );
  const withBadgeScript = injectBeforeClosingTag(
    withPhenixStyles,
    'head',
    '  <script src="/security-badge.js" defer></script>'
  );
  const phenixIndex = injectBeforeClosingTag(
    withBadgeScript,
    'body',
    `  <script src="/phenix/address-autocomplete.js"></script>
  <script src="/phenix/crew-address.js"></script>
  <script src="/phenix/crew-map.js"></script>`
  );
  const staticOptions = {
    etag: true,
    maxAge: 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
    }
  };

  // ARGOS devient l'accueil, /portail/ reste compatible avec les anciens favoris.
  app.get('/', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'portail', 'index.html'));
  });
  app.get('/index.html', (req, res) => res.redirect(302, `/${req.originalUrl.slice(req.path.length)}`));
  app.get(/^\/phenix$/, (req, res) => res.redirect(302, `/phenix/${req.originalUrl.slice(req.path.length)}`));
  app.get(['/phenix/', '/phenix/index.html'], (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.type('html').send(phenixIndex);
  });
  const leafletDir = path.dirname(require.resolve('leaflet'));
  app.get(['/phenix/leaflet/leaflet.js', '/phenix/leaflet/leaflet.css'], (req, res) => {
    res.sendFile(path.basename(req.path), { root: leafletDir });
  });
  app.use('/phenix', express.static(publicDir, staticOptions));
  // Les API et les chemins d'assets historiques de PHENIX restent valides.
  app.use(express.static(publicDir, { ...staticOptions, index: false }));
}

module.exports = { injectBeforeClosingTag, isPhenixAppUrl, normalizePortalApp, mountApplicationPages };
