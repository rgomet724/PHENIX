'use strict';

// Suppression du précédent jeton Bearer sauvegardé dans le navigateur.
try { sessionStorage.removeItem('pmPortalToken'); } catch { /* stockage désactivé */ }

const state = {
  csrfToken: '',
  user: null,
  categories: [],
  apps: [],
  users: [],
  passwordMinLength: null,
  appearance: null,
  announcements: []
};

const el = id => document.getElementById(id);
const phenixRequested = () => new URLSearchParams(window.location.search).get('connexion') === 'phenix';

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  const isFormData = options.body instanceof FormData;
  if (!isFormData && options.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(String(options.method || 'GET').toUpperCase()) && state.csrfToken) {
    headers.set('x-portal-csrf', state.csrfToken);
  }

  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
      credentials: 'same-origin',
      cache: 'no-store'
    });
  } catch {
    throw new Error('Le serveur est inaccessible. Réessayez dans quelques secondes.');
  }

  let data = {};
  try { data = await response.json(); } catch { /* réponse vide */ }

  if (response.status === 401 && !['/portail/api/login', '/portail/api/password'].includes(url)) {
    state.csrfToken = '';
    state.user = null;
    showLogin();
  }

  if (!response.ok) {
    const error = new Error(data.message || data.error || `Erreur ${response.status}`);
    error.code = data.error;
    error.passwordMinLength = data.passwordMinLength;
    throw error;
  }
  return data;
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = label || 'Veuillez patienter…';
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalText || button.textContent;
    button.disabled = false;
  }
}

function showLogin() {
  el('portalView').classList.add('hidden');
  el('loginView').classList.remove('hidden');
  el('loginCard').classList.remove('hidden');
  el('passwordCard').classList.add('hidden');
  el('loginAnnouncements').classList.remove('hidden');
  el('passwordForm').reset();
  el('passwordInput').value = '';
  el('loginError').textContent = '';
  const returnToPhenix = phenixRequested();
  el('loginTitle').textContent = returnToPhenix ? 'Connexion à ARGOS pour accéder à PHENIX' : 'Connexion à ARGOS';
  el('phenixLoginBack').classList.toggle('hidden', !returnToPhenix);
  el('passwordResetMessage').textContent = '';
  setTimeout(() => el('loginInput').focus(), 0);
}

function showPasswordChange(login, currentPassword, minLength) {
  el('passwordForm').reset();
  el('changeLogin').value = login;
  el('currentPassword').value = currentPassword;
  el('passwordInput').value = '';
  el('changeError').textContent = '';
  el('newPassword').minLength = minLength;
  el('passwordPolicy').textContent = `Au moins ${minLength} caractères, dans la limite de 72 octets.`;
  el('portalView').classList.add('hidden');
  el('loginView').classList.remove('hidden');
  el('loginCard').classList.add('hidden');
  el('passwordCard').classList.remove('hidden');
  el('loginAnnouncements').classList.add('hidden');
  el(currentPassword ? 'newPassword' : 'currentPassword').focus();
}

function showPortal() {
  el('passwordForm').reset();
  el('passwordInput').value = '';
  el('loginView').classList.add('hidden');
  el('portalView').classList.remove('hidden');
  el('userDisplayName').textContent = state.user.name;
  el('userRoleBadge').textContent = state.user.role === 'admin' ? 'Administrateur' : 'Utilisateur';
  const centralAdmin = state.user.source === 'Render' || state.user.phenixRole === 'admin';
  el('adminOpenBtn').classList.toggle('hidden', !centralAdmin);
  el('changePasswordBtn').classList.toggle('hidden', state.user.source !== 'PHENIX');
}

function appCard(app) {
  const link = document.createElement('a');
  link.className = 'application-card';
  link.href = app.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  if (app.accentColor) link.style.borderLeft = `5px solid ${app.accentColor}`;

  const icon = document.createElement('div');
  icon.className = 'app-icon';
  if (app.logoData) {
    const img = document.createElement('img');
    img.src = app.logoData;
    img.alt = '';
    icon.appendChild(img);
  } else {
    icon.classList.add('fallback');
    icon.textContent = '↗';
  }

  const copy = document.createElement('div');
  copy.className = 'app-copy';
  const title = document.createElement('h3');
  title.textContent = app.name;
  copy.append(title);
  if (app.description) {
    const desc = document.createElement('p');
    desc.textContent = app.description;
    copy.append(desc);
  }

  const arrow = document.createElement('span');
  arrow.className = 'app-arrow';
  arrow.textContent = '›';
  arrow.setAttribute('aria-hidden', 'true');

  link.append(icon, copy, arrow);
  return link;
}

