export const pagesUrl = 'https://sieblyio.github.io/docs/';
export const docsUrl = 'https://docs.siebly.com/';

// Keep local previews and independent builds on their configured origin.
export function canonicalBase(siteUrl) {
  return new URL(siteUrl === pagesUrl ? docsUrl : siteUrl);
}

// Pages mounts the release at /docs/. The Worker mounts those same files at /.
// Rebase quoted paths (including VitePress site data and page modules) and CSS
// url() values. Never strip /docs/ from a repository or third-party URL.
export function atDocsRoot(text) {
  return text.replaceAll(pagesUrl, docsUrl)
    .replaceAll('data-site-origin="https://sieblyio.github.io"', 'data-site-origin="https://docs.siebly.com"')
    .replace(/(["'`]|url\()\/docs\//g, '$1/');
}
