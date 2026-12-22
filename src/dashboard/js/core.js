const data = JSON.parse(document.getElementById('data').textContent);
const icons = JSON.parse(document.getElementById('icons').textContent);
const state = { page: 'overview', hero: 0, tab: 0, series: 0, pick: null };

function setProps(el, props) {
  if (!props) {
    return;
  }
  if (props.class) {
    el.className = props.class;
  }
  if (props.text !== undefined && props.text !== null) {
    el.textContent = props.text;
  }
  if (props.on) {
    for (const name of Object.keys(props.on)) {
      const handler = props.on[name];
      if (handler) {
        el.addEventListener(name, handler);
      }
    }
  }
  if (props.style) {
    for (const name of Object.keys(props.style)) {
      const value = props.style[name];
      if (value !== undefined && value !== null && value !== false) {
        el.style.setProperty(name, String(value));
      }
    }
  }
  for (const name of Object.keys(props)) {
    if (name === 'class' || name === 'text' || name === 'on' || name === 'style') {
      continue;
    }
    const value = props[name];
    if (value === null || value === undefined || value === false) {
      continue;
    }
    el.setAttribute(name, value === true ? '' : String(value));
  }
}

function appendChildren(el, children) {
  for (const child of children) {
    if (child === null || child === undefined) {
      continue;
    }
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item === null || item === undefined) {
          continue;
        }
        el.appendChild(nodeOf(item));
      }
      continue;
    }
    el.appendChild(nodeOf(child));
  }
}

function nodeOf(value) {
  if (value instanceof Node) {
    return value;
  }
  if (value === null || value === undefined) {
    return document.createTextNode('');
  }
  return document.createTextNode(String(value));
}

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  setProps(el, props);
  appendChildren(el, children);
  return el;
}

function icon(name, size = 20) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.width = `${size}px`;
  svg.style.height = `${size}px`;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const d = icons[name];
  if (d) {
    path.setAttribute('d', d);
  }
  svg.appendChild(path);
  return svg;
}

function countTo(el, value) {
  const text = String(value);
  const match = /\d+(?:\.\d+)?/.exec(text);
  if (!match) {
    el.textContent = text;
    el.dataset.shown = text;
    return;
  }
  const prefix = text.slice(0, match.index);
  const number = Number(match[0]);
  const suffix = text.slice(match.index + match[0].length);
  const decimals = (match[0].split('.')[1] || '').length;
  const shown = Number(el.dataset.shown || 0);
  const start = shown;
  const end = number;
  const duration = 1400;
  const startTime = performance.now();
  el.countRun = (el.countRun || 0) + 1;
  const run = el.countRun;

  if (calm()) {
    el.textContent = `${prefix}${end.toLocaleString('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
    el.dataset.shown = end;
    return;
  }

  function frame(now) {
    if (el.countRun !== run) {
      return;
    }
    const elapsed = now - startTime;
    let t = Math.min(elapsed / duration, 1);
    t = 1 - Math.pow(2, -10 * t);
    const current = start + (end - start) * t;
    el.textContent = `${prefix}${current.toLocaleString('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
    el.dataset.shown = current;
    if (elapsed < duration) {
      requestAnimationFrame(frame);
      return;
    }
    el.textContent = `${prefix}${end.toLocaleString('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
    el.dataset.shown = end;
  }

  requestAnimationFrame(frame);
}

function calm() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isDark() {
  return document.documentElement.classList.contains('dark');
}

function paintThemeButton(button) {
  const dark = isDark();
  if (dark) {
    button.setAttribute('aria-label', 'Switch to light mode');
    button.replaceChildren(icon('sun'));
  } else {
    button.setAttribute('aria-label', 'Switch to dark mode');
    button.replaceChildren(icon('moon'));
  }
}

function paintThemeButtons() {
  for (const button of document.querySelectorAll('.ln-theme')) {
    paintThemeButton(button);
  }
}

function applyTheme(dark) {
  document.documentElement.classList.toggle('dark', dark);
  try {
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  } catch {
    // ignore storage failures
  }
  paintThemeButtons();
}

function switchTheme(button) {
  const dark = !isDark();
  if (calm() || !document.startViewTransition) {
    applyTheme(dark);
    return;
  }
  const rect = button.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const root = document.documentElement;
  root.dataset.themeSweep = dark ? 'in' : 'out';
  const transition = document.startViewTransition(() => {
    applyTheme(dark);
  });
  const keyframes = dark
    ? [
        { clipPath: `circle(0px at ${x}px ${y}px)` },
        { clipPath: `circle(${reach}px at ${x}px ${y}px)` }
      ]
    : [
        { clipPath: `circle(${reach}px at ${x}px ${y}px)` },
        { clipPath: `circle(0px at ${x}px ${y}px)` }
      ];
  const pseudo = dark ? '::view-transition-new(root)' : '::view-transition-old(root)';
  transition.ready.then(() => {
    root.animate(
      keyframes,
      { duration: 900, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', pseudoElement: pseudo }
    );
  }).catch(() => {});
  transition.finished.finally(() => {
    delete root.dataset.themeSweep;
  }).catch(() => {});
}

function themeButton() {
  const button = document.createElement('button');
  button.className = 'ln-theme';
  paintThemeButton(button);
  button.addEventListener('click', () => {
    switchTheme(button);
  });
  return button;
}

function tabKeys(container) {
  const tabs = Array.from(container.querySelectorAll('[role=tab]'));
  if (tabs.length === 0) {
    return;
  }

  function selectedIndex(tabs) {
    for (let i = 0; i < tabs.length; i++) {
      if (tabs[i].getAttribute('aria-selected') === 'true') {
        return i;
      }
    }
    return 0;
  }

  function setTabIndexes(selected) {
    for (let i = 0; i < tabs.length; i++) {
      tabs[i].setAttribute('tabindex', i === selected ? '0' : '-1');
    }
  }

  const selected = selectedIndex(tabs);
  setTabIndexes(selected);

  function move(delta) {
    const selected = selectedIndex(tabs);
    const next = (selected + delta + tabs.length) % tabs.length;
    setTabIndexes(next);
    tabs[next].focus();
    tabs[next].click();
  }

  container.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      move(+1);
    }
  });

  container.addEventListener('click', (event) => {
    const target = event.target.closest('[role=tab]');
    if (!target || !tabs.includes(target)) {
      return;
    }
    for (const tab of tabs) {
      tab.setAttribute('aria-selected', 'false');
    }
    target.setAttribute('aria-selected', 'true');
    setTabIndexes(selectedIndex(tabs));
  });
}

// Apply the remembered theme when the script starts.
function storedTheme() {
  try {
    return localStorage.getItem('theme');
  } catch {
    return null;
  }
}

if (storedTheme() === 'dark') {
  applyTheme(true);
}
