function shape(tag, attributes, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const key in attributes) {
    el.setAttribute(key, attributes[key]);
  }
  for (const child of children) {
    el.appendChild(child);
  }
  return el;
}

function choose(buttons, index, attribute) {
  for (let i = 0; i < buttons.length; i++) {
    buttons[i].setAttribute(attribute, String(i === index));
  }
}

function gauge() {
  const pct = Math.min(100, Math.max(0, data.gauge.pct));
  const svg = shape('svg', {
    viewBox: '0 0 210 130',
    'aria-hidden': 'true'
  });
  const track = shape('path', {
    d: 'M15 120 A90 90 0 0 1 195 120',
    fill: 'none',
    'stroke-width': '10',
    stroke: 'var(--ln-line)'
  });
  const value = shape('path', {
    d: 'M15 120 A90 90 0 0 1 195 120',
    fill: 'none',
    'stroke-width': '10',
    stroke: 'var(--ln-ink)',
    'class': 'ln-arc',
    'pathLength': '100',
    'stroke-dasharray': '100',
    'stroke-dashoffset': String(100 - pct)
  });
  svg.appendChild(track);
  svg.appendChild(value);
  const b = document.createElement('b');
  const label = document.createElement('span');
  label.textContent = data.gauge.label;
  const v = document.createElement('div');
  v.className = 'ln-gauge-v';
  v.appendChild(b);
  v.appendChild(label);
  countTo(b, pct + '%');
  const outer = document.createElement('div');
  outer.className = 'ln-gauge';
  outer.setAttribute('role', 'img');
  outer.setAttribute('aria-label', `${pct}% ${data.gauge.label}`);
  outer.appendChild(svg);
  outer.appendChild(v);
  return outer;
}

function left() {
  const delta = document.createElement('div');
  delta.className = 'ln-delta';
  const score = document.createElement('div');
  score.className = 'ln-score';
  const pills = [];

  function show(index) {
    state.hero = index;
    choose(pills, index, 'aria-selected');
    const figure = data.hero[index];
    delta.textContent = figure.delta;
    countTo(score, figure.value);
    score.title = figure.sub;
  }

  const greet = document.createElement('p');
  greet.className = 'ln-greet';
  greet.textContent = data.greeting + (data.dryRun ? ' · Dry run' : '');

  const level = document.createElement('span');
  level.className = 'ln-level';
  level.textContent = data.level;
  const title = document.createElement('h1');
  title.className = 'ln-title';
  title.textContent = data.name;
  const nameDiv = document.createElement('div');
  nameDiv.className = 'ln-name';
  nameDiv.appendChild(level);
  nameDiv.appendChild(title);

  const pillList = document.createElement('div');
  pillList.className = 'ln-pills';
  pillList.setAttribute('role', 'tablist');
  pillList.setAttribute('aria-label', 'Who to count');

  for (let i = 0; i < data.hero.length; i++) {
    const button = document.createElement('button');
    button.className = 'ln-pill';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(i === 0));
    button.textContent = data.hero[i].label;
    button.addEventListener('click', () => show(i));
    pills.push(button);
    pillList.appendChild(button);
  }

  const heroInner = document.createElement('div');
  heroInner.appendChild(delta);
  heroInner.appendChild(score);

  const hero = document.createElement('div');
  hero.className = 'ln-hero';
  hero.appendChild(heroInner);
  hero.appendChild(gauge());

  tabKeys(pillList);
  show(state.hero);

  const outer = document.createElement('div');
  outer.appendChild(greet);
  outer.appendChild(nameDiv);
  outer.appendChild(pillList);
  outer.appendChild(hero);
  return outer;
}

