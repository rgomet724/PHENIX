'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/crew-map.js'), 'utf8');

function node() {
  return {
    children: [], handlers: {}, attributes: {}, hidden: false, value: '', textContent: '',
    classList: { toggle() {} },
    append(child) { this.children.push(child); },
    insertAdjacentHTML() {},
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name]; },
    addEventListener(name, callback) { this.handlers[name] = callback; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { bottom: 400 }; }
  };
}

async function openMap(crews, search = async () => { throw new Error('Geocoding unavailable'); }) {
  const ids = Object.fromEntries([
    'dash', 'crewMapPanel', 'crewMapCanvas', 'crewMapToggle', 'crewMapStatus',
    'crewMapAddress', 'crewMapSuggestions', 'crewMapSearch'
  ].map(id => [id, node()]));
  ids.crewMapPanel.hidden = true;
  ids.crewMapCanvas.clientWidth = 1000;
  const events = {}, markers = [], searches = [], state = { crews };
  const map = {
    setView() { return this; }, invalidateSize() {}, fitBounds() {},
    getBounds() { return { contains: () => true }; }, removeLayer() {}
  };
  const L = {
    map: () => map,
    control: { zoom: () => ({ addTo() {} }) },
    tileLayer: () => ({ on() {}, addTo() {} }),
    divIcon: options => options,
    marker(location, options) {
      const marker = {
        location, options, element: node(), active: false, popup: null,
        addTo() { this.active = true; markers.push(this); return this; },
        remove() { this.active = false; },
        getPopup() { return this.popup; },
        getElement() { return this.element; },
        bindPopup(content, popupOptions) { this.popup = { content, options: popupOptions, update() {} }; return this; },
        setPopupContent(content) { this.popup.content = content; return this; }
      };
      return marker;
    }
  };
  const document = {
    getElementById: id => ids[id],
    createElement: node,
    querySelector: () => ({}),
    addEventListener: (name, callback) => { events[name] = callback; }
  };
  vm.runInNewContext(source, {
    document, S: state, ResizeObserver: class { observe() {} },
    window: {
      L, innerHeight: 1000,
      phenixAddresses: {
        attach: () => ({ close() {}, suggest() {} }),
        search(address) { searches.push(address); return search(address); },
        exactMatch: (address, items) => items.find(item => item.label === address)
      }
    }
  });
  await ids.crewMapToggle.handlers.click();
  await new Promise(resolve => setImmediate(resolve));
  return { ids, markers, searches, state, render: events['phenix:crews-rendered'], active: () => markers.filter(marker => marker.active) };
}

const crew = (overrides = {}) => ({
  id: 'alpha', callsign: 'TV ALPHA', status: 'INDISPO', intervention: 'Assistance personne',
  interventionAddress: '3 Place de l’Hôtel de Ville 71100 Chalon-sur-Saône',
  interventionLocation: { lat: 46.781, lng: 4.854, cityCode: '71076' },
  ...overrides
});

test('Les positions de Chalon enregistrées avant le code commune restent visibles sans géocodage', async () => {
  const map = await openMap([crew({ interventionLocation: { lat: 46.781, lng: 4.854 } })]);
  assert.equal(map.active().length, 1);
  assert.equal(map.searches.length, 0);
  assert.equal(map.ids.crewMapStatus.hidden, true);
});

test('Les positions anciennes hors de Chalon ou sans commune identifiable nécessitent une résolution', async () => {
  for (const overrides of [
    { interventionAddress: '3 Rue du Test 71100 Saint-Rémy', interventionLocation: { lat: 46.767, lng: 4.835 } },
    { interventionLocation: { lat: 46.781, lng: 4.854, cityCode: '71475' } },
    { interventionAddress: '3 Rue du Test', interventionLocation: { lat: 46.781, lng: 4.854 } }
  ]) {
    const map = await openMap([crew(overrides)]);
    assert.equal(map.active().length, 0);
    assert.equal(map.searches.length, 1);
    assert.match(map.ids.crewMapStatus.textContent, /1 adresse d’intervention à préciser/);
  }
});

test('Une adresse sans position enregistrée retrouve son repère après la recherche', async () => {
  const address = '3 Place de l’Hôtel de Ville 71100 Chalon-sur-Saône';
  const map = await openMap([crew({ interventionLocation: null })], async () => [{ label: address, location: { lat: 46.781, lng: 4.854, cityCode: '71076' } }]);
  assert.equal(map.active().length, 1);
  assert.deepEqual(map.searches, [address]);
  assert.equal(map.ids.crewMapStatus.hidden, true);
});

test('Les équipages partagent une voiture par adresse et leur fiche reste à jour', async () => {
  const map = await openMap([crew(), crew({ id: 'bravo', callsign: 'TV BRAVO', intervention: 'Renfort' })]);
  assert.equal(map.active().length, 1);
  const marker = map.active()[0];
  assert.equal(marker.element.attributes['aria-label'], 'TV ALPHA, TV BRAVO');
  assert.equal(marker.popup.content.children.length, 2);
  assert.equal(marker.popup.content.children[0].className, 'crewMapPopupRow');
  assert.deepEqual(marker.popup.content.children[0].children.map(field => field.textContent), [
    'TV ALPHA', 'Assistance personne', '3 Place de l’Hôtel de Ville 71100 Chalon-sur-Saône'
  ]);
  map.state.crews[0].intervention = 'Contrôle routier';
  map.render();
  assert.equal(marker.popup.content.children[0].children[1].textContent, 'Contrôle routier');
  map.state.crews.forEach(item => { item.status = 'DISPO'; });
  map.render();
  assert.equal(map.active().length, 0);
});
