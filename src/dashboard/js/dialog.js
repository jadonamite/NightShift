const DETAIL_MAX_ROWS = 200;

let lastOpener = null;
const dialog = document.getElementById('dialog');

dialog.addEventListener('click', (event) => {
  if (event.target === dialog) dialog.close();
});

dialog.addEventListener('close', () => {
  if (lastOpener) {
    lastOpener.focus();
    lastOpener = null;
  }
});

function setDialogPosition(opener) {
  if (!opener) return;
  const rect = opener.getBoundingClientRect();
  const x = rect.left + rect.width / 2 - window.innerWidth / 2;
  const y = rect.top + rect.height / 2 - window.innerHeight / 2;
  dialog.style.setProperty('--dlg-x', `${x}px`);
  dialog.style.setProperty('--dlg-y', `${y}px`);
}

function openDialog(sheet, opener) {
  dialog.replaceChildren(sheet);
  setDialogPosition(opener);
  lastOpener = opener || null;
  dialog.showModal();
  dialog.setAttribute('aria-labelledby', sheet.querySelector('h2').id);
}

function rowMeter(item, max) {
  const ratio = max > 0 ? item.value / max : 0;
  return h('span', { class: 'ln-meter' }, h('i', { style: { width: `${(ratio * 100).toFixed(0)}%` } }));
}

function breakdownRow(item, max) {
  const namePart = h('span', {}, item.name, rowMeter(item, max));
  const valueText = item.of !== undefined ? `${item.value} / ${item.of}` : String(item.value);
  const right = h('span', { class: 'ln-count' }, h('b', {}, valueText));
  return h('li', { class: 'ln-row' }, namePart, right);
}

function buildBreakdown(detail) {
  const max = Math.max(...detail.breakdown.map((item) => item.of ?? item.value));
  const rows = detail.breakdown.map((item) => breakdownRow(item, max));
  return h('ul', { class: 'ln-rows' }, ...rows);
}

function buildList(list) {
  const rows = [];
  const shown = list.rows.slice(0, DETAIL_MAX_ROWS);
  for (const row of shown) {
    rows.push(h('li', { class: 'ln-row' },
      h('span', {}, row.name),
      h('small', { class: 'ln-item-meta' }, row.meta)
    ));
  }
  if (shown.length === 0) {
    rows.push(h('li', { class: 'ln-row' }, 'Nothing here.'));
  } else if (list.rows.length > DETAIL_MAX_ROWS) {
    rows.push(h('li', { class: 'ln-row' }, `Showing ${DETAIL_MAX_ROWS} of ${list.total}`));
  }
  return h('ul', { class: 'ln-rows ln-scroll' }, ...rows);
}

function buildLists(detail) {
  const lists = detail.lists && detail.lists.length ? detail.lists : [];
  if (!lists.length) return null;
  const listsBox = h('div', { class: 'ln-lists', role: 'tablist' });
  const pills = [];
  const showList = (index) => {
    listHolder.replaceChildren(buildList(lists[index]));
    pills.forEach((pill, pillIndex) => {
      pill.setAttribute('aria-selected', String(pillIndex === index));
    });
  };
  lists.forEach((list, index) => {
    const pill = h('button', {
      class: 'ln-pill',
      type: 'button',
      role: 'tab',
      'aria-selected': String(index === 0),
      on: { click: () => showList(index) }
    }, `${list.label} · ${list.total}`);
    pills.push(pill);
    listsBox.appendChild(pill);
  });
  const listHolder = h('div', { class: 'ln-list-holder' });
  showList(0);
  tabKeys(listsBox);
  return [listsBox, listHolder];
}

function attentionTitle(count) {
  if (count === 0) return 'Nothing needs you';
  if (count === 1) return '1 thing needs you';
  return `${count} things need you`;
}

function sheet(titleId, title, ...parts) {
  return h('div', { class: 'ln-sheet' },
    h('button', { class: 'ln-close', 'aria-label': 'Close', type: 'button', on: { click: () => dialog.close() } }, icon('close', 20)),
    h('h2', { id: titleId }, title),
    ...parts
  );
}

function openDetail(detail, opener) {
  const titleId = 'dlg-detail-title';
  const parts = [];
  if (detail.big) parts.push(h('div', { class: 'ln-big' }, h('b', {}, detail.big)));
  if (detail.note) parts.push(h('p', { class: 'ln-note' }, detail.note));
  if (detail.breakdownLabel && detail.breakdown && detail.breakdown.length) {
    parts.push(h('p', { class: 'ln-note' }, detail.breakdownLabel));
    parts.push(buildBreakdown(detail));
  }
  const listsPart = buildLists(detail);
  if (listsPart) parts.push(...listsPart);
  openDialog(sheet(titleId, detail.title, ...parts), opener);
}

const NEED_ICONS = { Check: 'shield', Job: 'heartbeat', Commit: 'branch', Backup: 'archive', Shift: 'lamp' };

function needCard(item) {
  return h('li', { class: item.tag === 'Check' ? 'ln-need is-main' : 'ln-need' },
    h('span', { class: 'ln-need-icon' }, icon(NEED_ICONS[item.tag] || 'warning', 20)),
    h('b', {}, item.title),
    h('small', {}, item.why),
    h('em', {}, item.tag)
  );
}

function openAttention(opener) {
  const items = data.attention || [];
  const titleId = 'dlg-attention-title';
  const sheetEl = sheet(titleId, attentionTitle(items.length),
    h('p', { class: 'ln-note' }, items.length === 0 ? 'No secrets, no failing jobs and nothing forgotten.' : 'Most urgent first.'),
    h('ul', { class: 'ln-deck', tabindex: '0', 'aria-labelledby': titleId }, ...items.map(needCard))
  );
  sheetEl.classList.add('ln-needs');
  openDialog(sheetEl, opener);
}

function openSummary(opener) {
  const paragraphs = (data.summary || '').split(/\n\n+/).filter((p) => p.trim().length > 0);
  const titleId = 'dlg-summary-title';
  const sheetEl = sheet(titleId, 'The night in short',
    ...paragraphs.map((p) => h('p', { class: 'ln-text' }, p))
  );
  openDialog(sheetEl, opener);
}
