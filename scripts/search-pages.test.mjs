import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectPages } from './search-pages.mjs';
import { sync } from './publish-search.mjs';

const base = 'https://docs.siebly.com/';
test('the sitemap selects the rendered article, keeps code and canonical links, and skips API pages', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'search-pages-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'build-manifest.json'), JSON.stringify({ indexable: true, siteUrl: 'https://sieblyio.github.io/docs/', documentationRevision: '123' }));
  await writeFile(path.join(dir, 'sitemap.xml'), '<urlset><url><loc>' + base + '</loc></url><url><loc>' + base + 'sdk/api/classes/Foo.html</loc></url></urlset>');
  await writeFile(path.join(dir, 'index.html'), '<title>SDK guides</title><link rel="canonical" href="' + base + '"><nav>Unrelated navigation</nav><main><h1>SDK docs</h1><pre><code><span>const </span><span>ready = n &lt; 2;</span></code></pre><a href="/docs/bybit/">Bybit</a></main>');
  const bundle = await collectPages(dir);
  assert.equal(bundle.pages.length, 1);
  assert.equal(bundle.pages[0].url, base);
  assert.match(bundle.pages[0].text, /const ready = n < 2;/);
  assert.ok(bundle.pages[0].text.includes(base + 'bybit/'));
  assert.ok(!bundle.pages[0].text.includes('Unrelated navigation'));
});

test('sync updates changed guides and prunes only its own retired pages after successful ingestion', async () => {
  const records = new Map();
  const operations = [];
  const items = {
    list: async () => [...records.values()],
    async upload(form) {
      const key = form.get('file').name;
      operations.push('upload');
      records.set(key, { id: key, key, source_id: 'builtin', metadata: JSON.parse(form.get('metadata')), status: 'completed', chunks_count: 2 });
    },
    async remove(id) { operations.push('delete'); records.delete(id); },
  };
  const bundle = { siteUrl: base, pages: [{ url: base, text: 'docs' }, { url: base + 'bybit/', text: 'Bybit' }] };
  await sync(bundle, items);
  await sync(bundle, items);
  assert.deepEqual(operations, ['upload', 'upload']);
  bundle.pages[1].docKind = 'api_reference';
  await sync(bundle, items);
  assert.equal(records.get('siebly-docs__bybit__.md').metadata.doc_kind, 'api_reference');
  records.set('other', { id: 'other', source_id: 'builtin', key: 'other' });
  bundle.pages.pop();
  bundle.pages[0].text = 'updated';
  const failure = { ...items, upload: async () => { throw new Error('rate limit'); } };
  await assert.rejects(sync(bundle, failure), /rate limit/);
  assert.equal(records.size, 3);
  await sync(bundle, items);
  assert.deepEqual(operations, ['upload', 'upload', 'upload', 'upload', 'delete']);
  assert.ok(records.has('other'));
  assert.equal(records.get('siebly-docs__home.md').metadata.source_url, base);
});

test('Bybit references follow guide symbols and client signatures without crawling other types', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'search-refs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = new Map([
    ['bybit/guides/orders.html', '<h1>Orders</h1><code>client.submitOrder()</code> returns <code>NamedType</code>.'],
    ['bybit/api/classes/RestClientV5.html', '<h1>RestClientV5</h1><h3 id="submitorder">submitOrder()</h3><p><a href="../interfaces/OrderParamsV5.html">params</a></p><h3 id="unused">unused()</h3><p><a href="../interfaces/Other.html">params</a></p>'],
    ['bybit/api/classes/WebsocketClient.html', '<h1>WebsocketClient</h1>'],
    ['bybit/api/classes/WebsocketAPIClient.html', '<h1>WebsocketAPIClient</h1>'],
    ['bybit/api/interfaces/OrderParamsV5.html', '<h1>OrderParamsV5</h1><h2 id="properties">Properties</h2><table><thead><tr><th>Property</th></tr></thead><tbody><tr><td>symbol</td></tr><tr><td>price?</td></tr></tbody></table><a href="Other.html">Other</a>'],
    ['bybit/api/type-aliases/NamedType.html', '<h1>NamedType</h1>'],
  ]);
  const excluded = ['bybit/api/interfaces/Other.html', 'kraken/api/classes/WebsocketClient.html'];
  const routes = [...files.keys(), ...excluded];
  await writeFile(path.join(dir, 'build-manifest.json'), JSON.stringify({ indexable: true, siteUrl: 'https://sieblyio.github.io/docs/', documentationRevision: '123' }));
  await writeFile(path.join(dir, 'sitemap.xml'), '<urlset>' + routes.map(route => '<url><loc>' + base + route + '</loc></url>').join('') + '</urlset>');
  for (const [route, body] of files) {
    await mkdir(path.dirname(path.join(dir, route)), { recursive: true });
    await writeFile(path.join(dir, route), '<title>Bybit</title><link rel="canonical" href="' + base + route + '"><main>' + body + '</main>');
  }
  const { pages } = await collectPages(dir);
  assert.deepEqual(pages.map(page => page.url).sort(), [...files.keys()].map(route => base + route).sort());
  const reference = pages.find(page => page.url.endsWith('/OrderParamsV5.html'));
  assert.ok(pages.filter(page => page.url.includes('/api/')).every(page => page.docKind === 'api_reference'));
  assert.match(reference.text, /Used by RestClientV5.submitOrder\./);
  assert.match(reference.text, /Required fields on OrderParamsV5: symbol\./);
});
