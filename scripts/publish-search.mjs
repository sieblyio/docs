import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const documentation = { publisher: 'sieblyio/docs', prefix: 'siebly-docs__' };
const submitted = new Set(['queued', 'running', 'completed']);

function matchesPage(item, page) {
  return item?.metadata?.content_digest === page.digest &&
    item.metadata.source_url === page.url && item.metadata.doc_kind === page.docKind;
}

export async function sync(bundle, items, { publisher, prefix } = documentation) {
  if (!publisher || !prefix) throw new Error('Missing publication owner or key prefix.');
  const remote = await items.list();
  const existing = new Map(remote.map(item => [item.key, item]));
  const desired = new Map();
  for (const page of bundle.pages) {
    if (!page.url.startsWith(bundle.siteUrl)) throw new Error('Unexpected page URL: ' + page.url);
    if (!Number.isSafeInteger(page.estimatedTokens) || page.estimatedTokens < 1) throw new Error('Missing token estimate for ' + page.url);
    const key = prefix + (page.url.slice(bundle.siteUrl.length).replaceAll('/', '__') || 'home') + '.md';
    if (desired.has(key) || key.length > 128) throw new Error('Invalid or duplicate item key: ' + key);
    if (existing.has(key) && existing.get(key).metadata?.publisher !== publisher) throw new Error('Item key is already in use: ' + key);
    // Compare the published Markdown so unrelated SDK releases do not re-embed every page.
    desired.set(key, { ...page, digest: createHash('sha256').update(page.text).digest('hex') });
  }
  if (!desired.size) throw new Error('Refusing to sync an empty publication.');
  const changes = [...desired].filter(([key, page]) => {
    const old = existing.get(key);
    // A matching item that is still queued or running is already on its way. Uploading it again would restart its indexing.
    return !submitted.has(old?.status) || old.next_action === 'DELETE' || !matchesPage(old, page);
  });
  const planned = changes.reduce((sum, [, page]) => sum + page.estimatedTokens, 0);
  console.log('AI Search plans to upload ' + changes.length + ' of ' + desired.size +
    ' pages for an estimated ' + planned + ' ingestion tokens.');
  let changed = 0;
  let accepted = 0;
  try {
    for (const [key, page] of changes) {
      const form = new FormData();
      form.set('file', new Blob([page.text], { type: 'text/markdown' }), key);
      form.set('metadata', JSON.stringify({ publisher, source_url: page.url, content_digest: page.digest, doc_kind: page.docKind }));
      await items.upload(form);
      changed++;
      accepted += page.estimatedTokens;
    }
  } finally {
    console.log('AI Search accepted ' + changed + ' uploads for an estimated ' + accepted + ' ingestion tokens.');
  }
  const deadline = Date.now() + 15 * 60_000;
  while (true) {
    const indexed = new Map((await items.list()).map(item => [item.key, item]));
    const pending = [];
    for (const [key, page] of desired) {
      const item = indexed.get(key);
      if (item?.status === 'error' || item?.status === 'skipped') throw new Error(key + ': indexing ' + item.status);
      if (item?.status !== 'completed' || item.next_action || !item.chunks_count ||
          !matchesPage(item, page)) pending.push(key);
    }
    if (!pending.length) break;
    if (Date.now() >= deadline) {
      // Indexing continues on Cloudflare after the job ends, so a slow queue should not fail the deploy.
      // Retired pages stay until a later run sees every page indexed.
      console.log('::warning::AI Search is still indexing ' + pending.length + ' documents, including ' + pending[0] + '. Uploaded ' + changed + ' and left removals for the next run.');
      return false;
    }
    console.log('Waiting for ' + pending.length + ' indexed documents.');
    await delay(10_000);
  }
  let removed = 0;
  for (const item of remote) {
    if (item.source_id !== 'builtin' || item.metadata?.publisher !== publisher || !item.key.startsWith(prefix) || desired.has(item.key)) continue;
    await items.remove(item.id);
    removed++;
  }
  console.log('Indexed ' + desired.size + ' pages (' + changed + ' uploaded, ' + removed + ' removed).');
  return true;
}

// Each caller supplies its own trusted publication scope, independently of the build artifact.
export async function publish(bundle, scope = documentation) {
  const { CLOUDFLARE_AI_SEARCH_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_AI_SEARCH_INSTANCE: instance, GITHUB_SHA: revision } = process.env;
  if (!account || !instance || !token || !revision || revision !== bundle.revision ||
      process.env.GITHUB_REPOSITORY !== scope.publisher || process.env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error('Missing AI Search configuration or mismatched publication.');
  }
  const endpoint = 'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(account) +
    '/ai-search/namespaces/default/instances/' + encodeURIComponent(instance) + '/items';
  async function request(suffix, options = {}) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(endpoint + suffix, { ...options, headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(60_000) });
      if (response.status === 429) {
        const body = await response.json().catch(() => null);
        if (body?.errors?.some(error => error.message === 'monthly_ingestion_quota_exceeded')) {
          throw new MonthlyQuotaError();
        }
      }
      if ((response.status === 429 || response.status >= 500) && attempt < 4) {
        await delay(Math.max(2 ** attempt, Number(response.headers.get('retry-after')) || 0) * 1000);
        continue;
      }
      if (!response.ok) throw new Error('Cloudflare Items API returned HTTP ' + response.status);
      if (response.status === 204) return;
      const body = await response.json();
      if (!body.success) throw new Error('Cloudflare Items API failed with codes ' + body.errors?.map(error => error.code).join(', '));
      return body;
    }
  }
  const items = {
    async list() {
      const all = [];
      for (let page = 1; ; page++) {
        const body = await request('?source=builtin&per_page=50&page=' + page);
        all.push(...body.result);
        if (!body.result.length || all.length >= body.result_info?.total_count) return all;
      }
    },
    upload: form => request('', { method: 'POST', body: form }),
    remove: id => request('/' + encodeURIComponent(id), { method: 'DELETE' }),
  };
  try {
    return await sync(bundle, items, scope);
  } catch (error) {
    if (!(error instanceof MonthlyQuotaError)) throw error;
    console.log('::warning::Cloudflare monthly_ingestion_quota_exceeded. AI Search is incomplete. The next publication will retry outstanding pages.');
    return false;
  }
}

class MonthlyQuotaError extends Error {}

async function main() {
  const bundle = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const live = new URL('build-manifest.json', bundle.siteUrl);
  live.searchParams.set('revision', bundle.revision);
  const published = await fetch(live, { signal: AbortSignal.timeout(30_000) });
  if (!published.ok || (await published.json()).documentationRevision !== bundle.revision) throw new Error('The canonical site does not serve the expected build revision.');
  if (process.argv.includes('--check-only')) {
    if (!bundle.revision || bundle.revision !== process.env.GITHUB_SHA || !bundle.pages?.length) throw new Error('Invalid live bundle.');
    console.log('Verified the live revision and ' + bundle.pages.length + ' search pages without uploading.');
    return;
  }
  const complete = await publish(bundle);
  if (process.argv.includes('--require-complete') && !complete) throw new Error('AI Search import is incomplete.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
