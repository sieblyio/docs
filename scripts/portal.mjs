import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalBase } from '../shared/docs-urls.mjs';
import { crossExchangeGroups, crossExchangeHub } from '../shared/cross-exchange-navigation.mjs';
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
  const visibleGuide = (guide) => listed.includes(guide.sdk);
  const guidePath = (guide) => guide.sdk + '/guides/' + guide.slug + '.html';
  const guideGroups = crossExchangeGroups.map(group => {
    const guides = group.guides.filter(visibleGuide);
    if (!guides.length) return '';
    return '<div><h3>' + escape(group.text) + '</h3><ul>' + guides.map(guide =>
      '<li><a href="' + escape(base + guidePath(guide)) + '">' + escape(guide.link) + '</a></li>').join('') + '</ul></div>';
  }).join('');
  const sdkNames = listed.map((id) => manifest.sdks[id].name).join(', ');
  const portalTitle = 'Crypto Exchange API SDKs for JavaScript and TypeScript | Siebly Docs';
  const portalDescription = `Open-source crypto exchange API SDK documentation for JavaScript and TypeScript across ${sdkNames}. Install a package, connect REST and WebSocket APIs, and explore the reference.`;
  const portalSchema = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'Siebly Crypto Exchange API SDK Documentation',
    description: portalDescription,
    url: site.href,
    publisher: { '@type': 'Organization', name: 'Siebly', url: 'https://siebly.io/' },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: listed.length,
      itemListElement: listed.map((id, index) => {
        const sdk = manifest.sdks[id];
        return {
          '@type': 'ListItem',
          position: index + 1,
          item: {
            '@type': 'SoftwareApplication',
            name: sdk.packageName,
            softwareVersion: sdk.version,
            applicationCategory: 'DeveloperApplication',
            operatingSystem: 'Cross-platform',
            url: new URL(`${id}/`, site).href,
          },
        };
      }),
    },
  };
  const guideList = [crossExchangeHub, ...crossExchangeGroups.flatMap(group => group.guides)].filter(visibleGuide);
  portalSchema.hasPart = {
    '@type': 'ItemList',
    name: 'Crypto exchange API guides for 10 exchanges',
    numberOfItems: guideList.length,
    itemListElement: guideList.map((guide, index) => ({
      '@type': 'ListItem', position: index + 1, name: guide.text,
      url: new URL(guidePath(guide), site).href,
    })),
  };
  const seo = manifest.indexable
    ? `<link rel="canonical" href="${escape(site.href)}"><meta property="og:type" content="website"><meta property="og:title" content="${escape(portalTitle)}"><meta property="og:description" content="${escape(portalDescription)}"><meta property="og:url" content="${escape(site.href)}"><meta name="twitter:card" content="summary"><meta name="twitter:title" content="${escape(portalTitle)}"><meta name="twitter:description" content="${escape(portalDescription)}"><script type="application/ld+json">${JSON.stringify(portalSchema)}</script>`
    : '';
  await writeFile(path.join(out, 'index.html'), `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(portalTitle)}</title><meta name="description" content="${escape(portalDescription)}"><meta name="robots" content="${manifest.indexable ? 'index,follow' : 'noindex,nofollow'}">${seo}${analytics}${widget}<link rel="icon" href="${base}favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="${base}portal.css"></head><body><header><a href="${base}" aria-label="Siebly documentation home"><picture><source media="(prefers-color-scheme: dark)" srcset="${base}brand/siebly-wordmark-dark.svg"><img src="${base}brand/siebly-wordmark-light.svg" alt="Siebly" width="98" height="28"></picture></a><nav><a href="https://siebly.com/">Siebly.com ↗</a><a href="https://siebly.io/">Siebly.io ↗</a><a href="https://github.com/sieblyio">GitHub ↗</a></nav></header><main><p class="eyebrow">DEVELOPER DOCUMENTATION</p><h1>Crypto Exchange API SDKs for JavaScript &amp; TypeScript</h1><p class="intro">Connect to exchange REST APIs and WebSockets.<br>Choose your SDK to get started.</p><div class="sdk-grid">${cards}</div><section id="cross-exchange-guides"><h2>Crypto exchange API guides for 10 exchanges</h2><p><a href="${base}binance/guides/crypto-exchange-api-typescript.html">Crypto exchange APIs in TypeScript</a>: read BTC prices from Hyperliquid and nine other exchanges in one program.</p><div class="guide-grid">${guideGroups}</div></section><section><h2>Examples and support</h2><div class="resources"><a href="https://siebly.io/examples">Browse examples ↗</a><a href="https://siebly.io/support">Get support ↗</a></div></section></main><footer>Built by Siebly. Open source SDKs for exchange APIs.</footer></body></html>`);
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
  const lines = [
    '# Siebly SDK documentation',
    '',
    "> Guides and API reference for Siebly's open source JavaScript and TypeScript SDKs for crypto exchange REST APIs and WebSockets.",
    '',
    'Search the docs with the [Siebly MCP server](https://search.siebly.io/mcp). See the [Siebly exchange API skill](https://siebly.io/.well-known/agent-skills/siebly-crypto-exchange-api/SKILL.md) for lookup instructions and the HTTP fallback.',
    '',
    '## SDKs',
    '',
  ];
  const sections = [];
  for (const id of ids.filter((id) => manifest.sdks[id])) {
    const sdk = manifest.sdks[id];
    lines.push(`- [${sdk.name}](${new URL(`${id}/`, site).href}): \`npm install ${sdk.packageName}\` (v${sdk.version}). API reference: ${new URL(`${id}/api/`, site).href}`);
    const guides = sitemapLocations(await readFile(path.join(out, id, 'sitemap.xml'), 'utf8')).filter((url) => !new URL(url).pathname.includes(`/${id}/api/`));
    if (!guides.length) continue;
    sections.push('', `## ${sdk.name}`, '');
    for (const url of guides) sections.push(`- [${await pageTitle(url)}](${url})`);
  }
  const crossGuides = [crossExchangeHub, ...crossExchangeGroups.flatMap(group => group.guides)]
    .filter(guide => manifest.sdks[guide.sdk]);
  lines.push('', '## Cross-exchange guides', '',
    ...crossGuides.map(guide => '- [' + guide.text + '](' + new URL(guide.sdk + '/guides/' + guide.slug + '.html', site).href + ')'));
  return [...lines, ...sections].join('\n') + '\n';
}
