import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'node-html-parser';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { canonicalBase, atDocsRoot, docsUrl } from '../shared/docs-urls.mjs';
import { catalogue } from './context.mjs';

const markdown = new NodeHtmlMarkdown();

async function readArticle(dist, base, url) {
  const route = url.pathname.slice(base.pathname.length);
  const file = path.join(dist, !route || route.endsWith('/') ? route + 'index.html' : route);
  const html = await readFile(file, 'utf8');
  const doc = parse(base.href === docsUrl ? atDocsRoot(html) : html);
  const main = doc.querySelector('main');
  if (!main?.querySelector('h1') || doc.querySelector('link[rel=canonical]')?.getAttribute('href') !== url.href) {
    throw new Error('Missing article or incorrect canonical: ' + url.href);
  }
  for (const node of main.querySelectorAll('.header-anchor, button.copy, span.lang, script, style')) node.remove();
  for (const link of main.querySelectorAll('a[href]')) link.setAttribute('href', new URL(link.getAttribute('href'), url).href);
  // Syntax highlighting splits code across spans. Preserve the rendered code and line breaks.
  for (const code of main.querySelectorAll('pre code')) code.set_content(code.rawText);
  return { title: doc.querySelector('title').text.trim(), main };
}

function searchText(article, url, context = []) {
  return [article.title, url.href, ...context, '', markdown.translate(article.main.toString()), ''].join('\n');
}

async function sdkReferences(dist, base, sdk, urls, guides) {
  const api = new URL(sdk.id + '/api/', base);
  const typePages = new Map();
  for (const url of urls) {
    const match = /^(?:interfaces|type-aliases|enumerations)\/([^/]+)\.html$/.exec(url.href.slice(api.href.length));
    if (match) typePages.set(url.href, { symbol: match[1], usedBy: new Set() });
  }
  const symbols = new Set(guides.match(/\b[A-Z][A-Za-z0-9_$]*\b/g));
  const methods = new Set(sdk.referenceHelp.map(({ client, method }) => client + '.' + method));
  // Keep the receiver inside its example. URLSearchParams.get() is unrelated to RestClientV5.get().
  for (const [, code] of guides.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)) {
    const clients = new Map(Array.from(code.matchAll(/\b(\w+)\s*=\s*new\s+(\w+)\s*\(/g), match => [match[1], match[2]]));
    for (const [, receiver, method] of code.matchAll(/\b(\w+)\.(\w+)\s*\(/g)) {
      if (clients.has(receiver)) methods.add(clients.get(receiver) + '.' + method);
    }
  }
  const anchorLinks = new Set(Array.from(guides.matchAll(/\]\(([^()\s]+#[^()\s]+)\)/g), match => match[1]));
  const pages = [];
  for (const client of sdk.clients) {
    const url = new URL('classes/' + client + '.html', api);
    if (!urls.some(entry => entry.href === url.href)) throw new Error(sdk.name + ' client is missing from the sitemap: ' + client);
    const article = await readArticle(dist, base, url);
    // Follow types only in the constructor and methods used or linked by the guides.
    for (const heading of article.main.querySelectorAll('h3')) {
      const member = heading.text.trim().replace(/\(\)$/, '');
      if (heading.id !== 'constructor' && !methods.has(client + '.' + member) && !anchorLinks.has(url.href + '#' + heading.id)) continue;
      for (let node = heading.nextElementSibling; node && !['H1', 'H2', 'H3'].includes(node.tagName); node = node.nextElementSibling) {
        for (const link of node.querySelectorAll('a[href]')) {
          const type = typePages.get(link.getAttribute('href').split('#')[0]);
          if (type) type.usedBy.add(heading.id === 'constructor' ? 'new ' + client : client + '.' + member);
        }
      }
    }
    pages.push({ url: url.href, docKind: 'api_reference', text: searchText(article, url, [sdk.name + ' SDK API reference for ' + client]) });
  }
  for (const [href, { symbol, usedBy }] of typePages) {
    if (!usedBy.size && !symbols.has(symbol)) continue;
    const url = new URL(href);
    const article = await readArticle(dist, base, url);
    const context = [sdk.name + ' SDK API reference for ' + symbol];
    if (usedBy.size) context.push('Used by ' + [...usedBy].sort().join(', ') + '.');
    const properties = article.main.querySelector('h2#properties')?.nextElementSibling;
    if (properties?.tagName === 'TABLE' && properties.querySelector('th')?.text.trim() === 'Property') {
      const fields = properties.querySelectorAll('tbody tr').map(row => row.querySelector('td')?.text.trim());
      const required = fields.filter(name => name && !name.endsWith('?'));
      if (required.length) context.push('Required fields on ' + symbol + ': ' + required.join(', ') + '.');
    }
    pages.push({ url: href, docKind: 'api_reference', text: searchText(article, url, context) });
  }
  return pages;
}

export async function collectPages(dist) {
  const manifest = JSON.parse(await readFile(path.join(dist, 'build-manifest.json'), 'utf8'));
  if (!manifest.indexable) throw new Error('Search requires an indexable Pages build.');
  const base = canonicalBase(manifest.siteUrl);
  const sitemap = await readFile(path.join(dist, 'sitemap.xml'), 'utf8');
  const pages = [];
  const sections = new Map((await catalogue()).map(sdk => [sdk.id, { sdk, api: [], guides: [] }]));
  for (const entry of parse(sitemap).querySelectorAll('loc')) {
    const url = new URL(entry.text);
    if (!url.href.startsWith(base.href) || url.search || url.hash) throw new Error('Unexpected sitemap URL: ' + url);
    const route = url.pathname.slice(base.pathname.length);
    const segments = route.split('/');
    const [id, section] = segments;
    const group = sections.get(id);
    if (section === 'api') group?.api.push(url);
    if (segments.includes('api')) continue;
    const text = searchText(await readArticle(dist, base, url), url);
    pages.push({ url: url.href, text });
    group?.guides.push(text);
  }
  // Resolve guide symbols within their SDK. Many packages share client and type names.
  for (const { sdk, api, guides } of sections.values()) {
    if (api.length) pages.push(...await sdkReferences(dist, base, sdk, api, guides.join('\n')));
  }
  if (!pages.length || new Set(pages.map(p => p.url)).size !== pages.length) throw new Error('Empty or duplicate search pages.');
  return { revision: manifest.documentationRevision, siteUrl: base.href, pages };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const bundle = await collectPages(process.argv[2]);
  await writeFile(process.argv[3], JSON.stringify(bundle));
  console.log('Prepared ' + bundle.pages.length + ' documentation pages for AI Search, including ' +
    bundle.pages.filter(page => page.docKind === 'api_reference').length + ' SDK API references.');
}
