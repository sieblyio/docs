import { atDocsRoot, docsUrl, pagesUrl } from '../shared/docs-urls.mjs';

export default {
  async fetch(request) {
    const { method } = request;
    if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    const url = new URL(request.url);
    const path = url.pathname;
    if (/%2f|%5c|%00/i.test(path) || path.includes('//')) return new Response(null, { status: 400 });
    if (url.protocol !== 'https:' || path === '/docs' || path.startsWith('/docs/')) {
      return Response.redirect(docsUrl + path.replace(/^\/docs(?=\/|$)/, '').slice(1) + url.search, 301);
    }
    // Fetch only the public release. Never forward cookies, user headers or campaign parameters.
    const source = new URL(pagesUrl + path.slice(1));
    if (path === '/build-manifest.json') {
      const revision = url.searchParams.get('revision');
      if (/^[a-f0-9]{40}$/.test(revision)) source.searchParams.set('revision', revision);
    }
    const upstream = await fetch(source, { method, redirect: 'manual' });
    if (upstream.status >= 300 && upstream.status < 400) {
      const target = new URL(upstream.headers.get('location') || '/', source);
      if (!target.href.startsWith(pagesUrl)) return new Response(null, { status: 502 });
      return Response.redirect(docsUrl + target.pathname.slice('/docs/'.length) + url.search, upstream.status);
    }
    const type = upstream.headers.get('content-type') || 'application/octet-stream';
    const headers = new Headers({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
    headers.set('Cache-Control', upstream.ok ? 'public, max-age=300' : 'no-store');
    const text = /^(?:text\/(?:html|css|javascript|plain|xml)|application\/(?:javascript|xml|json))\b/i.test(type);
    const body = method === 'HEAD' ? null : text ? atDocsRoot(await upstream.text()) : upstream.body;
    return new Response(body, { status: upstream.status, headers });
  },
};
