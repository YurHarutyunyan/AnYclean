// Plain server-rendered pages for the privacy policy and the terms, opened from the app in a browser.
import { type Context, Hono } from 'hono';
import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';

import { privacy } from './privacy';
import { renderSupport, SUPPORT_TITLES } from './support';
import { terms } from './terms';

export type LegalDoc = {
  title: string;
  /** Shown at the top until a lawyer has checked the text. */
  draft: string;
  updated: string;
  blocks: (['h', string] | ['p', string] | ['ul', string[]])[];
};

export const LEGAL_LANGUAGES = ['hy', 'ru', 'en'] as const;
type Lang = (typeof LEGAL_LANGUAGES)[number];
export const LANGUAGE_NAMES: Record<Lang, string> = { hy: 'Հայերեն', ru: 'Русский', en: 'English' };
const DOCS = { privacy, terms };
type DocName = keyof typeof DOCS;

export const STYLE = raw(`<style>
:root { --bg:#F5F6F9; --card:#fff; --text:#1A1C36; --muted:#5E6179; --line:#E0E2EB; --ink:#262A55;
  --tuff:#F2D6C9; --mark:#F8EAD2; }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--text);
  font:16px/1.55 "Noto Sans Armenian", "Noto Sans", system-ui, -apple-system, sans-serif; }
main { max-width:680px; margin:0 auto; padding:20px 16px 48px; }
nav { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:16px; }
nav a { padding:6px 12px; border-radius:999px; border:1px solid var(--line); background:var(--card);
  color:var(--ink); text-decoration:none; font-size:14px; }
nav a.on { background:var(--ink); border-color:var(--ink); color:#fff; }
.draft { background:var(--tuff); border-radius:12px; padding:12px 14px; font-weight:600; margin-bottom:20px; }
h1 { font-size:28px; line-height:1.2; margin:0 0 4px; }
.updated { color:var(--muted); font-size:14px; margin:0 0 20px; }
h2 { font-size:19px; margin:28px 0 8px; }
p, li { margin:0 0 8px; }
ul { padding-left:20px; margin:0 0 8px; }
mark { background:var(--mark); color:inherit; border-radius:4px; padding:0 3px; }
footer { margin-top:32px; padding-top:16px; border-top:1px solid var(--line); }
footer a { color:var(--ink); }
</style>`);

/** Escapes the text, then highlights [placeholders] that are still to be filled in. */
export function text(value: string): HtmlEscapedString | Promise<HtmlEscapedString> {
  const parts = value.split(/(\[[^\]]+\])/);
  return html`${parts.map((part, i) => (i % 2 ? html`<mark>${part}</mark>` : part))}`;
}

function page(name: DocName, lang: Lang) {
  const doc = DOCS[name][lang];
  const other: DocName = name === 'privacy' ? 'terms' : 'privacy';
  return html`<!doctype html>
    <html lang="${lang}">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>${doc.title} · Havaqarar</title>
        ${STYLE}
      </head>
      <body>
        <main>
          <nav>
            ${LEGAL_LANGUAGES.map(
              (l) =>
                html`<a href="/legal/${name}?lang=${l}" class="${l === lang ? 'on' : ''}" hreflang="${l}"
                  >${LANGUAGE_NAMES[l]}</a
                >`,
            )}
          </nav>
          <div class="draft" role="note">${doc.draft}</div>
          <h1>${doc.title}</h1>
          <p class="updated">${text(doc.updated)}</p>
          ${doc.blocks.map(([kind, content]) =>
            kind === 'h'
              ? html`<h2>${content}</h2>`
              : kind === 'p'
                ? html`<p>${text(content)}</p>`
                : html`<ul>
                    ${content.map((item) => html`<li>${text(item)}</li>`)}
                  </ul>`,
          )}
          <footer>
            <a href="/legal/${other}?lang=${lang}">${DOCS[other][lang].title}</a> ·
            <a href="/support?lang=${lang}">${SUPPORT_TITLES[lang]}</a>
          </footer>
        </main>
      </body>
    </html>`;
}

/** The page language: `?lang=`, else the first supported language in Accept-Language, else Armenian. */
export function pickLang(asked: string | undefined, acceptLanguage?: string): Lang {
  if (LEGAL_LANGUAGES.includes(asked as Lang)) return asked as Lang;
  for (const part of (acceptLanguage ?? '').split(',')) {
    const code = part.trim().slice(0, 2).toLowerCase();
    if (LEGAL_LANGUAGES.includes(code as Lang)) return code as Lang;
  }
  return 'hy';
}

const supportPage = (c: Context) =>
  c.html(renderSupport(pickLang(c.req.query('lang'), c.req.header('accept-language'))));

/** GET /legal/privacy and /legal/terms, in Armenian unless `?lang=ru|en` asks otherwise. */
export const legalRoutes = () =>
  new Hono()
    .get('/:doc{privacy|terms}', (c) => {
      const asked = c.req.query('lang');
      const lang: Lang = LEGAL_LANGUAGES.includes(asked as Lang) ? (asked as Lang) : 'hy';
      return c.html(page(c.req.param('doc') as DocName, lang));
    })
    .get('/support', supportPage);

/** GET /support: where the app stores' "support URL" points (also served at /legal/support). */
export const supportRoutes = () => new Hono().get('/', supportPage);
