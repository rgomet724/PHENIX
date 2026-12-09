'use strict';

(function () {
  const dashboard = document.getElementById('dash');
  if (!dashboard) return;

  dashboard.insertAdjacentHTML('beforeend', `
    <section id="crewMapPanel" class="section crewMapPanel" aria-label="Cartographie des interventions" hidden>
      <div class="crewMapToolbar">
        <form id="crewMapSearch" role="search" aria-label="Rechercher une adresse sur la carte">
          <div class="addressAutocomplete">
            <input id="crewMapAddress" type="search" role="combobox" autocomplete="off" maxlength="190"
              placeholder="Adresse à Chalon-sur-Saône…" aria-label="Adresse à rechercher à Chalon-sur-Saône" aria-autocomplete="list"
              aria-controls="crewMapSuggestions" aria-expanded="false">
            <div id="crewMapSuggestions" class="addressSuggestions hidden" role="listbox" aria-label="Suggestions d’adresse"></div>
          </div>
          <button type="submit" class="primary">Rechercher</button>
        </form>
        <div class="crewMapLayers" role="group" aria-label="Fond de carte">
          <button type="button" data-layer="standard" aria-pressed="true">Standard</button>
          <button type="button" data-layer="satellite" aria-pressed="false">Satellite</button>
        </div>
      </div>
      <div id="crewMapCanvas" class="crewMapCanvas" aria-label="Carte des interventions"></div>
      <p id="crewMapStatus" class="crewMapStatus" role="status" hidden></p>
    </section>
    <button id="crewMapToggle" class="crewMapToggle" type="button" aria-controls="crewMapPanel"
      aria-expanded="false" aria-label="Afficher la cartographie" title="Afficher la cartographie">
      <span class="crewMapPin" aria-hidden="true"><img src="/phenix/crew-map-pin.webp" alt=""></span>
    </button>`);

  const panel = document.getElementById('crewMapPanel');
  const canvas = document.getElementById('crewMapCanvas');
  const toggle = document.getElementById('crewMapToggle');
  const status = document.getElementById('crewMapStatus');
  const input = document.getElementById('crewMapAddress');
  const layerButtons = [...panel.querySelectorAll('[data-layer]')];
  const legacyLocations = new Map();
  const markers = new Map();
  let loading, map, tileLayers, layer, searchMarker, searchedAddress = null, fitOnOpen = true;
  let mapError = '', tileError = '', unresolvedCount = 0;

  function renderStatus() {
    const unresolved = unresolvedCount ? `${unresolvedCount} ${unresolvedCount === 1 ? 'adresse d’intervention à préciser' : 'adresses d’intervention à préciser'}.` : '';
    status.textContent = [mapError, tileError, unresolved].filter(Boolean).join(' ');
    status.hidden = !status.textContent;
  }

  function loadAsset(tag, attributes) {
    return new Promise((resolve, reject) => {
      const element = Object.assign(document.createElement(tag), attributes);
      element.onload = resolve;
      element.onerror = () => { element.remove(); reject(new Error('Cartographie indisponible.')); };
      document.head.append(element);
    });
  }

  async function createMap() {
    await Promise.all([
      document.querySelector('link[href="/phenix/leaflet/leaflet.css"]') ||
        loadAsset('link', { rel: 'stylesheet', href: '/phenix/leaflet/leaflet.css' }),
      window.L || loadAsset('script', { src: '/phenix/leaflet/leaflet.js' })
    ]);
    const L = window.L;
    map = L.map(canvas, { zoomControl: false }).setView([46.781, 4.854], 13);
    L.control.zoom({ zoomInTitle: 'Zoom avant', zoomOutTitle: 'Zoom arrière' }).addTo(map);
    const options = { maxZoom: 20, maxNativeZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin' };
    tileLayers = {
      standard: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        ...options, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }),
      satellite: L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetTile&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image%2Fjpeg', {
        ...options, attribution: '&copy; <a href="https://www.ign.fr/">IGN</a>'
      })
    };
    for (const tiles of Object.values(tileLayers)) {
      tiles.on('tileerror', () => {
        if (layer !== tiles) return;
        tileError = 'Certaines images du fond de carte sont indisponibles.';
        renderStatus();
      });
      tiles.on('loading', () => {
        if (layer !== tiles) return;
        tileError = '';
        renderStatus();
      });
    }
    showLayer('standard');
    new ResizeObserver(() => {
      if (!panel.hidden && canvas.clientWidth) {
        map.invalidateSize({ pan: false });
        renderInterventions();
      }
    }).observe(canvas);
  }

  function showLayer(name) {
    if (!map || layer === tileLayers[name]) return;
    if (layer) map.removeLayer(layer);
    tileError = '';
    renderStatus();
    layer = tileLayers[name];
    layer.addTo(map);
    for (const button of layerButtons) button.setAttribute('aria-pressed', String(button.dataset.layer === name));
  }

  function showAddress(item) {
    if (!map || panel.hidden) return;
    searchedAddress = item;
    input.value = item.label;
    const point = [item.location.lat, item.location.lng];
    if (searchMarker) searchMarker.setLatLng(point);
    else searchMarker = window.L.circleMarker(point, { color: '#4626ad', fillColor: '#8055ff', fillOpacity: 0.9, radius: 8 }).addTo(map);
    const label = document.createElement('span');
    label.textContent = item.label;
    searchMarker.bindPopup(label);
    map.setView(point, 17);
    searchMarker.openPopup();
    fitOnOpen = false;
  }

  const lookup = window.phenixAddresses.attach({
    input,
    list: document.getElementById('crewMapSuggestions'),
    select: showAddress,
    onEdit() { searchedAddress = null; }
  });
  document.getElementById('crewMapSearch').addEventListener('submit', event => {
    event.preventDefault();
    if (searchedAddress) showAddress(searchedAddress);
    else if (input.value.trim().length >= 2 && input.getAttribute('aria-expanded') === 'false') {
      input.focus();
      lookup.suggest();
    }
  });

  function resolveAddress(address) {
    const existing = legacyLocations.get(address);
    if (existing?.expiresAt > Date.now()) return existing;
    const entry = { expiresAt: Infinity, location: null, pending: true };
    if (legacyLocations.size >= 150) legacyLocations.delete(legacyLocations.keys().next().value);
    legacyLocations.set(address, entry);
    window.phenixAddresses.search(address).then(items => {
      entry.location = window.phenixAddresses.exactMatch(address, items)?.location || null;
      entry.expiresAt = Date.now() + 300000;
    }).catch(() => {
      entry.expiresAt = Date.now() + 30000;
    }).finally(() => {
      entry.pending = false;
      renderInterventions();
    });
    return entry;
  }

  function policeMarker(location) {
    const icon = window.L.divIcon({
      className: 'crewMapPoliceIcon',
      html: '<img src="/phenix/crew-map-police.jpeg" alt="">',
      iconSize: [40, 40], iconAnchor: [20, 20], popupAnchor: [0, -20]
    });
    return window.L.marker(location, { icon, riseOnHover: true }).addTo(map);
  }

  function savedLocation(crew) {
    const location = crew.interventionLocation;
    if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng) ||
        Math.abs(location.lat) > 85.051129 || Math.abs(location.lng) > 180) return null;
    if (location.cityCode === '71076') return location;
    if (location.cityCode != null && location.cityCode !== '') return null;

    // Les premières positions enregistrées ne contenaient pas le code commune.
    // Leur libellé BAN complet permet de conserver celles de Chalon sans réseau.
    const address = crew.interventionAddress.normalize('NFD').replace(/\p{Diacritic}/gu, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return /(?:^| )71100 chalon sur saone$/.test(address) ? location : null;
  }

  function renderInterventions() {
    if (!map || panel.hidden || !canvas.clientWidth) return;
    const groups = new Map();
    unresolvedCount = 0;
    for (const crew of S.crews || []) {
      if (crew.status !== 'INDISPO' || !crew.interventionAddress) continue;
      const location = savedLocation(crew);
      const result = location ? { location } : resolveAddress(crew.interventionAddress);
      if (!result.location) {
        if (!result.pending) unresolvedCount++;
        continue;
      }
      const { lat, lng } = result.location;
      const key = `${lat},${lng}`;
      if (!groups.has(key)) groups.set(key, { location: [lat, lng], crews: [] });
      groups.get(key).crews.push(crew);
    }
    for (const [key, entry] of markers) {
      if (groups.has(key)) continue;
      entry.marker.remove();
      markers.delete(key);
    }
    let newPoint;
    for (const [key, group] of groups) {
      let entry = markers.get(key);
      if (!entry) {
        entry = { marker: policeMarker(group.location), content: '' };
        markers.set(key, entry);
        newPoint = group.location;
      }
      const popupWidth = Math.max(180, Math.min(600, canvas.clientWidth - 72));
      const currentPopup = entry.marker.getPopup();
      if (currentPopup && currentPopup.options.maxWidth !== popupWidth) {
        currentPopup.options.minWidth = popupWidth;
        currentPopup.options.maxWidth = popupWidth;
        currentPopup.update();
      }
      const signature = JSON.stringify(group.crews.map(crew => [crew.callsign, crew.intervention, crew.interventionAddress]));
      if (entry.content === signature) continue;
      entry.content = signature;
      const popup = document.createElement('div');
      popup.className = 'crewMapPopup';
      for (const crew of group.crews) {
        const row = document.createElement('div');
        row.className = 'crewMapPopupRow';
        for (const [tag, className, value] of [
          ['strong', 'crewMapPopupCallsign', crew.callsign],
          ['span', 'crewMapPopupIntervention', crew.intervention],
          ['span', 'crewMapPopupAddress', crew.interventionAddress]
        ]) {
          const field = document.createElement(tag);
          field.className = className;
          field.textContent = value || '';
          row.append(field);
        }
        popup.append(row);
      }
      if (currentPopup) entry.marker.setPopupContent(popup);
      else entry.marker.bindPopup(popup, {
        className: 'crewMapLeafletPopup', minWidth: popupWidth, maxWidth: popupWidth,
        autoPanPaddingTopLeft: [12, 76], autoPanPaddingBottomRight: [12, 12]
      });
      entry.marker.getElement().setAttribute('aria-label', group.crews.map(crew => crew.callsign).join(', '));
    }
    if (fitOnOpen && groups.size) {
      map.fitBounds([...groups.values()].map(group => group.location), { maxZoom: 16, padding: [35, 35] });
      fitOnOpen = false;
    } else if (newPoint && !map.getBounds().contains(newPoint) && !searchMarker?.isPopupOpen()) {
      map.panInside(newPoint, { padding: [35, 35] });
    }
    renderStatus();
  }

  toggle.addEventListener('click', async () => {
    const open = panel.hidden;
    panel.hidden = !open;
    dashboard.classList.toggle('crewMapOpen', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Masquer la cartographie' : 'Afficher la cartographie');
    toggle.title = toggle.getAttribute('aria-label');
    if (!open) {
      lookup.close();
      return;
    }
    if (panel.getBoundingClientRect().bottom > window.innerHeight) panel.scrollIntoView({ block: 'end' });
    mapError = '';
    renderStatus();
    try {
      loading ||= createMap();
      await loading;
      if (panel.hidden) return;
      map.invalidateSize({ pan: false });
      renderInterventions();
    } catch (error) {
      loading = null;
      mapError = error.message;
      renderStatus();
    }
  });
  for (const button of layerButtons) button.addEventListener('click', () => showLayer(button.dataset.layer));
  document.addEventListener('phenix:crews-rendered', renderInterventions);
})();
