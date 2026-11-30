import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { indexNowKey, indexNowFile } from '../shared/site-services.mjs';

export const indexNowHost = 'sieblyio.github.io';
export const indexNowEndpoint = 'https://api.indexnow.org/indexnow';
export const indexNowLimit = 10_000;
export const indexNowKeyLocation = `https://${indexNowHost}/docs/${indexNowFile}`;
const defaultSiteUrl = 'https://sieblyio.github.io/docs/';

const decode = (value) => value.replaceAll('&amp;', '&').replaceAll('&apos;', "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>');

export function parseSitemap(xml) {
  const entries = new Map();
  for (const block of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = block[1].match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
    if (!loc) continue;
    const lastmod = block[1].match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim() || '';
    entries.set(decode(loc), lastmod);
  }
  return entries;
}

export function isDocsUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === indexNowHost &&
      (parsed.pathname === '/docs' || parsed.pathname.startsWith('/docs/')) &&
      !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

export function selectIndexNowUrls(built, live) {
  const urls = [];
  const builtHasLastmod = [...built.values()].some(Boolean);
  const liveHasLastmod = live != null && [...live.values()].some(Boolean);
  if (live && builtHasLastmod && liveHasLastmod) {
    for (const [url, lastmod] of built) {
      if (!live.has(url) || live.get(url) !== lastmod) urls.push(url);
    }
  } else if (live) {
    // No lastmod: new URLs first, then the rest of the built sitemap, capped.
    urls.push(...[...built.keys()].filter((url) => !live.has(url)));
    urls.push(...[...built.keys()].filter((url) => live.has(url)));
  } else {
    urls.push(...built.keys());
  }
  return urls.filter(isDocsUrl).slice(0, indexNowLimit);
}

export async function snapshotSitemaps({
  siteUrl = process.env.DOCS_SITE_URL || defaultSiteUrl,
  dist = 'dist',
  work = '.work/indexnow',
} = {}) {
  await mkdir(work, { recursive: true });
  await copyFile(path.join(dist, 'sitemap.xml'), path.join(work, 'built-sitemap.xml'));
  try {
    const response = await fetch(new URL('sitemap.xml', siteUrl), { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
      console.log('Live sitemap unavailable: HTTP ' + response.status);
      return;
    }
    const xml = await response.text();
    if (!xml.includes('<loc>')) {
      console.log('Live sitemap had no URLs; IndexNow will treat every built URL as new.');
      return;
    }
    await writeFile(path.join(work, 'live-sitemap.xml'), xml);
    console.log('Saved the live sitemap (' + parseSitemap(xml).size + ' URLs).');
  } catch (error) {
    console.log('Live sitemap fetch failed: ' + error.message);
  }
}

async function waitForPublishedSite(siteUrl) {
  const deadline = Date.now() + 10 * 60_000;
  const revision = process.env.GITHUB_SHA;
  while (Date.now() < deadline) {
    try {
      const keyResponse = await fetch(indexNowKeyLocation, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      const body = keyResponse.ok ? (await keyResponse.text()).trim() : '';
      if (body === indexNowKey) {
        if (!revision) return true;
        const manifest = new URL('build-manifest.json', siteUrl);
        manifest.searchParams.set('revision', revision);
        const published = await fetch(manifest, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
        if (published.ok && (await published.json()).documentationRevision === revision) return true;
        console.log('IndexNow key is live; waiting for build-manifest revision ' + revision + '.');
      } else {
        console.log('Waiting for the IndexNow key file to be published.');
      }
    } catch (error) {
      console.log('Waiting for the published site: ' + error.message);
    }
    await delay(5_000);
  }
  return false;
}

export async function submitIndexNow({
  work = '.work/indexnow',
  siteUrl = process.env.DOCS_SITE_URL || defaultSiteUrl,
} = {}) {
  const built = parseSitemap(await readFile(path.join(work, 'built-sitemap.xml'), 'utf8'));
  let live = null;
  try {
    live = parseSitemap(await readFile(path.join(work, 'live-sitemap.xml'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    console.log('No pre-deploy sitemap snapshot; submitting the built sitemap, capped at ' + indexNowLimit + '.');
  }
  const urlList = selectIndexNowUrls(built, live);
  if (!urlList.length) {
    console.log('No IndexNow URLs to submit.');
    return;
  }
  if (!await waitForPublishedSite(siteUrl)) {
    console.log('Published site was not ready in time; skipping the IndexNow ping.');
    return;
  }
  try {
    const response = await fetch(indexNowEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: indexNowHost, key: indexNowKey, keyLocation: indexNowKeyLocation, urlList }),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    console.log('IndexNow ' + response.status + ' for ' + urlList.length + ' URLs: ' + (text.slice(0, 500) || '(empty body)'));
  } catch (error) {
    console.log('IndexNow request failed: ' + error.message);
  }
}

async function main() {
  const command = process.argv[2];
  if (command === 'snapshot') await snapshotSitemaps();
  else if (command === 'submit') {
    try { await submitIndexNow(); }
    catch (error) { console.log('IndexNow skipped: ' + error.message); }
  } else throw new Error('Usage: node scripts/indexnow.mjs snapshot|submit');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