function renderPortal() {
  const root = el('categoriesRoot');
  root.replaceChildren();

  for (const category of state.categories) {
    const section = document.createElement('section');
    section.className = 'portal-category';

    const header = document.createElement('div');
    header.className = 'category-titlebar';
    const h2 = document.createElement('h2');
    h2.textContent = category.name;
    const count = document.createElement('span');
    const apps = state.apps.filter(app => app.categoryId === category.id);
    count.textContent = `${apps.length} application${apps.length > 1 ? 's' : ''}`;
    header.append(h2, count);

    if (apps.length) {
      const grid = document.createElement('div');
      grid.className = 'app-grid';
      apps.forEach(app => grid.appendChild(appCard(app)));
      section.append(header, grid);
    } else {
      const empty = document.createElement('div');
      empty.className = 'empty-category';
      empty.textContent = 'Aucune application disponible dans cette catégorie.';
      section.append(header, empty);
    }
    root.appendChild(section);
  }
}

async function loadPortal() {
  const data = await api('/portail/api/portal');
  state.user = data.user;
  state.categories = data.categories || [];
  state.apps = data.apps || [];
  state.appearance = data.appearance || state.appearance;
  state.passwordMinLength = data.passwordMinLength;
  applyAppearance();
  renderPortal();
}

function applyAppearance() {
  const appearance = state.appearance;
  if (!appearance) return;
  document.documentElement.style.setProperty('--navy', appearance.primaryColor || '#071827');
  document.documentElement.style.setProperty('--blue', appearance.accentColor || '#1683c5');
  document.documentElement.style.setProperty('--blue-deep', appearance.primaryColor || '#0d6597');
  document.documentElement.style.setProperty('--bg', appearance.backgroundColor || '#edf1f3');
  document.querySelectorAll('.login-brand h1,.portal-identity h1').forEach(node => { node.textContent = appearance.title || 'Portail ARGOS'; });
  document.querySelectorAll('.brand-subtitle,.portal-identity>div>p:last-child').forEach(node => { node.textContent = appearance.subtitle || 'Police Municipale · Chalon-sur-Saône'; });
  if (appearance.logoData) document.querySelectorAll('.login-brand img,.portal-identity img').forEach(image => { image.src = appearance.logoData; });
  if (appearance.faviconData) {
    let icon = document.querySelector('link[rel="icon"]');
    if (!icon) { icon = document.createElement('link'); icon.rel = 'icon'; document.head.appendChild(icon); }
    icon.href = appearance.faviconData;
  }
  if (appearance.backgroundData) {
    document.body.style.backgroundImage = `url(${JSON.stringify(appearance.backgroundData)})`;
    document.body.style.backgroundSize = 'cover';
    document.body.style.backgroundPosition = 'center';
    document.body.style.backgroundAttachment = 'fixed';
  } else document.body.style.backgroundImage = '';
}

async function initialize() {
  // L’apparence doit aussi être disponible lors d’une visite sans session.
  const customizationReady = Promise.all([loadAppearance(), loadAnnouncements()]);
  try {
    const me = await api('/portail/api/me');
    if (!me.user) return showLogin();
    await enterPortal(me);
  } catch (err) {
    console.error(err);
    showLogin();
  } finally {
    await customizationReady;
  }
}

async function loadAppearance() {
  try {
    const data = await api('/portail/administration/api/public/appearance/argos');
    // Une réponse publique tardive ne remplace pas l’apparence plus récente
    // éventuellement reçue entre-temps avec le catalogue authentifié.
    if (data.appearance && !state.appearance) {
      state.appearance = data.appearance;
      applyAppearance();
    }
  } catch (error) { console.error('Chargement de l’apparence ARGOS impossible', error); }
}

async function loadAnnouncements() {
  try {
    const data = await api('/portail/administration/api/public/portal-announcements');
    state.announcements = data.announcements || [];
    ArgosAnnouncements.render(el('loginAnnouncements'), state.announcements);
  } catch (error) { console.error('Chargement des annonces ARGOS impossible', error); }
}

async function login(event) {
  event.preventDefault();
  const error = el('loginError');
  const button = el('loginSubmit');
  error.textContent = '';
  setBusy(button, true, 'Connexion…');
  const login = el('loginInput').value.trim();
  const password = el('passwordInput').value;

  try {
    const data = await api('/portail/api/login', {
      method: 'POST',
      body: JSON.stringify({ login, password })
    });
    await enterPortal(data);
  } catch (err) {
    if (err.code === 'PASSWORD_CHANGE_REQUIRED') {
      showPasswordChange(login, password, err.passwordMinLength);
      return;
    }
    error.textContent = err.message;
    el('passwordInput').select();
  } finally {
    setBusy(button, false);
  }
}

