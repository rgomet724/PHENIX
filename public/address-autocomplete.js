'use strict';

(function () {
  async function search(query, signal) {
    const response = await fetch('/api/addresses?' + new URLSearchParams({ q: query }), {
      cache: 'no-store', signal
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Recherche d’adresse indisponible.');
    return data.addresses;
  }

  function normalize(value) {
    return String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      .replace(/^(\d+)\s*(bis|ter|quater)\b/, '$1 $2');
  }

  function exactMatch(address, results) {
    const query = normalize(address);
    function matches(item) {
      if (query === normalize(item.label)) return true;
      if (!item.street) return false;
      const streetAddress = [item.number, item.street].filter(Boolean).join(' ');
      if (item.local && query === normalize(streetAddress)) return true;
      return Boolean(item.city) && [item.city, `${item.postcode} ${item.city}`].some(
        city => query === normalize(`${streetAddress} ${city}`)
      );
    }
    const matching = results.filter(matches);
    return matching.length === 1 ? matching[0] : null;
  }

  function attach({ input, list, query = () => input.value, select, onEdit, additionalInput }) {
    let timer, controller, results = [], active = -1;
    function close() {
      clearTimeout(timer);
      controller?.abort();
      list.classList.add('hidden');
      list.replaceChildren();
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      results = [];
      active = -1;
    }
    function render(items, message) {
      results = items;
      active = -1;
      input.removeAttribute('aria-activedescendant');
      const rows = items.map((item, index) => {
        const row = document.createElement('div');
        row.className = 'addressSuggestion';
        row.id = `${list.id}-${index}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.dataset.index = index;
        row.textContent = item.label;
        return row;
      });
      if (!rows.length) {
        const status = document.createElement('div');
        status.className = 'addressSearchState';
        status.setAttribute('role', 'status');
        status.textContent = message || 'Aucune adresse trouvée à Chalon-sur-Saône.';
        rows.push(status);
      }
      list.replaceChildren(...rows);
      list.classList.remove('hidden');
      input.setAttribute('aria-expanded', 'true');
    }
    function choose(index) {
      const item = results[index];
      close();
      select(item);
    }
    async function suggest() {
      close();
      const value = query().trim();
      if (input.value.trim().length < 2) return;
      const request = new AbortController();
      controller = request;
      try {
        const items = await search(value, request.signal);
        if (!request.signal.aborted) render(items);
      } catch (error) {
        if (!request.signal.aborted) render([], error.message);
      }
    }
    function schedule(event) {
      onEdit?.(event);
      close();
      timer = setTimeout(suggest, 280);
    }
    function onKey(event) {
      if (event.key === 'Escape' && !list.classList.contains('hidden')) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
      if (!results.length || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'Enter') return choose(Math.max(0, active));
      input.focus();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      active = active < 0 && direction < 0 ? results.length - 1 : (active + direction + results.length) % results.length;
      for (const [index, row] of [...list.children].entries()) {
        row.classList.toggle('active', index === active);
        row.setAttribute('aria-selected', String(index === active));
      }
      input.setAttribute('aria-activedescendant', list.children[active].id);
      list.children[active].scrollIntoView({ block: 'nearest' });
    }
    for (const field of [input, additionalInput].filter(Boolean)) {
      field.addEventListener('input', schedule);
      field.addEventListener('keydown', onKey);
    }
    list.addEventListener('pointerdown', event => event.preventDefault());
    list.addEventListener('click', event => {
      const row = event.target.closest('[data-index]');
      if (row) choose(Number(row.dataset.index));
    });
    document.addEventListener('focusin', event => {
      if (event.target !== input && event.target !== additionalInput) close();
    });
    document.addEventListener('click', event => {
      if (event.target !== input && event.target !== additionalInput && !list.contains(event.target)) close();
    });
    return { close, suggest };
  }

  window.phenixAddresses = { search, exactMatch, attach };
})();
