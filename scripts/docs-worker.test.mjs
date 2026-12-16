import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './docs-worker.mjs';
import { atDocsRoot, canonicalBase, docsUrl, pagesUrl } from '../shared/docs-urls.mjs';
import { indexNowHost, indexNowKeyLocation, selectIndexNowUrls } from './indexnow.mjs';

test('production uses one canonical origin for search and IndexNow, previews retain their base', () => {
  assert.equal(canonicalBase(pagesUrl).href, docsUrl);
  const local = 'http://localhost:4173/preview/';
  assert.equal(canonicalBase(local).href, local);
  assert.equal(indexNowHost, 'docs.siebly.com');
  assert.ok(indexNowKeyLocation.startsWith(docsUrl));
  const urls = [pagesUrl, docsUrl, docsUrl + 'bybit/', docsUrl + '?q=1', 'https://docs.siebly.com.example.org/'];
  assert.deepEqual(selectIndexNowUrls(new Map(urls.map(url => [url, ''])), null), [docsUrl, docsUrl + 'bybit/']);
});

test('VitePress routes, site data, styles and analytics use the root without changing external links', () => {
  const links = 'https://github.com/sieblyio/docs/tree/main https://exchange.github.io/docs/api/';
  const siteData = JSON.stringify(JSON.stringify({ base: '/docs/okx/', link: pagesUrl }));
  assert.equal(atDocsRoot(siteData), JSON.stringify(JSON.stringify({ base: '/okx/', link: docsUrl })));
  assert.equal(atDocsRoot('url(/docs/okx/font.woff2) ' + links), 'url(/okx/font.woff2) ' + links);
  assert.equal(atDocsRoot('data-site-origin="https://sieblyio.github.io" data-site-base="/docs/"'),
    'data-site-origin="https://docs.siebly.com" data-site-base="/"');
});

test('the Worker maps only public Pages paths, keeps 404s and serves binary downloads intact', async t => {
  const routes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    routes.push(url.href);
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, 'manual');
    if (url.pathname.endsWith('.gz')) return new Response(new Uint8Array([0, 1, 254, 255]));
    if (url.pathname.endsWith('/bybit')) return Response.redirect(pagesUrl + 'bybit/', 301);
    if (url.pathname.endsWith('/external')) return Response.redirect('https://example.org/');
    return new Response('<a href="/docs/bybit/">Bybit</a>', { status: 404, headers: { 'Content-Type': 'text/html' } });
  });
  const get = (path, method = 'GET') => worker.fetch(new Request(docsUrl + path, { method, headers: { Cookie: 'private' } }));
  const missing = await get('missing.html?utm_source=abc');
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), '<a href="/bybit/">Bybit</a>');
  assert.equal(await (await get('', 'HEAD')).text(), '');
  assert.deepEqual([...await (await get('bybit/starters/node.tar.gz')).bytes()], [0, 1, 254, 255]);
  assert.equal((await get('bybit?utm_source=abc')).headers.get('location'), docsUrl + 'bybit/?utm_source=abc');
  assert.equal((await get('external')).status, 502);
  assert.equal((await get('docs/bybit/')).headers.get('location'), docsUrl + 'bybit/');
  assert.equal((await get('a%2fb')).status, 400);
  assert.equal((await get('', 'POST')).status, 405);
  assert.deepEqual(routes, ['missing.html', '', 'bybit/starters/node.tar.gz', 'bybit', 'external'].map(path => pagesUrl + path));
});
