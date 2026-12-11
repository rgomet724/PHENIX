'use strict';

(function (scope) {
  function render(root, announcements) {
    const items = (Array.isArray(announcements) ? announcements : [])
      .filter(item => item.enabled !== false && String(item.text || '').trim())
      .slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    const selected = root.dataset.announcementId;
    root.replaceChildren();
    root.hidden = items.length === 0;
    if (!items.length) { delete root.dataset.announcementId; return; }
    const doc = root.ownerDocument;
    const make = (tag, className, text) => {
      const node = doc.createElement(tag);
      node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const carousel = make('section', 'announcement-carousel');
    carousel.setAttribute('aria-label', 'Annonces ARGOS');
    const content = make('div', 'announcement-content');
    content.setAttribute('aria-live', 'polite');
    content.setAttribute('aria-atomic', 'true');
    const title = make('h2', 'announcement-title');
    const subtitle = make('p', 'announcement-subtitle');
    const text = make('p', 'announcement-text');
    content.append(title, subtitle, text);
    carousel.append(content);
    const dots = [];
    let index = Math.max(0, items.findIndex(item => item.id === selected));
    function show(next) {
      index = (next + items.length) % items.length;
      const item = items[index];
      root.dataset.announcementId = item.id || '';
      title.textContent = item.title || 'ATTENTION';
      subtitle.textContent = item.subtitle || '';
      subtitle.hidden = !item.subtitle;
      text.textContent = item.text;
      dots.forEach((dot, i) => dot.setAttribute('aria-pressed', String(i === index)));
    }
    if (items.length > 1) {
      for (const [step, label, symbol] of [[-1, 'Annonce précédente', '‹'], [1, 'Annonce suivante', '›']]) {
        const button = make('button', `announcement-arrow ${step < 0 ? 'previous' : 'next'}`, symbol);
        button.type = 'button';
        button.setAttribute('aria-label', label);
        button.addEventListener('click', () => show(index + step));
        carousel.append(button);
      }
      const navigation = make('div', 'announcement-dots');
      navigation.setAttribute('role', 'group');
      navigation.setAttribute('aria-label', 'Choisir une annonce');
      items.forEach((item, i) => {
        const dot = make('button', 'announcement-dot');
        dot.type = 'button';
        dot.setAttribute('aria-label', `Annonce ${i + 1} : ${item.title || 'ATTENTION'}`);
        dot.addEventListener('click', () => show(i));
        dots.push(dot);
        navigation.append(dot);
      });
      carousel.append(navigation);
    }
    show(index);
    root.append(carousel);
  }
  scope.ArgosAnnouncements = { render };
  if (typeof module !== 'undefined') module.exports = { render };
})(typeof window !== 'undefined' ? window : globalThis);
