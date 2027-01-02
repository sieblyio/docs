import path from 'node:path';
import { crossExchangeGroups, crossExchangeHub } from './cross-exchange-navigation.mjs';
import { canonicalBase } from './docs-urls.mjs';
import { testingNavigation } from './testing-navigation.mjs';
import { coinbaseSidebar } from './coinbase-sidebar.mjs';
import { sourceCommentMarkup } from './markdown.mjs';
import { analyticsAttributes, context7WidgetAttributes } from './site-services.mjs';
import { docsStartupHtml, relativePageImports } from './page-modules.mjs';

export default function siteConfig(data, docs) {
  const { sdk, siteUrl, originUrl, indexable, catalogue } = data;
  const sdkId = catalogue.find((entry) => entry.packageName === sdk.packageName).id;
  const site = new URL(siteUrl);
  const canonical = new URL(`${sdkId}/`, canonicalBase(originUrl));
  const analytics = analyticsAttributes(originUrl, indexable, catalogue);
  const widget = context7WidgetAttributes();
  const navigationGuide = (guide) => ({
    text: guide.text,
    ...(guide.sdk === sdkId
      ? { link: '/guides/' + guide.slug }
      : { link: new URL(guide.sdk + '/guides/' + guide.slug + '.html', originUrl).href, target: '_self' }),
  });
  const availableGroups = crossExchangeGroups.map(group => ({
    ...group, guides: group.guides.filter(guide => !guide.hyperliquidOnly || sdkId === 'hyperliquid'),
  }));
  const crossSlugs = new Set([crossExchangeHub, ...availableGroups.flatMap(group => group.guides)]
    .filter(guide => guide.sdk === sdkId).map(guide => '/guides/' + guide.slug));
  const groups = [
    { text: 'Getting started', items: [
      { text: 'Introduction', link: '/' }, { text: 'Quickstart', link: '/getting-started' }, { text: 'Clients', link: '/clients' },
    ] },
    { text: 'Guides', items: [
      { text: 'Public market data (REST)', link: '/guides/market-data' },
      { text: 'Public streams (WebSocket)', link: '/guides/websockets' },
      { text: 'Account access and balances', link: '/guides/authentication' },
      ...(sdk.guides || []).filter(guide => !crossSlugs.has(guide.link)),
    ] },
    { text: 'Guides for 10 exchanges', items: [
      navigationGuide(crossExchangeHub),
      ...availableGroups.map(group => ({
        text: group.text, collapsed: false, items: group.guides.map(navigationGuide),
      })),
    ] },
    { text: 'Using the SDK', items: [
      { text: 'Configuration', link: '/guides/configuration' },
      ...testingNavigation[sdkId],
      { text: 'Proxies', link: '/guides/proxies' },
      { text: 'Error handling', link: '/guides/errors' },
      { text: 'Production usage', link: '/guides/production' }, { text: 'Troubleshooting', link: '/guides/troubleshooting' },
    ] },
    { text: 'Frameworks and runtimes', items: [
      { text: 'Node.js / JavaScript', link: '/environments/node' },
      { text: 'Node.js / TypeScript', link: '/environments/typescript' },
      { text: 'React', link: '/environments/react' },
      { text: 'Vite (plain JavaScript)', link: '/environments/vite' },
      { text: 'Next.js', link: '/environments/next' },
      { text: 'React Native / Expo', link: '/environments/expo' },
      { text: 'Bun', link: '/environments/bun' },
      { text: 'Deno', link: '/environments/deno' },
      { text: 'Cloudflare Workers', link: '/environments/cloudflare-workers' },
    ] },
    { text: 'API reference', items: [
      { text: 'Overview', link: '/reference' },
      ...sdk.clients.map((name) => ({ text: name, link: `/api/classes/${name}` })),
      { text: 'All exports', link: '/api/' },
    ] },
    { text: 'Resources', items: [
      { text: 'Runnable examples', link: `https://github.com/sieblyio/docs/tree/main/starters/${sdkId}` },
      { text: sdk.compatibilityPage === 'authored' ? 'Runtime setup' : 'Runtime compatibility', link: '/compatibility' },
      { text: `${sdk.name} JavaScript SDK`, link: `https://www.npmjs.com/package/${sdk.packageName}` },
      { text: `${sdk.name} tutorial`, link: sdk.tutorial }, { text: 'Siebly SDKs', link: 'https://siebly.io/' },
      { text: 'GitHub repository', link: sdk.repository },
    ] },
  ];
  const pageUrl = (relative) => new URL(relative.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '.html'), canonical).href;
  return {
    title: `${sdk.name} SDK`, titleTemplate: ':title | Siebly Docs',
    description: `JavaScript and TypeScript documentation for the Siebly ${sdk.name} SDK.`,
    lang: 'en-GB', base: site.pathname,
    // GitHub Pages serves actual .html files. Do not rely on a fallback rewrite.
    cleanUrls: false, lastUpdated: false, buildConcurrency: 16, srcExclude: ['**/typedoc-sidebar.json'],
    markdown: { config: sourceCommentMarkup },
    vite: { plugins: [relativePageImports] },
    transformHtml: docsStartupHtml,
    sitemap: indexable ? { hostname: canonical.origin, transformItems: (items) => items
      .filter((item) => !item.url.endsWith('404.html'))
      .map((item) => ({ ...item, url: new URL(item.url.replace(/^\//, ''), canonical).href })) } : undefined,
    head: [
      ...(analytics ? [['script', analytics]] : []),
      ...(widget ? [['script', widget]] : []),
      ['link', { rel: 'icon', type: 'image/svg+xml', href: `${site.pathname}favicon.svg` }],
      ['meta', { name: 'robots', content: indexable ? 'index,follow' : 'noindex,nofollow' }],
      ['meta', { name: 'theme-color', content: '#ffffff', media: '(prefers-color-scheme: light)' }],
      ['meta', { name: 'theme-color', content: '#050505', media: '(prefers-color-scheme: dark)' }],
    ],
    themeConfig: {
      sdk, siteTitle: false, logoLink: { link: originUrl, target: '_self' },
      logo: { light: '/brand/siebly-wordmark-light.svg', dark: '/brand/siebly-wordmark-dark.svg', alt: 'Siebly documentation home', width: 98, height: 28 },
      nav: [
        { text: 'Documentation', link: '/', activeMatch: '^/(?!api|reference)' },
        { text: 'API reference', link: '/reference', activeMatch: '^/(api|reference)' },
        { text: 'SDKs', items: [
          { text: 'All SDKs', link: originUrl, target: '_self' },
          ...catalogue.map((entry) => ({ text: entry.name, link: new URL(`${entry.id}/`, originUrl).href, target: '_self' })),
        ] },
        { text: 'Siebly.com', link: `https://siebly.com/sdk/${sdkId}/` },
        { text: 'Siebly.io', link: sdk.website },
      ],
      // Full symbol catalogues live in All exports and search. Repeating every
      // type in every page's sidebar makes large SDK output grow quadratically.
      sidebar: sdk.productGroups ? coinbaseSidebar(sdk, groups) : groups,
      search: { provider: 'local', options: { detailedView: true } },
      socialLinks: [{ icon: 'github', link: sdk.repository }],
      outline: { level: [2, 3], label: 'On this page' },
      docFooter: { prev: 'Previous', next: 'Next' },
      notFound: {
        title: 'Page not found',
        quote: 'Return to the SDK documentation to find its guides and API reference.',
        linkLabel: `Open ${sdk.name} documentation`,
        linkText: `${sdk.name} documentation`,
      },
      footer: { message: 'Built by Siebly. Open source SDKs for exchange APIs.', copyright: sdk.license ? `${sdk.license} licensed SDK` : undefined },
    },
    transformPageData(page) {
      // Framework recipes are alternatives, not consecutive tutorial steps.
      if (page.relativePath.startsWith('environments/')) {
        page.frontmatter.prev = { text: 'Quickstart', link: '/getting-started' };
        page.frontmatter.next = { text: 'Public market data (REST)', link: '/guides/market-data' };
      } else if (page.relativePath === 'guides/testing-environments.md') {
        page.frontmatter.prev = { text: 'Configuration', link: '/guides/configuration' };
        page.frontmatter.next = { text: 'Production usage', link: '/guides/production' };
      } else if (page.relativePath === 'compatibility.md') {
        page.frontmatter.prev = false;
        page.frontmatter.next = false;
      } else if (page.relativePath === 'guides/troubleshooting.md') {
        page.frontmatter.next = { text: 'API reference', link: '/reference' };
      } else if (page.relativePath === 'reference.md') {
        page.frontmatter.prev = { text: 'Troubleshooting', link: '/guides/troubleshooting' };
      }
      if (page.relativePath.startsWith('api/')) {
        const symbol = path.basename(page.relativePath, '.md');
        page.description = symbol === 'index'
          ? `Public clients, request parameters, responses and event types exported by ${sdk.packageName}.`
          : `${symbol} in the Siebly ${sdk.name} JavaScript and TypeScript SDK. Types and method signatures for version ${sdk.version}.`;
        page.frontmatter.pageClass = 'api-page';
      }
    },
    transformHead({ pageData }) {
      if (pageData.relativePath === '404.md') return [];
      const url = pageUrl(pageData.relativePath);
      const head = [
        ['meta', { property: 'og:title', content: pageData.title }],
        ['meta', { property: 'og:description', content: pageData.description }],
        ['meta', { property: 'og:type', content: 'article' }],
        ['meta', { property: 'og:url', content: url }],
        ['meta', { name: 'twitter:card', content: 'summary' }],
      ];
      if (indexable) head.push(
        ['link', { rel: 'canonical', href: url }],
        ['script', { type: 'application/ld+json' }, JSON.stringify({
          '@context': 'https://schema.org', '@type': 'TechArticle', headline: pageData.title,
          description: pageData.description, url,
          author: { '@type': 'Organization', name: 'Siebly', url: 'https://siebly.io/' },
          about: { '@type': 'SoftwareApplication', name: sdk.packageName, softwareVersion: sdk.version, applicationCategory: 'DeveloperApplication' },
        }).replace(/</g, '\\u003c')],
      );
      // Question pages declare their answers in frontmatter so the page and its structured data share one source.
      const faq = pageData.frontmatter.faq;
      if (indexable && Array.isArray(faq) && faq.length) head.push(
        ['script', { type: 'application/ld+json' }, JSON.stringify({
          '@context': 'https://schema.org', '@type': 'FAQPage',
          mainEntity: faq.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
        }).replace(/</g, '\\u003c')],
      );
      return head;
    },
  };
}
