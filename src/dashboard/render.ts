import { readFileSync } from 'node:fs';
import type { DashboardData } from './types.ts';

const pageDir = new URL('./', import.meta.url);

function read(name: string): string {
  return readFileSync(new URL(name, pageDir), 'utf8');
}

function base64Font(name: string): string {
  const bytes = readFileSync(new URL(name, pageDir));
  return 'data:font/woff2;base64,' + Buffer.from(bytes).toString('base64');
}

const STYLE_FILES = [
  'style.css',
  'shell.css',
  'pages.css',
  'dialog.css',
];
const SCRIPT_FILES = [
  'js/core.js',
  'js/dialog.js',
  'js/overview.js',
  'js/pages.js',
];

function htmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** JSON that cannot end the script element it is written into. */
function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (_match, name: string) => {
    if (!(name in values)) {
      throw new Error(`unknown fill name: ${name}`);
    }
    return values[name];
  });
}

export function renderDashboard(data: DashboardData): string {
  const pageHtml = read('page.html');
  const styleCss = STYLE_FILES.map((name) => read(name)).join('\n');
  const scriptJs = SCRIPT_FILES.map((name) => read(name)).join('\n');
  const iconsJson = read('assets/icons.json');

  const style = fill(styleCss, {
    FONT_OUTFIT: base64Font('assets/outfit.woff2'),
    FONT_SANS: base64Font('assets/public-sans.woff2'),
    FONT_DISPLAY: base64Font('assets/archivo.woff2'),
  });

  return fill(pageHtml, {
    TITLE: htmlEscape(data.name),
    STYLE: style,
    DATA: safeJson(data),
    ICONS: safeJson(JSON.parse(iconsJson)),
    SCRIPT: scriptJs,
  });
}
