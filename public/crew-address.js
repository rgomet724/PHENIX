'use strict';

(function enhanceCrewInterventionAddress() {
  const preview = document.getElementById('indispoPreview');
  if (!preview) return;

  const field = document.createElement('div');
  field.className = 'field addressAutocomplete';
  field.innerHTML = `
    <div class="interventionAddressFields">
      <div>
        <label for="indispoAddress">Adresse de l’intervention</label>
        <input id="indispoAddress" type="search" role="combobox" autocomplete="off" maxlength="190"
          placeholder="Rue à Chalon-sur-Saône…" aria-autocomplete="list" aria-controls="indispoAddressSuggestions" aria-expanded="false">
      </div>
      <div>
        <label for="indispoStreetNumber">N°</label>
        <input id="indispoStreetNumber" type="text" autocomplete="off" maxlength="15" placeholder="Ex. 12 bis" aria-label="Numéro de rue">
      </div>
    </div>
    <div id="indispoAddressSuggestions" class="addressSuggestions hidden" role="listbox" aria-label="Suggestions d’adresse"></div>`;
  preview.replaceWith(field);
  const codeHelp = document.querySelector('#indispoCode + small');
  if (codeHelp) codeHelp.textContent = 'Saisissez le code puis choisissez le motif. Le code 00 supprime immédiatement l’équipage.';

  const addressInput = document.getElementById('indispoAddress');
  const numberInput = document.getElementById('indispoStreetNumber');
  const fullAddress = () => [numberInput.value.trim(), addressInput.value.trim()].filter(Boolean).join(' ');
  let selectedAddress = null;
  const lookup = window.phenixAddresses.attach({
    input: addressInput,
    additionalInput: numberInput,
    list: document.getElementById('indispoAddressSuggestions'),
    query: fullAddress,
    onEdit() { selectedAddress = null; },
    select(item) {
      if (item.number) {
        numberInput.value = item.number;
        addressInput.value = item.label.replace(/^\S+\s+/, '').replace(/^(bis|ter|quater)\s+/i, '');
      } else {
        addressInput.value = item.label;
      }
      if (item.number || !numberInput.value.trim()) selectedAddress = item;
    }
  });

  const originalRenderCrews = window.renderCrews;
  window.renderCrews = function renderCrewsWithAddresses() {
    originalRenderCrews();
    const rows = document.querySelectorAll('#crewRows tr');
    (S.crews || []).forEach((crew, index) => {
      if (!crew.interventionAddress || !rows[index]?.cells[3]) return;
      const address = document.createElement('div');
      address.className = 'crewInterventionAddress';
      address.textContent = crew.interventionAddress;
      rows[index].cells[3].append(address);
    });
    document.dispatchEvent(new Event('phenix:crews-rendered'));
  };

  window.updateIndispoPreview = function syncInterventionNature() {
    const code = String(document.getElementById('indispoCode')?.value || '').trim().toUpperCase();
    const option = [...document.getElementById('indispoSelect').options].find(item => item.dataset.code === code);
    if (option) document.getElementById('indispoSelect').value = option.value;
  };

  const originalOpenIndispo = window.openIndispo;
  window.openIndispo = function openIndispoWithAddress(id) {
    originalOpenIndispo(id);
    addressInput.value = '';
    numberInput.value = '';
    selectedAddress = null;
    lookup.close();
  };

  window.setIndispo = async function setIndispoWithAddress() {
    lookup.close();
    try {
      const id = document.getElementById('indispoId').value;
      const typed = String(document.getElementById('indispoCode').value || '').trim().toUpperCase();
      if (typed === '00') {
        await api('/api/crew/' + id, { method: 'DELETE' });
        closeModal('indispoModal'); await refresh(); return;
      }
      const found = findChoiceByCode(typed);
      const nature = parseInterventionLine(document.getElementById('indispoSelect').value || '');
      const payload = {
        status: 'INDISPO',
        code: found?.code || typed || nature.code,
        intervention: found?.intervention || nature.label || 'Intervention',
        address: selectedAddress?.label || (addressInput.value.trim() ? fullAddress() : ''),
        location: selectedAddress?.location,
        source: 'nature', eventId: ''
      };
      await api('/api/crew/' + id + '/status', { method: 'POST', body: JSON.stringify(payload) });
      closeModal('indispoModal'); await refresh();
    } catch (error) {
      alert('Impossible de modifier le statut : ' + error.message);
    }
  };

  document.addEventListener('keydown', event => {
    if (event.target?.id !== 'indispoCode' || event.key !== 'Enter') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (String(event.target.value || '').trim() === '00') window.setIndispo();
    else { window.updateIndispoPreview(); addressInput.focus(); }
  }, true);
})();