function tileCard(tile, index) {
  const ic = document.createElement('span');
  ic.className = 'ln-ic';
  ic.appendChild(icon(tile.icon, 18));
  if (tile.alert) {
    ic.appendChild(document.createElement('i'));
    ic.lastChild.className = 'ln-dot';
  }

  const go = document.createElement('button');
  go.className = 'ln-go';
  go.setAttribute('aria-label', 'Open ' + tile.label);
  go.appendChild(icon('arrow', 16));
  go.addEventListener('click', () => openDetail(tile.detail, go));

  const head = document.createElement('div');
  head.className = 'ln-head';
  head.appendChild(ic);
  head.appendChild(go);

  const lab = document.createElement('div');
  lab.className = 'ln-lab';
  lab.textContent = tile.label;

  const n = document.createElement('span');
  n.className = 'n';
  countTo(n, tile.value);

  const unit = document.createElement('small');
  unit.textContent = tile.unit;

  const val = document.createElement('div');
  val.className = 'ln-val';
  val.appendChild(n);
  val.appendChild(unit);

  const mid = document.createElement('div');
  mid.appendChild(lab);
  mid.appendChild(val);

  const article = document.createElement('article');
  article.className = tile.glass ? 'ln-tile is-glass' : 'ln-tile';
  article.style.setProperty('--i', String(index));
  article.appendChild(head);
  article.appendChild(mid);
  return article;
}

function attentionBar() {
  const button = document.createElement('button');
  button.className = 'ln-attn' + (data.attention.length === 0 ? ' is-calm' : '');
  const i = document.createElement('i');
  i.setAttribute('aria-hidden', 'true');
  const first = document.createElement('span');
  first.appendChild(i);
  first.appendChild(document.createTextNode(attentionTitle(data.attention.length)));
  const second = document.createElement('span');
  second.className = 'ln-go';
  second.setAttribute('aria-hidden', 'true');
  second.appendChild(icon('arrow', 16));
  button.appendChild(first);
  button.appendChild(second);
  button.addEventListener('click', () => openAttention(button));
  return button;
}

function right() {
  const grid = document.createElement('div');
  grid.className = 'ln-grid';
  const tabs = [];
  const tabList = document.createElement('div');
  tabList.className = 'ln-tabs';
  tabList.setAttribute('role', 'tablist');
  tabList.setAttribute('aria-label', 'Figures');

  function show(index) {
    state.tab = index;
    choose(tabs, index, 'aria-selected');
    grid.replaceChildren(...data.tabs[index].tiles.map((tile, i) => tileCard(tile, i)));
  }

  for (let i = 0; i < data.tabs.length; i++) {
    const button = document.createElement('button');
    button.className = 'ln-pill';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(i === 0));
    button.textContent = data.tabs[i].label;
    button.addEventListener('click', () => show(i));
    tabs.push(button);
    tabList.appendChild(button);
  }

  const tabRow = document.createElement('div');
  tabRow.className = 'ln-tabrow';
  tabRow.appendChild(tabList);
  tabRow.appendChild(themeButton());

  const actions = document.createElement('div');
  actions.className = 'ln-actions';
  const cta = document.createElement('button');
  cta.className = 'ln-cta';
  const ctaText = document.createElement('span');
  ctaText.className = 'ln-cta-text';
  ctaText.textContent = 'Read the summary';
  const ctaChip = document.createElement('span');
  ctaChip.className = 'ln-cta-chip';
  ctaChip.appendChild(icon('note', 15));
  cta.appendChild(ctaText);
  cta.appendChild(ctaChip);
  cta.addEventListener('click', () => openSummary(cta));
  actions.appendChild(cta);

  tabKeys(tabList);
  show(state.tab);

  const outer = document.createElement('div');
  outer.appendChild(tabRow);
  outer.appendChild(grid);
  outer.appendChild(attentionBar());
  outer.appendChild(actions);
  return outer;
}

