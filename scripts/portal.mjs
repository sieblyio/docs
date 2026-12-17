import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalBase } from '../shared/docs-urls.mjs';
import { root, ids, catalogue } from './context.mjs';
import { analyticsAttributes, context7WidgetAttributes, searchConsoleFile } from '../shared/site-services.mjs';

const escape = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const sitemapLocations = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

export async function assemblePortal(out, manifest) {
  await cp(path.join(root, 'shared/public'), out, { recursive: true });
  await cp(path.join(root, 'shared/portal.css'), path.join(out, 'portal.css'));
  await cp(path.join(root, 'shared/context7.json'), path.join(out, 'context7.json'));
  const site = canonicalBase(manifest.siteUrl);
  const base = new URL(manifest.siteUrl).pathname;
  await cp(path.join(root, 'shared/verification', searchConsoleFile), path.join(out, searchConsoleFile));
  const scriptTag = (attributes) => attributes
    ? `<script ${Object.entries(attributes).map(([name, value]) => `${name}="${escape(value)}"`).join(' ')}></script>`
    : '';
  const analytics = scriptTag(analyticsAttributes(manifest.siteUrl, manifest.indexable, await catalogue()));
  const widget = scriptTag(context7WidgetAttributes());
  const listed = ids.filter((id) => manifest.sdks[id]);
  const cards = listed.map((id) => {
    const sdk = manifest.sdks[id];
    return `<a class="sdk-card" href="${base}${id}/"><div class="card-top"><span class="sdk-icon">${sdk.name[0]}</span><span class="version">v${escape(sdk.version)}</span></div><h2>${escape(sdk.name)}</h2><code>${escape(sdk.packageName)}</code><p>Quickstart, usage guides and API reference.</p><span class="card-link">Read documentation <span aria-hidden="true">→</span></span></a>`;
  }).join('\n');
  const sdkNames = listed.map((id) => manifest.sdks[id].name).join(', ');
  const seo = manifest.indexable ? `<link rel="canonical" href="${escape(site.href)}"><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'Siebly SDK documentation', url: site.href })}</script>` : '';
  await writeFile(path.join(out, 'index.html'), `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>JavaScript and TypeScript SDK documentation | Siebly</title><meta name="description" content="Documentation for Siebly's ${escape(sdkNames)} SDKs. Install a package, make your first request and explore the API reference."><meta name="robots" content="${manifest.indexable ? 'index,follow' : 'noindex,nofollow'}">${seo}${analytics}${widget}<link rel="icon" href="${base}favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="${base}portal.css"></head><body><header><a href="${base}" aria-label="Siebly documentation home"><picture><source media="(prefers-color-scheme: dark)" srcset="${base}brand/siebly-wordmark-dark.svg"><img src="${base}brand/siebly-wordmark-light.svg" alt="Siebly" width="98" height="28"></picture></a><nav><a href="https://siebly.com/">Siebly.com ↗</a><a href="https://siebly.io/">Siebly.io ↗</a><a href="https://github.com/sieblyio">GitHub ↗</a></nav></header><main><p class="eyebrow">DEVELOPER DOCUMENTATION</p><h1>JavaScript &amp; TypeScript SDKs</h1><p class="intro">Connect to exchange REST APIs and WebSockets.<br>Choose your SDK to get started.</p><div class="sdk-grid">${cards}</div><section><h2>Examples and support</h2><div class="resources"><a href="https://siebly.io/examples">Browse examples ↗</a><a href="https://siebly.io/support">Get support ↗</a></div></section></main><footer>Built by Siebly. Open source SDKs for exchange APIs.</footer></body></html>`);
  await writeFile(path.join(out, '404.html'), `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><title>Page not found | Siebly Docs</title>${analytics}${widget}<link rel="stylesheet" href="${base}portal.css"></head><body data-docs-not-found><main><h1>Page not found</h1><p>Choose an SDK to find its guides and API reference.</p><a href="${base}">All SDK documentation</a></main></body></html>`);
  await writeFile(path.join(out, '.nojekyll'), '');
  if (manifest.indexable) {
    const locations = [site.href];
    for (const id of ids) {
      locations.push(...sitemapLocations(await readFile(path.join(out, id, 'sitemap.xml'), 'utf8')));
    }
    await writeFile(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locations.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`);
    await writeFile(path.join(out, 'llms.txt'), await llmsIndex(out, manifest, site));
  }
  await writeFile(path.join(out, 'robots.txt'), manifest.indexable ? `User-agent: *\nAllow: /\nSitemap: ${site.href}sitemap.xml\n` : 'User-agent: *\nDisallow: /\n');
}

// llms.txt (https://llmstxt.org): one plain-text map of every SDK and its guide pages for AI assistants.
// API reference pages are left out; each SDK links to its reference index instead.
async function llmsIndex(out, manifest, site) {
  const pageTitle = async (url) => {
    const relative = decodeURI(new URL(url).pathname.slice(site.pathname.length)).replace(/\/$/, '/index').replace(/\.html$/, '');
    try {
      const html = await readFile(path.join(out, `${relative}.html`), 'utf8');
      const title = html.match(/<title>([^<]*)<\/title>/)?.[1].split(' | ')[0].trim();
      if (title) return title.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'");
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return relative.split('/').pop().replaceAll('-', ' ');
  };
  const lines = ['# Siebly SDK documentation', '', '> Guides and API reference for Siebly\'s open source JavaScript and TypeScript SDKs for crypto exchange REST APIs and WebSockets.', '', '## SDKs', ''];
  const sections = [];
  for (const id of ids.filter((id) => manifest.sdks[id])) {
    const sdk = manifest.sdks[id];
    lines.push(`- [${sdk.name}](${new URL(`${id}/`, site).href}): \`npm install ${sdk.packageName}\` (v${sdk.version}). API reference: ${new URL(`${id}/api/`, site).href}`);
    const guides = sitemapLocations(await readFile(path.join(out, id, 'sitemap.xml'), 'utf8')).filter((url) => !new URL(url).pathname.includes(`/${id}/api/`));
    if (!guides.length) continue;
    sections.push('', `## ${sdk.name}`, '');
    for (const url of guides) sections.push(`- [${await pageTitle(url)}](${url})`);
  }
  return [...lines, ...sections].join('\n') + '\n';
}
