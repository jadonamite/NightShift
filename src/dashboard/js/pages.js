function itemRow(row) {
  const metaEl = row.meta ? h('small', { class: 'ln-item-meta' }, row.meta) : null;
  const nameEl = h('span', {}, h('b', { class: 'ln-item-name' }, row.name), metaEl);

  const tagsEl = h('span', { class: 'ln-tags' });
  let hasTags = false;
  if (row.tags) {
    for (const tag of row.tags) {
      const tone = tag.tone === 'red' || tag.tone === 'gold' ? tag.tone : 'plain';
      tagsEl.appendChild(h('span', { class: 'ln-tag' + (tone !== 'plain' ? ' ' + tone : '') }, tag.text));
      hasTags = true;
    }
  }

  return h('li', { class: 'ln-item' }, nameEl, hasTags ? tagsEl : null);
}

function listFor(section, needle) {
  let rows = section.rows || [];
  if (needle) {
    const n = needle.toLowerCase();
    rows = rows.filter(
      (row) => (row.name || '').toLowerCase().includes(n) || (row.meta || '').toLowerCase().includes(n)
    );
  }

  if (rows.length === 0) {
    if ((section.rows || []).length === 0) {
      return h('p', { class: 'ln-none' }, section.empty);
    }
    return h('p', { class: 'ln-none' }, `Nothing matches that search.`);
  }

  const list = h('ul', { class: 'ln-list' });
  const shown = rows.slice(0, 400);
  for (const row of shown) {
    list.appendChild(itemRow(row));
  }
  if (rows.length > 400) {
    list.appendChild(h('li', { class: 'ln-item' }, `Showing 400 of ${rows.length}. Search to narrow it down.`));
  }
  return list;
}

function renderPage(page) {
  const stats = h('div', { class: 'ln-stats', role: 'tablist', style: { '--cols': String(page.sections.length) } });
  const cards = [];
  for (const section of page.sections) {
    const span = h('span', { class: 'ln-stat-n' });
    countTo(span, section.value);
    const card = h(
      'button',
      {
        class: 'ln-stat',
        role: 'tab',
        'aria-selected': cards.length === 0 ? 'true' : 'false',
        'data-section': section.key,
        on: { click: () => selectStat(section) }
      },
      span,
      h('b', {}, section.label),
      section.note ? h('small', {}, section.note) : null
    );
    stats.appendChild(card);
    cards.push(card);
  }

  function selectStat(section) {
    currentSection = section;
    input.value = '';
    for (const card of cards) {
      card.setAttribute('aria-selected', card.dataset.section === section.key ? 'true' : 'false');
    }
    listContainer.replaceChildren(listFor(currentSection, ''));
  }

  const header = h(
    'header',
    { class: 'ln-phead' },
    h('div', {}, h('h1', { class: 'ln-display' }, page.title), h('p', {}, page.subtitle)),
    themeButton()
  );

  const input = h('input', {
    type: 'search',
    placeholder: page.search,
    'aria-label': page.search,
    on: { input: () => filterList() }
  });

  const search = h('label', { class: 'ln-search' }, icon('search', 16), input);

  let currentSection = page.sections[0];
  const listContainer = h('div', {}, listFor(currentSection, ''));

  function filterList() {
    listContainer.replaceChildren(listFor(currentSection, input.value));
  }

  return h('div', { class: 'ln-page' }, header, stats, search, listContainer);
}

function navItems() {
  return [{ key: 'overview', label: 'Overview', icon: 'overview' }].concat(data.pages);
}

function navButton(item, className) {
  return h(
    'button',
    {
      class: className,
      'data-page': item.key,
      on: { click: () => { location.hash = item.key; } }
    },
    icon(item.icon, 20),
    h('span', {}, item.label)
  );
}

function frame() {
  const brand = h(
    'div',
    { class: 'ln-brand' },
    h('span', { class: 'ln-badge' }, icon('lamp', 20)),
    h('span', {}, h('b', { class: 'ln-display' }, data.product), h('small', {}, data.tagline))
  );

  const nav = h('nav', { class: 'ln-nav', 'aria-label': 'Main' });
  const foot = h(
    'div',
    { class: 'ln-foot' },
    h('span', { class: 'ln-avatar' }, icon('lamp', 16)),
    h('span', {}, h('b', {}, data.footer.name), h('small', {}, data.footer.line))
  );
  const side = h('aside', { class: 'ln-side' }, brand, nav, foot);

  const topBar = h('div', { class: 'ln-top-bar' }, h('span', { class: 'ln-badge' }, icon('lamp', 18)), h('b', { class: 'ln-display' }, data.product));

  const main = h('main', { class: 'ln-panel' });

  const bottom = h('nav', { class: 'ln-bottom', 'aria-label': 'Main' });

  for (const item of navItems()) {
    nav.appendChild(navButton(item, 'ln-link'));
    bottom.appendChild(navButton(item));
  }

  return [side, topBar, main, bottom];
}

function show() {
  const page = data.pages.find((p) => p.key === location.hash.slice(1));
  const key = page ? page.key : 'overview';
  state.page = key;
  const main = document.querySelector('.ln-panel');
  main.replaceChildren(page ? renderPage(page) : renderOverview());
  for (const btn of document.querySelectorAll('[data-page]')) {
    if (btn.dataset.page === key) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  }
  window.scrollTo(0, 0);
}

const app = document.getElementById('app');
app.replaceChildren(...frame());
window.addEventListener('hashchange', show);
show();