async function enterPortal(data) {
  state.csrfToken = data.csrfToken || '';
  state.user = data.user;
  el('phenixSsoNotice').classList.add('hidden');
  if (phenixRequested()) {
    try {
      await api('/portail/api/sso/phenix', { method: 'POST' });
      window.location.replace('/phenix/');
      return;
    } catch (err) {
      if (!state.user) {
        el('loginError').textContent = err.message;
        return;
      }
      window.history.replaceState(null, '', '/portail/');
      el('phenixSsoError').textContent = err.message;
      el('phenixSsoNotice').classList.remove('hidden');
    }
  }
  await loadPortal();
  showPortal();
}

async function changePassword(event) {
  event.preventDefault();
  const error = el('changeError');
  const newPassword = el('newPassword').value;
  if (newPassword !== el('confirmPassword').value) {
    error.textContent = 'Les deux nouveaux mots de passe ne correspondent pas.';
    el('confirmPassword').focus();
    return;
  }
  error.textContent = '';
  const button = el('changeSubmit');
  setBusy(button, true, 'Enregistrement…');
  el('cancelChange').disabled = true;
  try {
    const data = await api('/portail/api/password', {
      method: 'POST',
      body: JSON.stringify({ login: el('changeLogin').value, password: el('currentPassword').value, newPassword })
    });
    el('passwordForm').reset();
    try {
      await enterPortal(data);
    } catch {
      state.user = null;
      state.csrfToken = '';
      showLogin();
      el('passwordResetMessage').textContent = 'Mot de passe enregistré. Reconnectez-vous avec votre nouveau mot de passe.';
    }
  } catch (err) {
    error.textContent = err.message;
  } finally {
    el('cancelChange').disabled = false;
    setBusy(button, false);
  }
}

async function logout() {
  try { await api('/portail/api/logout', { method: 'POST' }); } catch { /* local logout anyway */ }
  state.csrfToken = '';
  state.user = null;
  showLogin();
}

async function requestForgotPassword() {
  const value = prompt('Indiquez votre identifiant. La demande sera transmise à l’administration centrale.', el('loginInput').value.trim());
  if (value === null || !value.trim()) return;
  const button = el('forgotPasswordBtn'), message = el('passwordResetMessage');
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
  message.textContent = ''; message.classList.remove('error'); setBusy(button, true, 'Envoi de la demande…');
  try {
    await api('/portail/api/password-reset/request', { method: 'POST', body: JSON.stringify({ login: value.trim().slice(0, 80) }), signal: controller.signal });
    message.textContent = 'Si cet identifiant existe, la demande a été transmise à l’administration centrale.';
  } catch (error) { message.textContent = error.message; message.classList.add('error'); }
  finally { clearTimeout(timer); setBusy(button, false); }
}

function openAdmin() {
  window.open('/portail/administration/', '_blank', 'noopener,noreferrer');
}

function closeAdmin() {
  el('adminModal').classList.add('hidden');
  document.body.style.overflow = '';
}

function switchAdminTab(name) {
  document.querySelectorAll('.admin-tab').forEach(button => button.classList.toggle('active', button.dataset.tab === name));
  document.querySelectorAll('.admin-panel').forEach(panel => panel.classList.toggle('hidden', panel.dataset.panel !== name));
}

async function loadAdmin() {
  await loadPortal();
  const users = await api('/portail/api/admin/users');
  state.users = users.users || [];
  renderAdmin();
}

function miniButton(text, action, id, danger = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `admin-mini-btn${danger ? ' danger' : ''}`;
  button.textContent = text;
  button.dataset.action = action;
  button.dataset.id = id;
  return button;
}

function adminItem(titleText, subtitleText, buttons = [], chipText = '') {
  const row = document.createElement('div');
  row.className = 'admin-item';
  const main = document.createElement('div');
  main.className = 'admin-item-main';
  const title = document.createElement('strong');
  title.textContent = titleText;
  const subtitle = document.createElement('span');
  subtitle.textContent = subtitleText;
  main.append(title, subtitle);
  if (chipText) {
    const chip = document.createElement('span');
    chip.className = 'protected-chip';
    chip.textContent = chipText;
    main.appendChild(chip);
  }
  const actions = document.createElement('div');
  actions.className = 'admin-item-actions';
  buttons.forEach(button => actions.appendChild(button));
  row.append(main, actions);
  return row;
}

