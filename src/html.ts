import { readFileSync } from 'node:fs';
import { escapeHTML } from './privacy.js';

// Interpolation is always escaped. Only fragments previously built with the same
// template tag may contribute markup, including arrays of child elements.
class Fragment {
  constructor(readonly value: string) {}
}
type Part = string | number | Fragment | Part[];
function escape(part: Part): string {
  if (Array.isArray(part)) return part.map(escape).join('');
  return part instanceof Fragment ? part.value : escapeHTML(part);
}
export function html(parts: TemplateStringsArray, ...values: Part[]) {
  return new Fragment(parts.reduce((acc, text, i) => acc + text + (i < values.length ? escape(values[i]) : ''), ''));
}

export function plain(markup: string) {
  return markup.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"').replaceAll('&amp;', '&');
}

const style = readFileSync(new URL('../assets/cards.css', import.meta.url), 'utf8');
const fontSets = ['space-grotesk', 'noto-serif-sc', 'noto-sans-sc'].map(name => {
  const file = import.meta.resolve(`@fontsource-variable/${name}/index.css`);
  return [...readFileSync(new URL(file), 'utf8').matchAll(/@font-face\s*\{[^}]*\}/g)].map(([css]) => {
    const ranges = [...css.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/gi)]
      .map(([, a, b]) => [parseInt(a, 16), parseInt(b ?? a, 16)]);
    return { file, css, ranges };
  });
});

// Only inline the local WOFF2 subsets used by the document. No CSS imports,
// external requests or open file-system access in the browser.
function fonts(text: string) {
  const codes = [...new Set(Array.from(text, letter => letter.codePointAt(0)!))].sort((a, b) => a - b);
  const intersects = (ranges: number[][]) => {
    let i = 0;
    for (const [low, high] of ranges) {
      while (i < codes.length && codes[i] < low) i++;
      if (i < codes.length && codes[i] <= high) return true;
    }
    return false;
  };
  return fontSets.flat().filter(({ ranges }) => intersects(ranges)).map(({ file, css }) =>
    css.replace(/url\((\.\/files\/[\w.-]+\.woff2)\)/g, (_, relative) =>
      `url(data:font/woff2;base64,${readFileSync(new URL(relative, file)).toString('base64')})`)
  ).join('\n');
}

export const csp = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

export function documentHTML(markup: string, extraCSS = '') {
  const inline = fonts(plain(markup));
  return `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <meta name="referrer" content="no-referrer">
    <title>AI Wrapped · 本地预览</title><style>${inline}\n${style}\n${extraCSS}</style></head>
    <body>${markup}</body></html>`;
}