function chart(series) {
  const points = series.points;
  let anyPositive = false;
  for (const point of points) {
    if (point.n > 0) {
      anyPositive = true;
      break;
    }
  }
  if (!anyPositive) {
    const empty = document.createElement('p');
    empty.className = 'ln-empty';
    empty.textContent = data.history.empty;
    return empty;
  }

  let top = 0;
  for (const point of points) {
    if (point.n > top) {
      top = point.n;
    }
  }
  top = Math.ceil(top / 10) * 10;
  if (top < 10) {
    top = 10;
  }

  const ylTop = document.createElement('span');
  ylTop.className = 'ln-yl';
  ylTop.style.top = '0';
  ylTop.textContent = String(top);

  const ylMid = document.createElement('span');
  ylMid.className = 'ln-yl';
  ylMid.style.top = '50%';
  ylMid.textContent = String(top / 2);

  const container = document.createElement('div');
  container.className = 'ln-chart';
  container.appendChild(ylTop);
  container.appendChild(ylMid);

  const buttons = [];
  const tip = document.createElement('div');
  tip.className = 'ln-tip';
  const tipB = document.createElement('b');
  const tipSpan = document.createElement('span');
  tip.appendChild(tipB);
  tip.appendChild(tipSpan);
  container.appendChild(tip);

  function pick(index) {
    for (let i = 0; i < buttons.length; i++) {
      buttons[i].className = i === index ? 'is-on' : '';
    }
    const point = points[index];
    tipB.textContent = String(point.n);
    tipSpan.textContent = point.at;
    const f = (index + 0.5) / points.length;
    tip.style.left = 'calc(40px + (100% - 40px) * ' + f + ')';
    if (f > 0.7) {
      tip.style.transform = 'translateX(-100%)';
    } else if (f < 0.3) {
      tip.style.transform = 'translateX(0)';
    } else {
      tip.style.transform = 'translateX(-50%)';
    }
  }

  let picked = -1;
  let bestN = -1;
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].n > 0 && points[i].n > bestN) {
      bestN = points[i].n;
      picked = i;
    }
  }
  if (picked === -1) {
    picked = 0;
  }

  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const button = document.createElement('button');
    button.style.setProperty('--h', String(Math.round((point.n / top) * 100)) + '%');
    button.style.setProperty('--i', String(i));
    button.setAttribute('aria-label', point.at + ': ' + String(point.n));
    button.addEventListener('mouseenter', () => pick(i));
    button.addEventListener('focus', () => pick(i));
    button.addEventListener('click', () => pick(i));
    buttons.push(button);
    container.appendChild(button);
  }

  pick(picked);
  return container;
}

function band() {
  const section = document.createElement('section');
  section.className = 'ln-band';
  section.setAttribute('aria-labelledby', 'ln-hist');

  const notch = document.createElement('span');
  notch.className = 'ln-notch';
  notch.setAttribute('aria-hidden', 'true');

  const h2 = document.createElement('h2');
  h2.id = 'ln-hist';
  h2.textContent = data.history.title;

  const seg = document.createElement('div');
  seg.className = 'ln-seg';
  const segButtons = [];

  const holder = document.createElement('div');

  function show(index) {
    state.series = index;
    choose(segButtons, index, 'aria-pressed');
    holder.replaceChildren(chart(data.history.series[index]));
  }

  if (data.history.series.length === 0) {
    holder.appendChild(document.createElement('p'));
    holder.lastChild.className = 'ln-empty';
    holder.lastChild.textContent = data.history.empty;
  } else {
    for (let i = 0; i < data.history.series.length; i++) {
      const button = document.createElement('button');
      button.setAttribute('aria-pressed', String(i === 0));
      button.textContent = data.history.series[i].label;
      button.addEventListener('click', () => show(i));
      segButtons.push(button);
      seg.appendChild(button);
    }
    show(state.series);
  }

  const bhead = document.createElement('div');
  bhead.className = 'ln-bhead';
  bhead.appendChild(h2);
  bhead.appendChild(seg);

  section.appendChild(notch);
  section.appendChild(bhead);
  section.appendChild(holder);
  return section;
}

function renderOverview() {
  const light = document.createElement('div');
  light.className = 'ln-light';
  light.setAttribute('aria-hidden', 'true');

  const top = document.createElement('section');
  top.className = 'ln-top';
  top.appendChild(left());
  top.appendChild(right());

  const bandEl = band();

  const outer = document.createElement('div');
  outer.className = 'ln-ov';
  outer.appendChild(light);
  outer.appendChild(top);
  outer.appendChild(bandEl);
  return outer;
}