function renderAdmin() {
  el('appCategory').replaceChildren(...state.categories.map(category => {
    const option = document.createElement('option');
    option.value = category.id;
    option.textContent = category.name;
    return option;
  }));

  const appList = el('appAdminList');
  appList.replaceChildren();
  state.apps.forEach(app => {
    const category = state.categories.find(c => c.id === app.categoryId);
    appList.appendChild(adminItem(
      app.name,
      `${category?.name || 'Sans catégorie'} • ordre ${app.order || 0}`,
      [miniButton('Modifier', 'edit-app', app.id), miniButton('Supprimer', 'delete-app', app.id, true)]
    ));
  });
  el('appCountText').textContent = `${state.apps.length} élément${state.apps.length > 1 ? 's' : ''}`;

  const catList = el('categoryAdminList');
  catList.replaceChildren();
  state.categories.forEach(category => {
    const count = state.apps.filter(app => app.categoryId === category.id).length;
    catList.appendChild(adminItem(
      category.name,
      `Ordre ${category.order || 0} • ${count} application${count > 1 ? 's' : ''}`,
      [miniButton('Modifier', 'edit-category', category.id), miniButton('Supprimer', 'delete-category', category.id, true)]
    ));
  });
  el('categoryCountText').textContent = `${state.categories.length} catégorie${state.categories.length > 1 ? 's' : ''}`;

  const userList = el('userAdminList');
  userList.replaceChildren();
  state.users.forEach(user => {
    const isRender = user.source === 'Render';
    const accessText = user.accessEnabled === false
      ? 'Accès ARGOS désactivé'
      : (user.role === 'admin' ? 'Administrateur ARGOS' : 'Utilisateur ARGOS');
    const sourceText = isRender
      ? 'Compte de secours Render'
      : `PHENIX${user.phenixRole ? ` • rôle ${user.phenixRole}` : ''}`;
    const passwordText = user.passwordChangeRequired ? ' • mot de passe à renouveler dans ARGOS' : '';
    userList.appendChild(adminItem(
      `${user.name} — ${user.login}`,
      `${accessText} • ${sourceText}${passwordText}`,
      [],
      isRender ? 'Secours Render' : (user.accessEnabled === false ? 'Non autorisé' : 'Compte PHENIX')
    ));
  });
  el('userCountText').textContent = `${state.users.length} compte${state.users.length > 1 ? 's' : ''} • source PHENIX`;
}

function resetAppForm() {
  el('appForm').reset();
  el('appId').value = '';
  el('appOrder').value = '10';
  el('removeLogo').checked = false;
  el('removeLogoRow').classList.add('hidden');
  el('appFormError').textContent = '';
  if (state.categories[0]) el('appCategory').value = state.categories[0].id;
}

function editApp(id) {
  const app = state.apps.find(item => item.id === id);
  if (!app) return;
  el('appId').value = app.id;
  el('appName').value = app.name;
  el('appDescription').value = app.description || '';
  el('appUrl').value = app.url;
  el('appCategory').value = app.categoryId;
  el('appOrder').value = String(app.order ?? 10);
  el('appLogo').value = '';
  el('removeLogo').checked = false;
  el('removeLogoRow').classList.toggle('hidden', !app.logoData);
  el('appFormError').textContent = '';
  el('appName').focus();
}

async function saveApp(event) {
  event.preventDefault();
  const error = el('appFormError');
  error.textContent = '';
  const file = el('appLogo').files[0];
  if (file && file.size > 400 * 1024) {
    error.textContent = 'Le logo doit faire moins de 400 Ko.';
    return;
  }

  let logoData = '';
  if (file) {
    logoData = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Impossible de lire le fichier du logo.'));
      reader.readAsDataURL(file);
    });
  }

  const payload = {
    id: el('appId').value,
    name: el('appName').value.trim(),
    description: el('appDescription').value.trim(),
    url: el('appUrl').value.trim(),
    categoryId: el('appCategory').value,
    order: Number(el('appOrder').value || 10),
    removeLogo: el('removeLogo').checked,
    logoData
  };

  try {
    await api('/portail/api/admin/apps', { method: 'POST', body: JSON.stringify(payload) });
    resetAppForm();
    await loadAdmin();
  } catch (err) {
    error.textContent = err.message;
  }
}

async function deleteApp(id) {
  const app = state.apps.find(item => item.id === id);
  if (!app || !confirm(`Supprimer l’application « ${app.name} » ?`)) return;
  await api(`/portail/api/admin/apps/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await loadAdmin();
}

function resetCategoryForm() {
  el('categoryForm').reset();
  el('categoryId').value = '';
  el('categoryOrder').value = '10';
  el('categoryFormError').textContent = '';
}

function editCategory(id) {
  const category = state.categories.find(item => item.id === id);
  if (!category) return;
  el('categoryId').value = category.id;
  el('categoryName').value = category.name;
  el('categoryOrder').value = String(category.order ?? 10);
  el('categoryFormError').textContent = '';
  el('categoryName').focus();
}

async function saveCategory(event) {
  event.preventDefault();
  const error = el('categoryFormError');
  error.textContent = '';
  try {
    await api('/portail/api/admin/categories', {
      method: 'POST',
      body: JSON.stringify({
        id: el('categoryId').value,
        name: el('categoryName').value.trim(),
        order: Number(el('categoryOrder').value || 10)
      })
    });
    resetCategoryForm();
    await loadAdmin();
  } catch (err) {
    error.textContent = err.message;
  }
}

async function deleteCategory(id) {
  const category = state.categories.find(item => item.id === id);
  if (!category || !confirm(`Supprimer la catégorie « ${category.name} » et toutes ses applications ?`)) return;
  await api(`/portail/api/admin/categories/${encodeURIComponent(id)}`, { method: 'DELETE' });
  resetCategoryForm();
  await loadAdmin();
}

async function createUser(event) {
  event.preventDefault();
  const error = el('userFormError');
  error.textContent = '';
  try {
    await api('/portail/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        name: el('newUserName').value.trim(),
        login: el('newUserLogin').value.trim(),
        password: el('newUserPassword').value,
        role: el('newUserRole').value
      })
    });
    el('userForm').reset();
    await loadAdmin();
  } catch (err) {
    error.textContent = err.message;
  }
}

async function resetUserPassword(id) {
  const user = state.users.find(item => item.id === id);
  if (!user) return;
  const password = prompt(`Nouveau mot de passe pour ${user.login} :`);
  if (password === null) return;
  await api(`/portail/api/admin/users/${encodeURIComponent(id)}/password`, {
    method: 'POST',
    body: JSON.stringify({ password })
  });
  alert('Mot de passe mis à jour.');
}

async function deleteUser(id) {
  const user = state.users.find(item => item.id === id);
  if (!user || !confirm(`Supprimer le compte « ${user.login} » ?`)) return;
  await api(`/portail/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await loadAdmin();
}

function handleAdminAction(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  const jobs = {
    'edit-app': () => editApp(id),
    'delete-app': () => deleteApp(id),
    'edit-category': () => editCategory(id),
    'delete-category': () => deleteCategory(id),
    'reset-password': () => resetUserPassword(id),
    'delete-user': () => deleteUser(id)
  };
  Promise.resolve(jobs[action]?.()).catch(err => alert(err.message));
}

function bindEvents() {
  el('loginForm').addEventListener('submit', login);
  el('passwordForm').addEventListener('submit', changePassword);
  el('changePasswordBtn').addEventListener('click', () => showPasswordChange(state.user.login, '', state.passwordMinLength));
  el('cancelChange').addEventListener('click', () => {
    if (!state.user) return showLogin();
    showPortal();
    el('changePasswordBtn').focus();
  });
  el('forgotPasswordBtn').addEventListener('click', requestForgotPassword);
  el('logoutBtn').addEventListener('click', logout);
  el('adminOpenBtn').addEventListener('click', openAdmin);
  el('adminCloseBtn').addEventListener('click', closeAdmin);
  el('adminModal').addEventListener('click', event => { if (event.target === el('adminModal')) closeAdmin(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !el('adminModal').classList.contains('hidden')) closeAdmin(); });

  document.querySelectorAll('.admin-tab').forEach(button => button.addEventListener('click', () => switchAdminTab(button.dataset.tab)));
  el('appForm').addEventListener('submit', saveApp);
  el('appResetBtn').addEventListener('click', resetAppForm);
  el('appAdminList').addEventListener('click', handleAdminAction);
  el('categoryForm').addEventListener('submit', saveCategory);
  el('categoryResetBtn').addEventListener('click', resetCategoryForm);
  el('categoryAdminList').addEventListener('click', handleAdminAction);
  el('userForm').addEventListener('submit', createUser);
  el('userAdminList').addEventListener('click', handleAdminAction);
}

bindEvents();
initialize();

